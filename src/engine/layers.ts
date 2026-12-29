import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { run, tail, type RunOpts, type RunResult } from './proc';

/**
 * Sharing the project instead of copying it. Every agent works in the project folder itself, seen
 * through a view of its own: the project underneath, read-only, and on top of it that agent's
 * layers, which hold only the files the agent changed, added or deleted. Nothing of the project is
 * copied, the project's own files are never written, and no agent sees another's changes.
 *
 * The view exists only for the processes started in it (the agent's tool, the test command, the
 * harness's own git): it is an overlay mounted at the project's path inside a private mount
 * namespace, made with bubblewrap. Seen from anywhere else, the project is as the user left it.
 *
 * A sandbox folder of this kind holds:
 *   arena-shared.json   what it is a view of
 *   layers/0001/up …    the agent's changes; a layer is closed when its state is recorded
 *   git/                the harness's own repository: the base and every recorded candidate
 *   absent              paths that were not in the project when the agent first touched them
 */

export const BASE_TAG = 'arena-base';
/** The project's own commit that a sandbox was built on, when it was built on the project's history. */
export const ORIGIN_TAG = 'arena-origin';

export const GIT_ID = [
  '-c', 'user.name=Agent Arena',
  '-c', 'user.email=arena@localhost',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.autocrlf=false',
  '-c', 'core.quotePath=false',
];

const META = 'arena-shared.json';
const BIG = 256 * 1024 * 1024;
const GIT_TIMEOUT = 10 * 60 * 1000;

export interface Shared {
  /** The project folder (its real path): what every view shows, and where it is mounted. */
  workspace: string;
  /** When the sandbox was made. A project file changed after this was changed by the user mid-run. */
  createdAt: number;
  /** Layers closed so far. The next one is the layer being written. */
  sealed: number;
}

export function sharedAt(dir: string): Shared | undefined {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8')) as Shared;
    return typeof m.workspace === 'string' && typeof m.sealed === 'number' ? m : undefined;
  } catch {
    return undefined;
  }
}

function saveMeta(dir: string, s: Shared): void {
  fs.writeFileSync(path.join(dir, META), JSON.stringify(s, null, 2));
}

const layerDir = (dir: string, n: number): string => path.join(dir, 'layers', String(n).padStart(4, '0'));
const upOf = (dir: string, n: number): string => path.join(layerDir(dir, n), 'up');
export const gitDirOf = (dir: string): string => path.join(dir, 'git');
const tmpOf = (dir: string): string => path.join(dir, 'tmp');

const nul = (list: Iterable<string>): string => {
  let out = '';
  for (const p of list) out += p + '\0';
  return out;
};
const unNul = (text: string): string[] => text.split('\0').filter(Boolean);

