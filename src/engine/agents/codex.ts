import * as fs from 'node:fs';
import * as path from 'node:path';
import { tail } from '../proc';
import { folderOf, runIn } from '../sandbox';
import type { Agent, AgentConfig, StreamItem, TurnRequest, TurnResult } from '../types';
import { agentEnv, brief } from './shared';

/** An API error arrives as JSON inside a string; show its message. */
function errorMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  try {
    const o = JSON.parse(text) as { error?: { message?: string }; message?: string };
    return o.error?.message ?? o.message ?? text;
  } catch {
    return text;
  }
}

/** Set once a model refused reasoning summaries, so later turns in this process do not ask for them. */
let summaryRefused = false;

/** How long Codex's app server may take to answer the first message. */
const HELLO_MS = 20_000;

/** Codex commands that have no app server: each is run with `codex exec` from then on. */
const noServer = new Set<string>();

/** The command itself, without the shell Codex wraps it in. */
function bare(command: string): string {
  const m = /^(?:\/\S*\/)?(?:ba|z|da)?sh -l?c (['"])([\s\S]*)\1$/.exec(command.trim());
  return m ? (m[1] === "'" ? m[2].replace(/'\\''/g, "'") : m[2].replace(/\\(["\\$`])/g, '$1')) : command;
}

/** Only `-c key=value` can be given to both ways of running Codex; anything else needs `codex exec`. */
function onlyOverrides(args: string[]): boolean {
  return args.every((a, i) => (i % 2 === 0 ? a === '-c' || a === '--config' : true)) && args.length % 2 === 0;
}

/**
 * OpenAI Codex. A turn runs through Codex's app server, as in its own editor extension: a message
 * can then be put to it while it works (`turn/steer`), and it reads it after the command it is on.
 * A Codex without an app server runs with `codex exec --json`, where it hears a message only when
 * it listens for one.
 */
export class CodexAgent implements Agent {
  private turn = 0;
  constructor(readonly config: AgentConfig) {}

  async run(req: TurnRequest): Promise<TurnResult> {
    const first = await this.either(req);
    // Reasoning summaries are asked for so the user can follow the thinking. A model without them must still run.
    if (!first.ok && !summaryRefused && /summar/i.test(first.error ?? '') && /reasoning/i.test(first.error ?? '')) {
      summaryRefused = true;
      req.onEvent({ t: Date.now(), kind: 'info', text: 'This model gives no reasoning summaries; continuing without them.' });
      return this.either(req);
    }
    return first;
  }

  private async either(req: TurnRequest): Promise<TurnResult> {
    const command = this.config.command ?? 'codex';
    if (!noServer.has(command) && onlyOverrides(this.config.args ?? [])) {
      const r = await this.served(req, command);
      if (r) return r;
      noServer.add(command);
    }
    return this.once(req);
  }

  /** One turn through `codex app-server`. undefined: this Codex has none, and nothing was started. */
  private async served(req: TurnRequest, command: string): Promise<TurnResult | undefined> {
    const full = this.config.access !== 'restricted';
    const model = req.model ?? this.config.model;
    const effort = req.model !== undefined ? req.effort : this.config.effort;
    const extra = this.config.args ?? [];
    const config: Record<string, unknown> = {};
    if (this.config.subagents !== true) config['features.multi_agent'] = false;
    if (req.talk) config['mcp_servers.arena'] = { command: req.talk.command, args: req.talk.args, env: req.talk.env, default_tools_approval_mode: 'approve' };
    const summaries = !summaryRefused && !extra.some((a) => a.includes('model_reasoning_summary'));

    let io: { write: (text: string) => boolean; end: () => void } | undefined;
    let sessionId: string | undefined;
    let turnId: string | undefined;
    let answered = false;
    let reply: string | undefined;
    let lastText = '';
    let failure: string | undefined;
    let input = 0;
    let output = 0;
    /** The turn is over, or not begun: nothing can be put to it. */
    let open = false;
    /** The arena knows how to reach this turn. */
    let reachable = false;
    /** Messages Codex did not take before its turn ended: they get a turn of their own, so none is lost. */
    const late = new Map<number, string>();
    const emit = (kind: StreamItem['kind'], text: string): void => {
      if (text.trim()) req.onEvent({ t: Date.now(), kind, text });
    };
    type Answer = { result?: Record<string, unknown>; error?: { message?: string } };
    const waiting = new Map<number, (a: Answer) => void>();
    const silent = new AbortController();
    let last = 0;
    const send = (method: string, params: unknown, then?: (a: Answer) => void): number => {
      const id = ++last;
      if (then) waiting.set(id, then);
      io?.write(JSON.stringify({ id, method, params }) + '\n');
      return id;
    };
    const text = (t: string): unknown => ({ type: 'text', text: t, text_elements: [] });
    const fail = (why: unknown): void => {
      failure ??= errorMessage(why);
      open = false;
      io?.end();
    };
    const begin = (say: string): void => {
      send('turn/start', { threadId: sessionId, input: [text(say)], ...(effort ? { effort } : {}), ...(summaries ? { summary: 'detailed' } : {}) }, (a) => {
        const id = (a.result?.turn as { id?: unknown } | undefined)?.id;
        if (a.error || typeof id !== 'string') return fail(a.error?.message ?? 'Codex did not start the turn');
        turnId = id;
        open = true;
        if (reachable) return;
        reachable = true;
        req.live?.((message) => {
          if (!open || !turnId) return false;
          const n = send('turn/steer', { threadId: sessionId, expectedTurnId: turnId, input: [text(message)] }, (s) => {
            if (!s.error) late.delete(n);
          });
          late.set(n, message);
          return true;
        });
      });
    };
    const item = (it: Record<string, unknown>, done: boolean): void => {
      switch (it.type) {
        case 'commandExecution':
          if (!done) emit('tool', brief(bare(String(it.command ?? '')), 300));
          else if (typeof it.exitCode === 'number' && it.exitCode !== 0) emit('result', `exit ${it.exitCode}: ${brief(String(it.aggregatedOutput ?? ''), 400)}`);
          return;
        case 'mcpToolCall':
          if (!done) emit('tool', `${String(it.server ?? 'mcp')}.${String(it.tool ?? '')}`);
          return;
        case 'webSearch':
          if (!done) emit('tool', `web search ${brief(String(it.query ?? ''), 200)}`);
          return;
        case 'agentMessage':
          if (!done || typeof it.text !== 'string') return;
          lastText = it.text;
          emit('text', it.text);
          return;
        case 'reasoning':
          if (done) emit('thinking', [it.summary, it.content].flatMap((x) => (Array.isArray(x) ? (x as string[]) : [])).filter((x) => typeof x === 'string').join('\n\n'));
          return;
        case 'fileChange': {
          if (!done) return;
          const changes = Array.isArray(it.changes) ? (it.changes as { path?: string; kind?: { type?: string } }[]) : [];
          emit('tool', 'edit ' + changes.map((c) => `${c.kind?.type ?? ''} ${c.path ?? ''}`.trim()).join(', '));
          return;
        }
        default:
      }
    };
    const onLine = (line: string): void => {
      if (!line.trim().startsWith('{')) return;
      let m: { id?: number | string; method?: string; params?: Record<string, unknown> } & Answer;
      try {
        m = JSON.parse(line) as typeof m;
      } catch {
        return;
      }
      if (m.id !== undefined && !m.method) {
        const then = waiting.get(Number(m.id));
        waiting.delete(Number(m.id));
        then?.(m);
        return;
      }
      // Codex asks something of the editor it takes this for. Nobody is there to answer: say so, or it waits for ever.
      if (m.id !== undefined) {
        io?.write(JSON.stringify({ id: m.id, error: { code: -32601, message: 'not available here: decide yourself and go on' } }) + '\n');
        return;
      }
      const p = m.params ?? {};
      // A helper Codex started has a thread of its own, and its messages are not this turn's reply.
      if (typeof p.threadId === 'string' && sessionId && p.threadId !== sessionId) return;
      switch (m.method) {
        case 'item/started':
          item((p.item ?? {}) as Record<string, unknown>, false);
          break;
        case 'item/completed':
          item((p.item ?? {}) as Record<string, unknown>, true);
          break;
        case 'thread/tokenUsage/updated': {
          // Totals for the whole thread so far, earlier turns of a resumed one included.
          const u = ((p.tokenUsage as { total?: Record<string, number> } | undefined)?.total ?? {}) as Record<string, number>;
          input = Math.max(input, u.inputTokens ?? 0);
          output = Math.max(output, u.outputTokens ?? 0);
          break;
        }
        case 'error': {
          const e = p.error as { message?: unknown } | undefined;
          if (p.willRetry === true) emit('info', brief(errorMessage(e?.message ?? e), 400));
          else failure = errorMessage(e?.message ?? e);
          break;
        }
        case 'turn/completed': {
          const t = (p.turn ?? {}) as { status?: string; error?: { message?: unknown } | null };
          open = false;
          // The first reply is the one to the task; what follows only takes in what came too late for it.
          if (reply !== undefined || t.status === 'completed') failure = undefined;
          else failure = errorMessage(t.error?.message ?? failure ?? `the turn ended (${t.status ?? 'no status'})`);
          if (!failure) reply ??= lastText;
          const missed = [...late.values()];
          late.clear();
          if (missed.length && !failure) begin(missed.join('\n\n'));
          else io?.end();
          break;
        }
        default:
      }
    };

    const r = await runIn(req.cwd, command, ['app-server', ...extra], {
      env: agentEnv(this.config),
      stdin: (x) => {
        io = x;
        // One that starts and never says hello is treated as one that has no app server.
        const hello = setTimeout(() => {
          if (!answered) x.end();
          silent.abort();
        }, HELLO_MS);
        hello.unref();
        send('initialize', { clientInfo: { name: 'agent-arena', title: 'Agent Arena', version: '1' } }, (a) => {
          clearTimeout(hello);
          if (a.error) return x.end();
          answered = true;
          x.write(JSON.stringify({ method: 'initialized' }) + '\n');
          const how = {
            cwd: folderOf(req.cwd),
            ...(model && model !== 'auto' ? { model } : {}),
            // Full access: Codex with everything it can use when you run it yourself without limits: see `once`.
            sandbox: req.eyesOnly ? 'read-only' : full ? 'danger-full-access' : req.readOnly ? 'read-only' : 'workspace-write',
            approvalPolicy: 'never', config,
          };
          const started = (b: Answer): void => {
            const id = (b.result?.thread as { id?: unknown } | undefined)?.id;
            if (b.error || typeof id !== 'string') return fail(b.error?.message ?? 'Codex did not open a session');
            sessionId = id;
            begin(req.prompt);
          };
          if (req.resume) send('thread/resume', { threadId: req.resume, ...how }, started);
          else send('thread/start', how, started);
        });
      },
      timeoutMs: req.timeoutMs,
      signal: AbortSignal.any([req.signal, silent.signal]),
      keepJobs: true,
      onStdout: onLine,
    });
    open = false;
    if (!answered && !req.signal.aborted && !r.timedOut && !r.error) return undefined;

    const less = (now: number, was: number | undefined): number => (req.resume && was !== undefined && now >= was ? now - was : now);
    const usage = { inputTokens: less(input, req.before?.inputTokens), outputTokens: less(output, req.before?.outputTokens), costUsd: 0, turns: 1 };
    const totals = input || output ? { inputTokens: input, outputTokens: output } : undefined;
    const said = reply || lastText;
    const base = { sessionId, usage, totals };
    if (r.error) return { ok: false, text: '', error: `Could not start "${command}": ${r.error}`, usage };
    if (r.aborted) return { ok: false, text: said, error: 'stopped', ...base };
    if (r.timedOut) return { ok: false, text: said, error: `timed out after ${Math.round(req.timeoutMs / 1000)} s`, ...base };
    if (failure) return { ok: false, text: said, error: failure, ...base };
    if (reply === undefined) return { ok: false, text: said, error: `ended in the middle of its turn (exit ${r.code}): ${tail(r.stderr, 600).trim()}`, ...base };
    if (!said) return { ok: false, text: said, error: 'ended without a message', ...base };
    return { ok: true, text: said, ...base };
  }

  private async once(req: TurnRequest): Promise<TurnResult> {
    const lastFile = path.join(req.scratchDir, `${this.config.id}-last-${++this.turn}.txt`);
    fs.mkdirSync(req.scratchDir, { recursive: true });
    fs.rmSync(lastFile, { force: true });

    // `exec resume` has no -s / -C: the sandbox goes in as a config override, the folder as cwd.
    // Full access: Codex with everything it can use when you run it yourself without limits: the GPU,
    // the network, its MCP servers, files outside the project. Its own sandbox would take the GPU away
    // (nvidia-smi cannot reach the driver in it) and stop writes to caches and data folders. The
    // project itself is still protected: Codex works in its own view or copy of it, and after a
    // read-only turn the engine puts back whatever was changed. Restricted: Codex's own sandbox,
    // writes only in the copy, no network.
    const full = this.config.access !== 'restricted';
    const sandbox = req.eyesOnly ? 'read-only' : full ? 'danger-full-access' : req.readOnly ? 'read-only' : 'workspace-write';
    const args = ['exec'];
    if (req.resume) args.push('resume', req.resume);
    args.push('--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"', '-o', lastFile);
    // The line to the other agents, as an MCP server of this session only.
    if (req.talk) {
      const str = (v: string): string => JSON.stringify(v);
      args.push('-c', `mcp_servers.arena.command=${str(req.talk.command)}`);
      args.push('-c', `mcp_servers.arena.args=[${req.talk.args.map(str).join(', ')}]`);
      const env = Object.entries(req.talk.env);
      if (env.length) args.push('-c', `mcp_servers.arena.env={ ${env.map(([k, v]) => `${k} = ${str(v)}`).join(', ')} }`);
      args.push('-c', 'mcp_servers.arena.default_tools_approval_mode="approve"');
    }
    // One agent per seat unless the run allows more.
    if (this.config.subagents !== true) args.push('-c', 'features.multi_agent=false');
    const model = req.model ?? this.config.model;
    const effort = req.model !== undefined ? req.effort : this.config.effort;
    if (model && model !== 'auto') args.push('-m', model);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    const extra = this.config.args ?? [];
    if (!summaryRefused && !extra.some((a) => a.includes('model_reasoning_summary'))) args.push('-c', 'model_reasoning_summary="detailed"');
    args.push(...extra, '-');

    let sessionId: string | undefined;
    let lastText = '';
    let failure: string | undefined;
    let input = 0;
    let output = 0;
    const emit = (kind: StreamItem['kind'], text: string): void => {
      if (text.trim()) req.onEvent({ t: Date.now(), kind, text });
    };

    const onLine = (line: string): void => {
      if (!line.trim().startsWith('{')) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const item = (ev.item ?? {}) as Record<string, unknown>;
      switch (ev.type) {
        case 'thread.started':
          if (typeof ev.thread_id === 'string') sessionId = ev.thread_id;
          break;
        case 'item.started':
          if (item.type === 'command_execution') emit('tool', brief(String(item.command ?? ''), 300));
          else if (item.type === 'mcp_tool_call') emit('tool', `${String(item.server ?? 'mcp')}.${String(item.tool ?? '')}`);
          else if (item.type === 'web_search') emit('tool', `web search ${brief(String(item.query ?? ''), 200)}`);
          break;
        case 'item.completed':
          if (item.type === 'agent_message' && typeof item.text === 'string') {
            lastText = item.text;
            emit('text', item.text);
          } else if (item.type === 'reasoning' && typeof item.text === 'string') {
            emit('thinking', item.text);
          } else if (item.type === 'command_execution') {
            if (typeof item.exit_code === 'number' && item.exit_code !== 0) {
              emit('result', `exit ${item.exit_code}: ${brief(String(item.aggregated_output ?? ''), 400)}`);
            }
          } else if (item.type === 'file_change') {
            const changes = Array.isArray(item.changes) ? (item.changes as { path?: string; kind?: string }[]) : [];
            emit('tool', 'edit ' + changes.map((c) => `${c.kind ?? ''} ${c.path ?? ''}`.trim()).join(', '));
          } else if (item.type === 'error') {
            // Item-level errors are warnings (unknown model metadata, unsupported tier); the turn goes on.
            emit('info', brief(String(item.message ?? ''), 400));
          }
          break;
        case 'turn.completed': {
          // Totals for the whole thread so far, earlier turns of a resumed one included.
          const u = (ev.usage ?? {}) as Record<string, number>;
          input = Math.max(input, u.input_tokens ?? 0);
          output = Math.max(output, u.output_tokens ?? 0);
          break;
        }
        case 'turn.failed':
          failure = errorMessage((ev.error as { message?: unknown } | undefined)?.message ?? ev.error);
          break;
        case 'error':
          failure = errorMessage(ev.message);
          break;
        default:
          break;
      }
    };

    const r = await runIn(req.cwd, this.config.command ?? 'codex', args, {
      env: agentEnv(this.config),
      input: req.prompt,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      keepJobs: true,
      onStdout: onLine,
    });

    let text = lastText;
    try {
      const fromFile = fs.readFileSync(lastFile, 'utf8').trim();
      if (fromFile) text = fromFile;
    } catch {
      /* no last-message file: the stream's last message stands */
    }
    // This turn's own use is what the thread's totals grew by.
    const less = (now: number, was: number | undefined): number => (req.resume && was !== undefined && now >= was ? now - was : now);
    const usage = { inputTokens: less(input, req.before?.inputTokens), outputTokens: less(output, req.before?.outputTokens), costUsd: 0, turns: 1 };
    const totals = input || output ? { inputTokens: input, outputTokens: output } : undefined;
    if (r.error) return { ok: false, text: '', error: `Could not start "${this.config.command ?? 'codex'}": ${r.error}`, usage };
    if (r.aborted) return { ok: false, text, sessionId, error: 'stopped', usage, totals };
    if (r.timedOut) return { ok: false, text, sessionId, error: `timed out after ${Math.round(req.timeoutMs / 1000)} s`, usage, totals };
    if (failure) return { ok: false, text, sessionId, error: failure, usage, totals };
    if (r.code !== 0) return { ok: false, text, sessionId, error: `exit ${r.code}: ${tail(r.stderr, 600).trim()}`, usage, totals };
    if (!text) return { ok: false, text, sessionId, error: 'ended without a message', usage, totals };
    return { ok: true, text, sessionId, usage, totals };
  }
}
