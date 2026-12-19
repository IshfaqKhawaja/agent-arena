import { spawn, type ChildProcess } from 'node:child_process';

export interface RunOpts {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Run `cmd` through the shell; `args` must then be empty. */
  shell?: boolean;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  /** Characters of each stream kept in the result (the tail is kept). */
  maxBuffer?: number;
  /**
   * The process's input stays open after `input` is written and is handed over here: whoever takes
   * it writes more to the running process and must end it.
   */
  stdin?: (io: { write: (text: string) => boolean; end: () => void }) => void;
  /**
   * An agent's turn: what it starts to keep running (a training job, a server) may outlive the turn.
   * Such a job can hold on to the turn's output, so the turn ends a moment after its own process
   * does, without waiting for every holder of that output to let go.
   */
  keepJobs?: boolean;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Set when the process could not be started. */
  error?: string;
}

const live = new Set<ChildProcess>();

function killTree(child: ChildProcess, sig: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      // The child leads its own process group (detached), so this reaches what it started too.
      process.kill(-child.pid, sig);
    }
  } catch {
    try {
      child.kill(sig);
    } catch {
      /* already gone */
    }
  }
}

/** Kill everything this module started. Called when the host shuts down. */
export function killAll(): void {
  for (const child of live) killTree(child, 'SIGKILL');
  live.clear();
}

process.once('exit', killAll);

class Lines {
  private rest = '';
  constructor(private readonly emit?: (line: string) => void) {}
  push(chunk: string): void {
    if (!this.emit) return;
    this.rest += chunk;
    let at: number;
    while ((at = this.rest.indexOf('\n')) >= 0) {
      const line = this.rest.slice(0, at).replace(/\r$/, '');
      this.rest = this.rest.slice(at + 1);
      this.emit(line);
    }
  }
  end(): void {
    if (this.emit && this.rest) this.emit(this.rest);
    this.rest = '';
  }
}

/** Run a process to completion. Never rejects: failures are in the result. */
export function run(cmd: string, args: string[], opts: RunOpts = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const max = opts.maxBuffer ?? 4 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    if (opts.signal?.aborted) {
      resolve({ code: null, stdout, stderr, timedOut, aborted: true });
      return;
    }

    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: opts.shell ?? false,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      resolve({ code: null, stdout, stderr, timedOut, aborted, error: String(e) });
      return;
    }
    live.add(child);

    const outLines = new Lines(opts.onStdout);
    const errLines = new Lines(opts.onStderr);
    const keep = (buf: string, chunk: string): string => {
      const next = buf + chunk;
      return next.length > max ? next.slice(next.length - max) : next;
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => {
      stdout = keep(stdout, c);
      outLines.push(c);
    });
    child.stderr?.on('data', (c: string) => {
      stderr = keep(stderr, c);
      errLines.push(c);
    });

    let hardKill: NodeJS.Timeout | undefined;
    const stop = (): void => {
      killTree(child, 'SIGTERM');
      hardKill = setTimeout(() => killTree(child, 'SIGKILL'), 4000);
      hardKill.unref();
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, opts.timeoutMs)
      : undefined;
    const onAbort = (): void => {
      aborted = true;
      stop();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (code: number | null, error?: string): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardKill) clearTimeout(hardKill);
      opts.signal?.removeEventListener('abort', onAbort);
      live.delete(child);
      outLines.end();
      errLines.end();
      resolve({ code, stdout, stderr, timedOut, aborted, error });
    };
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
    if (opts.keepJobs) {
      child.on('exit', (code) => {
        const late = setTimeout(() => {
          if (settled) return;
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(code);
        }, 3000);
        late.unref();
      });
    }

    child.stdin?.on('error', () => {
      /* the process closed its input early; its exit code tells the story */
    });
    if (opts.input !== undefined) child.stdin?.write(opts.input);
    if (opts.stdin) {
      opts.stdin({
        write: (text) => {
          const to = child.stdin;
          if (settled || !to || to.destroyed || to.writableEnded) return false;
          to.write(text);
          return true;
        },
        end: () => child.stdin?.end(),
      });
    } else child.stdin?.end();
  });
}

/** Last `n` characters, on a line boundary where possible. */
export function tail(text: string, n: number): string {
  if (text.length <= n) return text;
  const cut = text.slice(text.length - n);
  const nl = cut.indexOf('\n');
  return nl >= 0 && nl < 200 ? cut.slice(nl + 1) : cut;
}