/** Delete a folder that may hold an overlay's work folder, which the kernel leaves unreadable. */
export async function wipe(target: string): Promise<void> {
  try {
    await fs.promises.rm(target, { recursive: true, force: true });
    return;
  } catch (e) {
    if (!['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
  }
  const open = async (p: string): Promise<void> => {
    let st: fs.Stats;
    try {
      st = await fs.promises.lstat(p);
    } catch {
      return;
    }
    if (!st.isDirectory()) return;
    await fs.promises.chmod(p, 0o700).catch(() => undefined);
    for (const name of await fs.promises.readdir(p).catch(() => [] as string[])) await open(path.join(p, name));
  };
  await open(target);
  await fs.promises.rm(target, { recursive: true, force: true });
}

/**
 * The start of a command line that runs what follows inside a view.
 * `work`: the project with all of the agent's layers, writing to the open one.
 * `base`: the project alone, with a throwaway layer on top so that nothing can reach it.
 */
function view(dir: string, s: Shared, kind: 'work' | 'base', harness = false, keepJobs = false): { args: string[]; done: () => Promise<void> } {
  const args = ['--dev-bind', '/', '/', '--overlay-src', s.workspace];
  let top: string;
  let done = async (): Promise<void> => undefined;
  if (kind === 'base') {
    fs.mkdirSync(tmpOf(dir), { recursive: true });
    top = fs.mkdtempSync(path.join(tmpOf(dir), 'base-'));
    done = () => wipe(top).catch(() => undefined);
  } else {
    for (let n = 1; n <= s.sealed; n++) args.push('--overlay-src', upOf(dir, n));
    top = layerDir(dir, s.sealed + 1);
  }
  fs.mkdirSync(path.join(top, 'up'), { recursive: true });
  fs.mkdirSync(path.join(top, 'work'), { recursive: true });
  args.push('--overlay', path.join(top, 'up'), path.join(top, 'work'), s.workspace);
  // The harness's repository borrows the project's stored objects. Inside a view that store also
  // shows what the agent's own git wrote to its layer; the harness must not take those for stored,
  // or its records would miss them outside the view. So it gets the store as the project has it.
  const objects = path.join(s.workspace, '.git', 'objects');
  if (harness && fs.existsSync(objects)) args.push('--ro-bind', objects, objects);
  // A process space of its own: whatever the command leaves running, detached or not, ends with it.
  // So a test or the harness's own git leaves nothing behind. An agent's turn is different: a job it
  // starts to keep running (training, a long benchmark, a server) must outlive the turn, as it does
  // when you run the agent yourself, and it keeps seeing the agent's view of the project.
  if (!keepJobs) args.push('--unshare-pid', '--proc', '/proc');
  args.push('--chdir', s.workspace, '--die-with-parent', '--');
  return { args, done };
}

/** Views kept open for several agents at once: by sandbox folder, how a command gets into it. */
const held = new Map<string, { enter: string[]; close: () => Promise<void> }>();

/** How a process enters the view that `pid` is in, landing in `at` as that view shows it. */
const entering = (pid: number, at: string): string[] =>
  // --wdns and not --wd: the folder is looked up once inside. Looked up outside it would be the real project.
  ['-t', String(pid), '-U', '-m', '--preserve-credentials', `--wdns=${at}`, 'setpriv', '--pdeathsig', 'KILL', '--'];

/** Start a process that keeps a view open, and wait until the view is there. It ends when its input does. */
function keeper(args: string[], cwd: string): Promise<{ pid: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const at = args.indexOf('--dev-bind');
    const child = spawn('bwrap', [...args.slice(0, at), '--info-fd', '3', ...args.slice(at), '/bin/sh', '-c', 'echo in; exec cat >/dev/null'], {
      cwd, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    let info = '';
    let ready = false;
    let err = '';
    const gone = new Promise<void>((done) => child.once('close', () => done()));
    const settle = (): void => {
      const pid = Number(/"child-pid":\s*(\d+)/.exec(info)?.[1]);
      if (!ready || !pid) return;
      clearTimeout(timer);
      resolve({ pid, close: async () => { child.stdin?.end(); await gone; } });
    };
    const fail = (why: string): void => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail('the shared view did not open in time'), 20_000);
    child.once('error', (e) => fail(e.message));
    child.once('exit', () => fail(`the shared view could not be opened: ${err.trim() || 'it ended at once'}`));
    child.stdin?.on('error', () => undefined);
    child.stderr?.on('data', (d: Buffer) => { err = (err + d).slice(-500); });
    child.stdout?.on('data', () => { ready = true; settle(); });
    (child.stdio[3] as NodeJS.ReadableStream).on('data', (d: Buffer) => { info += d; settle(); });
  });
}

/**
 * Keep one view of the sandbox open, so that every command started in it from now on, by whichever
 * agent, is in the same view: a file one agent saves is there for the others at once. Two views
 * opened on the same layers would each keep their own idea of what is in them.
 */
export async function holdView(dir: string, s: Shared): Promise<void> {
  if (held.has(dir)) return;
  const k = await keeper(view(dir, s, 'work', false, true).args, dir);
  held.set(dir, { enter: entering(k.pid, s.workspace), close: k.close });
}

/** The agents are done in it: what is recorded next is what the layers hold. Jobs they left running keep the view for themselves. */
export async function releaseView(dir: string): Promise<void> {
  const h = held.get(dir);
  held.delete(dir);
  await h?.close();
}

/** Run a command in the agent's view of the project. The command sees the project's own path. */
export async function runInView(dir: string, s: Shared, cmd: string, args: string[], opts: RunOpts = {}): Promise<RunResult> {
  const open = held.get(dir);
  if (open) {
    const what = opts.shell ? ['/bin/sh', '-c', cmd] : [cmd, ...args];
    const r = await run('nsenter', [...open.enter, ...what], { ...opts, shell: false, cwd: dir });
    if (!opts.shell && r.code === 127 && /^setpriv: failed to execute/m.test(r.stderr)) return { ...r, code: null, error: tail(r.stderr, 300).trim() };
    return r;
  }
  const v = view(dir, s, 'work', false, opts.keepJobs === true);
  const inner = opts.shell ? ['/bin/sh', '-c', cmd] : [cmd, ...args];
  const r = await run('bwrap', [...v.args, ...inner], { ...opts, shell: false, cwd: dir });
  // Without a shell, a command that does not exist must read as "could not be started", as it does outside a view.
  if (!opts.shell && r.code !== 0 && /^bwrap: execvp /m.test(r.stderr)) return { ...r, code: null, error: tail(r.stderr, 300).trim() };
  return r;
}

type GitOpts = { input?: string; maxBuffer?: number; env?: NodeJS.ProcessEnv };

/** Git on the sandbox's own repository, without any files: history, trees, refs. */
export function sharedGit(dir: string, args: string[], opts: GitOpts = {}): Promise<RunResult> {
  const none = path.join(dir, 'none');
  fs.mkdirSync(none, { recursive: true });
  return run('git', ['--git-dir', gitDirOf(dir), ...GIT_ID, ...args], { ...opts, cwd: none, timeoutMs: GIT_TIMEOUT });
}

/** Git on the sandbox's own repository with the files of a view as its work tree. */
async function viewGit(dir: string, s: Shared, kind: 'work' | 'base', args: string[], opts: GitOpts = {}): Promise<RunResult> {
  const v = view(dir, s, kind, true);
  try {
    return await run('bwrap', [...v.args, 'git', '--git-dir', gitDirOf(dir), '--work-tree', s.workspace, ...GIT_ID, ...args], {
      ...opts, cwd: dir, timeoutMs: GIT_TIMEOUT,
    });
  } finally {
    await v.done();
  }
}

function must(r: RunResult, what: string): string {
  if (r.error || r.code !== 0) throw new Error(`${what} failed: ${tail(r.stderr || r.error || r.stdout, 600).trim()}`);
  return r.stdout;
}

/**
 * Whether this system can show a folder through layers, tried on the folder itself. Returns the
 * reason when it cannot. The trial makes one empty folder inside a view and checks that it landed
 * in the layer and not in the project.
 */
export async function layersWork(workspace: string, root: string): Promise<string | undefined> {
  if (process.platform !== 'linux') return 'sharing the folder needs Linux';
  const probe = path.join(root, `.probe-${process.pid}-${Date.now().toString(36)}`);
  const name = `.arena-probe-${Math.random().toString(36).slice(2, 10)}`;
  const up = path.join(probe, 'up');
  const work = path.join(probe, 'work');
  try {
    fs.mkdirSync(up, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    const r = await run(
      'bwrap',
      ['--dev-bind', '/', '/', '--overlay-src', workspace, '--overlay', up, work, workspace, '--chdir', workspace, '--die-with-parent', '--', 'mkdir', name],
      { timeoutMs: 20000, cwd: probe },
    );
    if (fs.existsSync(path.join(workspace, name))) {
      fs.rmdirSync(path.join(workspace, name));
      return 'a change made in the shared view reached the project itself';
    }
    if (r.error) return 'bubblewrap (the "bwrap" command) is not installed';
    if (r.code !== 0 || !fs.existsSync(path.join(up, name))) {
      return `this system cannot layer the folder (${tail(r.stderr, 200).trim().replace(/\s+/g, ' ') || `exit ${r.code}`})`;
    }
    // Deleting needs more of the disk the layers are on than adding does: try it too, on a folder made for the trial.
    const [low, up2, work2, at] = ['low', 'up2', 'work2', 'at'].map((n) => path.join(probe, n));
    for (const d of [path.join(low, 'sub'), up2, work2, at]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(low, 'sub', 'file'), 'x');
    fs.writeFileSync(path.join(low, 'other'), 'x');
    const del = await run(
      'bwrap',
      ['--dev-bind', '/', '/', '--overlay-src', low, '--overlay', up2, work2, at, '--chdir', at, '--die-with-parent', '--',
        '/bin/sh', '-c', 'rm -r sub && mkdir sub && [ ! -e sub/file ] && rm other && [ ! -e other ] && echo new > sub/new'],
      { timeoutMs: 20000, cwd: probe },
    );
    if (del.code !== 0 || !fs.existsSync(path.join(low, 'sub', 'file')) || !fs.existsSync(path.join(up2, 'sub', 'new'))) {
      return `the disk the sandboxes are on cannot hold layers (${tail(del.stderr, 200).trim().replace(/\s+/g, ' ') || `exit ${del.code}`})`;
    }
    return undefined;
  } catch (e) {
    return (e as Error).message;
  } finally {
    await wipe(probe).catch(() => undefined);
  }
}

/**
 * Whether several agents can work in one view at the same time, tried on folders made for the trial:
 * a second process must see what the first wrote, and nothing may reach what lies underneath.
 */
export async function sharedViewWorks(root: string): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const probe = path.join(root, `.probe-team-${process.pid}-${Date.now().toString(36)}`);
  const [low, up, work] = ['low', 'up', 'work'].map((n) => path.join(probe, n));
  let k: Awaited<ReturnType<typeof keeper>> | undefined;
  try {
    for (const d of [low, up, work]) fs.mkdirSync(d, { recursive: true });
    k = await keeper(['--dev-bind', '/', '/', '--overlay-src', low, '--overlay', up, work, low, '--chdir', low, '--die-with-parent', '--'], probe);
    const inside = (script: string): Promise<RunResult> => run('nsenter', [...entering(k!.pid, low), '/bin/sh', '-c', script], { cwd: probe, timeoutMs: 10_000 });
    const wrote = await inside('echo one > a && echo ok');
    const read = await inside('cat a');
    return wrote.code === 0 && read.stdout.trim() === 'one' && !fs.existsSync(path.join(low, 'a')) && fs.existsSync(path.join(up, 'a'));
  } catch {
    return false;
  } finally {
    await k?.close().catch(() => undefined);
    await wipe(probe).catch(() => undefined);
  }
}

/** Names never recorded in a folder that has no git: what a build or an install leaves behind. */
const PLAIN_FOLDER_EXCLUDES = [
  'node_modules/', '.venv/', 'venv/', '__pycache__/', '.mypy_cache/', '.pytest_cache/', '.ruff_cache/',
  'dist/', 'build/', 'out/', 'target/', '.next/', '.cache/', '.tox/', '.gradle/', '.idea/', '.DS_Store',
];

/**
 * Make a shared sandbox: no file of the project is copied. `origin`: the project's commit and
 * object store, when it is a git repository whose history can be borrowed. `changed`: the tracked
 * files that differ from that commit right now; they go into the base as they are.
 */
export async function createShared(o: {
  workspace: string;
  dir: string;
  origin?: { commit: string; objects: string };
  changed: string[];
  /** The project's own private ignore rules (`.git/info/exclude`). */
  excludes: string;
}): Promise<void> {
  const s: Shared = { workspace: o.workspace, createdAt: Date.now(), sealed: 0 };
  const { dir } = o;
  for (const sub of ['layers', 'tmp', 'none']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  must(await run('git', ['init', '-q', '--bare', gitDirOf(dir)]), 'git init');
  if (o.origin) {
    fs.mkdirSync(path.join(gitDirOf(dir), 'objects', 'info'), { recursive: true });
    fs.writeFileSync(path.join(gitDirOf(dir), 'objects', 'info', 'alternates'), o.origin.objects + '\n');
  }
  fs.mkdirSync(path.join(gitDirOf(dir), 'info'), { recursive: true });
  fs.writeFileSync(
    path.join(gitDirOf(dir), 'info', 'exclude'),
    ['.arena/', ...(o.origin ? [] : PLAIN_FOLDER_EXCLUDES), o.excludes].join('\n') + '\n',
  );

  const index = path.join(tmpOf(dir), 'base.index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  if (o.origin) {
    must(await sharedGit(dir, ['read-tree', o.origin.commit], { env }), 'Starting from the project\'s commit');
    if (o.changed.length) {
      must(
        await viewGit(dir, s, 'base', ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { env, input: nul(o.changed) }),
        'Recording the base',
      );
    }
  }
  const tree = must(await sharedGit(dir, ['write-tree'], { env }), 'Recording the base').trim();
  const commit = must(
    await sharedGit(dir, ['commit-tree', tree, ...(o.origin ? ['-p', o.origin.commit] : []), '-m', 'arena base']),
    'Recording the base',
  ).trim();
  must(await sharedGit(dir, ['update-ref', 'HEAD', commit]), 'Recording the base');
  must(await sharedGit(dir, ['tag', '-f', BASE_TAG, commit]), 'Tagging the base');
  if (o.origin) must(await sharedGit(dir, ['tag', '-f', ORIGIN_TAG, o.origin.commit]), 'Tagging the base');
  fs.rmSync(index, { force: true });
  saveMeta(dir, s);
}

type Kind = 'dir' | 'file' | 'gone' | 'other';

interface Scan {
  /** What the highest layer holding a path has there. `gone`: a mark that the path was deleted. */
  kinds: Map<string, Kind>;
  /** Per folder, every name any layer has in it. */
  names: Map<string, Set<string>>;
}

/** Read what the layers `from`…`to` hold. Git's own folders and the harness's `.arena` are not the agent's work. */
function scan(dir: string, from: number, to: number): Scan {
  const kinds = new Map<string, Kind>();
  const names = new Map<string, Set<string>>();
  const walk = (rel: string, abs: string): void => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    let here = names.get(rel);
    if (!here) names.set(rel, (here = new Set()));
    for (const e of ents) {
      if (e.name === '.git' || (rel === '' && e.name === '.arena')) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      here.add(e.name);
      if (e.isDirectory()) {
        kinds.set(child, 'dir');
        walk(child, path.join(abs, e.name));
      } else if (e.isFile() || e.isSymbolicLink()) {
        kinds.set(child, 'file');
      } else if (e.isCharacterDevice()) {
        kinds.set(child, 'gone');
      } else {
        kinds.set(child, 'other');
      }
    }
  };
  for (let n = from; n <= to; n++) walk('', upOf(dir, n));
  return { kinds, names };
}

/** Of `paths`, those that do not exist in the agent's view. */
async function missingInView(dir: string, s: Shared, paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const v = view(dir, s, 'work');
  const script = 'for p do [ -e "$p" ] || [ -L "$p" ] || printf "%s\\0" "$p"; done';
  const r = await run('bwrap', [...v.args, 'xargs', '-0', 'sh', '-c', script, 'sh'], {
    input: nul(paths.map((p) => './' + p)), maxBuffer: BIG, cwd: dir, timeoutMs: GIT_TIMEOUT,
  });
  must(r, 'Reading the agent\'s view');
  return unNul(r.stdout).map((p) => p.slice(2));
}

/** Of `paths`, those the ignore rules leave out. Paths in `index` are tracked, so never ignored. */
async function ignoredOf(dir: string, s: Shared, kind: 'work' | 'base', paths: string[], index: string): Promise<Set<string>> {
  if (!paths.length) return new Set();
  const r = await viewGit(dir, s, kind, ['check-ignore', '-z', '--stdin'], {
    input: nul(paths), maxBuffer: BIG, env: { ...process.env, GIT_INDEX_FILE: index },
  });
  // 1: nothing is ignored.
  if (r.error || (r.code !== 0 && r.code !== 1)) throw new Error(`Reading the ignore rules failed: ${tail(r.stderr || r.error || '', 400).trim()}`);
  return new Set(unNul(r.stdout));
}

/** Every file under a project folder, relative to the project. Never through a link, never into a git folder. */
function filesUnder(workspace: string, rel: string, out: string[]): void {
  let ents: fs.Dirent[];
  try {
    ents = fs.readdirSync(path.join(workspace, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (e.name === '.git') continue;
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) filesUnder(workspace, child, out);
    else if (e.isFile() || e.isSymbolicLink()) out.push(child);
  }
}

function readAbsent(dir: string): Set<string> {
  try {
    return new Set(unNul(fs.readFileSync(path.join(dir, 'absent'), 'utf8')));
  } catch {
    return new Set();
  }
}

/** A file larger than this is left out of what is recorded: it stays where it was written, and is named instead. */
export const BIG_FILE = 50 * 1024 * 1024;

/** A large file an agent wrote: not in its result, but still on disk at `at`. */
export interface BigFile {
  rel: string;
  size: number;
  at: string;
}

export interface Recorded {
  commit: string;
  patch: string;
  numstat: string;
  big: BigFile[];
}

/** Where a path of the view is on disk: the newest layer that has it, else the project. */
function onDisk(dir: string, s: Shared, top: number, rel: string): string {
  for (let n = top; n >= 1; n--) {
    const p = path.join(upOf(dir, n), rel);
    if (fs.existsSync(p)) return p;
  }
  return path.join(s.workspace, rel);
}

function sizeOf(p: string): number {
  try {
    const st = fs.lstatSync(p);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

/**
 * Record what the agent's view holds now as a commit, and return it as one patch against the base.
 *
 * Only what the layers name is looked at, so the cost follows the size of the change and not of
 * the project. The base knows every tracked file from the start; a file git does not track enters
 * the base, with the content the project has, the first time an agent touches it. If the user
 * changed such a file after the run began, the content the agent started from is not known: the
 * file then counts as new, and applying the result reports a conflict instead of undoing the
 * user's change.
 *
 * `asBase`: the recorded state becomes the base (after the setup command, whose output is not the
 * agent's work).
 */
export async function recordShared(dir: string, s: Shared, label: string, asBase = false): Promise<Recorded> {
  const ws = s.workspace;
  const top = s.sealed + 1;
  const { kinds, names } = scan(dir, 1, top);
  fs.mkdirSync(tmpOf(dir), { recursive: true });
  const baseIndex = path.join(tmpOf(dir), 'base.index');
  const candIndex = path.join(tmpOf(dir), 'cand.index');
  const baseEnv = { ...process.env, GIT_INDEX_FILE: baseIndex };
  const candEnv = { ...process.env, GIT_INDEX_FILE: candIndex };
  fs.rmSync(baseIndex, { force: true });
  must(await sharedGit(dir, ['read-tree', BASE_TAG], { env: baseEnv }), 'Reading the base');
  const inBase = new Set(unNul(must(await sharedGit(dir, ['ls-files', '-z'], { env: baseEnv, maxBuffer: BIG }), 'Reading the base')));
  const absent = readAbsent(dir);

  // 1. Where to look: what the layers name, and what they hide. A folder that was deleted and made
  //    again hides everything the project has in it, without naming any of it.
  const roots = new Set<string>();
  const maybeHidden: string[] = [];
  for (const [p, k] of kinds) {
    if (k === 'file' || k === 'gone') roots.add(p);
  }
  for (const d of ['', ...[...kinds].filter(([, k]) => k === 'dir').map(([p]) => p)]) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(path.join(ws, d));
    } catch {
      continue; // the folder is new
    }
    if (!st.isDirectory()) {
      roots.add(d); // a file of the project became a folder
      continue;
    }
    const have = names.get(d) ?? new Set<string>();
    for (const name of fs.readdirSync(path.join(ws, d))) {
      if (name === '.git' || (d === '' && name === '.arena')) continue;
      if (!have.has(name)) maybeHidden.push(d ? `${d}/${name}` : name);
    }
  }
  for (const p of await missingInView(dir, s, maybeHidden)) roots.add(p);

  // 2. The paths that may differ from the project. A deleted folder stands for every file the
  //    project has in it; an ignored folder (dependencies, build output) is left alone.
  const paths = new Set<string>(roots);
  const folders = [...roots].filter((r) => {
    try {
      return fs.lstatSync(path.join(ws, r)).isDirectory();
    } catch {
      return false;
    }
  });
  if (folders.length) {
    const ignored = await ignoredOf(dir, s, 'base', folders.map((r) => r + '/'), baseIndex);
    const prefixes = folders.map((r) => r + '/');
    for (const b of inBase) if (prefixes.some((p) => b.startsWith(p))) paths.add(b);
    for (const r of folders) {
      if (ignored.has(r + '/')) continue;
      const found: string[] = [];
      filesUnder(ws, r, found);
      for (const f of found) paths.add(f);
    }
  }

  // 3. Sort them. A path under something that is no folder in the view, or that is itself a folder
  //    there, is no file in the view: it only ever leaves the record. The rest git reads from the view.
  const isGone = (p: string): boolean => {
    if (kinds.get(p) === 'dir') return true;
    for (let at = p.lastIndexOf('/'); at > 0; at = p.lastIndexOf('/', at - 1)) {
      const k = kinds.get(p.slice(0, at));
      if (k !== undefined && k !== 'dir') return true;
    }
    return false;
  };
  const gone: string[] = [];
  let live: string[] = [];
  for (const p of paths) (isGone(p) ? gone : live).push(p);
  const liveIgnored = await ignoredOf(dir, s, 'work', live, baseIndex);
  live = live.filter((p) => !liveIgnored.has(p));
  // Large files (checkpoints, datasets) would be stored again in the record and in every patch:
  // they stay where they were written, and are named.
  const big: BigFile[] = [];
  live = live.filter((p) => {
    const at = onDisk(dir, s, top, p);
    const size = sizeOf(at);
    if (size <= BIG_FILE) return true;
    big.push({ rel: p, size, at });
    return false;
  });
  // A deleted file the project does not track counts only if the project's rules do not ignore it.
  const goneUntracked = gone.filter((p) => !inBase.has(p) && !absent.has(p) && fs.existsSync(path.join(ws, p)));
  const goneIgnored = await ignoredOf(dir, s, 'base', goneUntracked, baseIndex);

  // 4. Complete the base: a path touched for the first time enters it as the project has it.
  const toBase: string[] = [];
  for (const p of [...live, ...goneUntracked.filter((q) => !goneIgnored.has(q))]) {
    if (inBase.has(p) || absent.has(p)) continue;
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(path.join(ws, p));
    } catch {
      st = undefined;
    }
    if (st && st.isFile() && st.size > BIG_FILE) continue;
    if (st && (st.isFile() || st.isSymbolicLink()) && Math.max(st.mtimeMs, st.ctimeMs) <= s.createdAt) toBase.push(p);
    else absent.add(p);
  }
  if (toBase.length) {
    must(
      await viewGit(dir, s, 'base', ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { env: baseEnv, input: nul(toBase) }),
      'Completing the base',
    );
    const tree = must(await sharedGit(dir, ['write-tree'], { env: baseEnv }), 'Completing the base').trim();
    const origin = (await sharedGit(dir, ['rev-parse', '--verify', '-q', `${ORIGIN_TAG}^{commit}`])).stdout.trim();
    const commit = must(await sharedGit(dir, ['commit-tree', tree, ...(origin ? ['-p', origin] : []), '-m', 'arena base']), 'Completing the base').trim();
    must(await sharedGit(dir, ['tag', '-f', BASE_TAG, commit]), 'Completing the base');
  }

  // 5. The candidate: the base with every touched path as the view has it.
  fs.copyFileSync(baseIndex, candIndex);
  if (gone.length) {
    // Only the list of recorded paths changes, but git wants a work tree for it.
    must(await viewGit(dir, s, 'work', ['update-index', '--force-remove', '-z', '--stdin'], { env: candEnv, input: nul(gone) }), 'Recording changes');
  }
  if (live.length) {
    must(
      await viewGit(dir, s, 'work', ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { env: candEnv, input: nul(live), maxBuffer: BIG }),
      'Recording changes',
    );
  }
  const tree = must(await sharedGit(dir, ['write-tree'], { env: candEnv }), 'Recording changes').trim();
  const head = (await sharedGit(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).stdout.trim();
  const commit = must(await sharedGit(dir, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', label]), 'Recording changes').trim();
  must(await sharedGit(dir, ['update-ref', 'HEAD', commit]), 'Recording changes');

  if (asBase) {
    must(await sharedGit(dir, ['tag', '-f', BASE_TAG, commit]), 'Tagging the base');
    // What the setup removed is not in the base, whatever the project has there.
    const now = new Set(unNul(must(await sharedGit(dir, ['ls-files', '-z'], { env: candEnv, maxBuffer: BIG }), 'Reading the base')));
    for (const p of paths) if (!now.has(p)) absent.add(p);
  }
  fs.writeFileSync(path.join(dir, 'absent'), nul(absent));
  fs.rmSync(baseIndex, { force: true });
  fs.rmSync(candIndex, { force: true });

  const patch = must(await sharedGit(dir, ['diff', '--binary', '--no-color', BASE_TAG, commit], { maxBuffer: BIG }), 'Reading the diff');
  const numstat = must(await sharedGit(dir, ['diff', '--numstat', '-z', '--no-renames', BASE_TAG, commit], { maxBuffer: BIG }), 'Reading the diff');

  // The layer now belongs to a recorded state: close it, so that later changes can be dropped by themselves.
  if (fs.existsSync(upOf(dir, top)) && fs.readdirSync(upOf(dir, top)).length) {
    s.sealed = top;
    saveMeta(dir, s);
  }
  return { commit, patch, numstat, big };
}

/** Whether the open layer holds anything that would be recorded. */
export async function sharedHasChanges(dir: string, s: Shared): Promise<boolean> {
  const top = s.sealed + 1;
  if (!fs.existsSync(upOf(dir, top))) return false;
  const { kinds } = scan(dir, top, top);
  const named = [...kinds].filter(([, k]) => k === 'file' || k === 'gone').map(([p]) => p);
  if (!named.length) return false;
  fs.mkdirSync(tmpOf(dir), { recursive: true });
  const index = path.join(tmpOf(dir), `status-${process.pid}.index`);
  try {
    must(await sharedGit(dir, ['read-tree', 'HEAD'], { env: { ...process.env, GIT_INDEX_FILE: index } }), 'Reading the last record');
    const ignored = await ignoredOf(dir, s, 'work', named, index);
    return named.some((p) => !ignored.has(p));
  } finally {
    fs.rmSync(index, { force: true });
  }
}

/** Drop everything changed since the last record: the open layer goes. */
export async function sharedDiscard(dir: string, s: Shared): Promise<boolean> {
  const open = layerDir(dir, s.sealed + 1);
  if (!fs.existsSync(open)) return false;
  const dirty = await sharedHasChanges(dir, s).catch(() => true);
  await wipe(open);
  return dirty;
}

/**
 * Where a file or folder of the agent's view is on disk, for reading it from outside the view:
 * in the highest layer that has it, else in the project. Nothing when the agent deleted it.
 */
/** The files the agent has written so far, in any of its layers: path in the project, and where it can be read. */
export function sharedTouched(dir: string, s: Shared): { rel: string; at: string }[] {
  const { kinds } = scan(dir, 1, s.sealed + 1);
  const out: { rel: string; at: string }[] = [];
  for (const [rel, kind] of kinds) {
    if (kind !== 'file') continue;
    const at = sharedPath(dir, s, rel);
    if (at) out.push({ rel, at });
  }
  return out;
}

export function sharedPath(dir: string, s: Shared, rel: string): string | undefined {
  for (let n = s.sealed + 1; n >= 1; n--) {
    const p = path.join(upOf(dir, n), rel);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      continue;
    }
    return st.isCharacterDevice() ? undefined : p;
  }
  const p = path.join(s.workspace, rel);
  return fs.existsSync(p) ? p : undefined;
}

/** Put a file of the harness into the agent's view (in its open layer) and return where the agent finds it. */
export function sharedPlace(dir: string, s: Shared, rel: string, data: string): string {
  const p = path.join(upOf(dir, s.sealed + 1), rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return path.join(s.workspace, rel);
}
