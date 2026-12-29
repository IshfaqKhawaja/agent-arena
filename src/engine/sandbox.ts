import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BASE_TAG, BIG_FILE, GIT_ID, ORIGIN_TAG, createShared, gitDirOf, holdView, layersWork, recordShared, releaseView, runInView, sharedAt, sharedDiscard, sharedGit,
  sharedHasChanges, sharedPath, sharedTouched, sharedPlace, wipe,
  type BigFile,
} from './layers';
import { run, tail, type RunOpts, type RunResult } from './proc';

/**
 * A sandbox is where one agent works: the project as it was when the run began, plus that agent's
 * changes and nobody else's, with a throwaway git repository of its own. A candidate is "the base
 * plus one patch", so it can be rebuilt anywhere.
 *
 * There are two kinds. A shared sandbox copies nothing: the agent works in the project folder
 * itself, through a view that keeps its changes in layers of its own (see layers.ts). Where that is
 * not possible, the sandbox is a private copy of the project, outside the workspace.
 *
 * About the copy:
 *
 * When the project is a git repository, the copy's repository is built on the project's history:
 * it borrows the project's stored objects (nothing is stored twice) and its base commit sits on the
 * commit the project is on. It has no remote, and nothing in it is a branch or worktree of the
 * project. The project's repository is only read while agents work; the one thing ever written to
 * it is the branch that holds the finished result (`resultBranch`).
 */

/** Used for folders that are not git repositories. */
const SKIP_WITHOUT_GIT = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache',
  'dist', 'build', 'out', 'target', '.next', '.cache', '.tox', '.gradle', '.idea', '.DS_Store',
]);

/** Git in a folder. For a shared sandbox: on its own repository, which has no files of its own. */
export function git(dir: string, args: string[], opts: { input?: string; maxBuffer?: number; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  if (sharedAt(dir)) return sharedGit(dir, args, opts);
  return run('git', ['-C', dir, ...GIT_ID, ...args], { ...opts, timeoutMs: 10 * 60 * 1000 });
}

/** Whether the sandbox shares the project folder instead of holding a copy of it. */
export function isShared(dir: string): boolean {
  return sharedAt(dir) !== undefined;
}

/** Whether a sandbox made earlier is still there. */
export function sandboxExists(dir: string): boolean {
  return isShared(dir) || fs.existsSync(path.join(dir, '.git'));
}

/** The folder the agent works in, as the agent sees it: its copy, or the project's own path when the folder is shared. */
export function folderOf(dir: string): string {
  return sharedAt(dir)?.workspace ?? dir;
}

/** Run a command in a sandbox: in the copy, or in the agent's view of the shared folder. */
export function runIn(dir: string, cmd: string, args: string[], opts: RunOpts = {}): Promise<RunResult> {
  const s = sharedAt(dir);
  return s ? runInView(dir, s, cmd, args, opts) : run(cmd, args, { ...opts, cwd: dir });
}

export { sharedViewWorks } from './layers';

/** Several agents are about to work in this sandbox at once: open one view for all of them. A plain copy needs none. */
export async function openTogether(dir: string): Promise<void> {
  const s = sharedAt(dir);
  if (s) await holdView(dir, s);
}

/** They are done: the sandbox can be recorded, tested or put back again. */
export async function closeTogether(dir: string): Promise<void> {
  await releaseView(dir);
}

/** Where a file of the sandbox is on disk, for reading it from outside. Nothing when a shared sandbox's agent deleted it. */
export function pathIn(dir: string, rel: string): string | undefined {
  const s = sharedAt(dir);
  return s ? sharedPath(dir, s, rel) : path.resolve(dir, rel);
}

/** Write a file of the harness into a sandbox and return where the agent finds it. */
export function placeIn(dir: string, rel: string, data: string): string {
  const s = sharedAt(dir);
  if (s) return sharedPlace(dir, s, rel, data);
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}

async function gitOk(dir: string, args: string[], what: string, opts: { maxBuffer?: number; env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<string> {
  const r = await git(dir, args, opts);
  if (r.error || r.code !== 0) throw new Error(`${what} failed: ${tail(r.stderr || r.error || r.stdout, 600).trim()}`);
  return r.stdout;
}

export async function isGitRepo(dir: string): Promise<boolean> {
  const r = await git(dir, ['rev-parse', '--is-inside-work-tree']);
  return r.code === 0 && r.stdout.trim() === 'true';
}

export function defaultSandboxRoot(runId: string): string {
  return path.join(os.tmpdir(), 'agent-arena', runId);
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

async function copyEntry(src: string, dst: string, madeDirs: Set<string>): Promise<void> {
  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(src);
  } catch {
    return; // listed by git but deleted in the working tree
  }
  const parent = path.dirname(dst);
  if (!madeDirs.has(parent)) {
    await fs.promises.mkdir(parent, { recursive: true });
    madeDirs.add(parent);
  }
  if (st.isSymbolicLink()) {
    await fs.promises.symlink(await fs.promises.readlink(src), dst);
  } else if (st.isDirectory()) {
    // A submodule or nested repository: take its files, never its git data.
    await fs.promises.cp(src, dst, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (s) => path.basename(s) !== '.git',
    });
  } else if (st.isFile()) {
    if (st.size > BIG_FILE) {
      // A large file (a dataset, a checkpoint) is not copied for every agent. Where the file system
      // can clone it, the clone costs no space and is the agent's own; elsewhere the copy holds a
      // link to the project's file, which the agents are told to read and never write.
      try {
        await fs.promises.copyFile(src, dst, fs.constants.COPYFILE_FICLONE_FORCE);
      } catch {
        await fs.promises.symlink(src, dst);
      }
      return;
    }
    await fs.promises.copyFile(src, dst, fs.constants.COPYFILE_FICLONE);
  }
}

/** A folder that is not a git repository, copied file by file so that large files are cloned or linked. */
async function copyTree(src: string, dst: string, skip: (name: string) => boolean): Promise<void> {
  const files: string[] = [];
  const walk = (rel: string): void => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(path.join(src, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (skip(d.name)) continue;
      const r = rel ? path.join(rel, d.name) : d.name;
      if (d.isDirectory()) walk(r);
      else files.push(r);
    }
  };
  walk('');
  const made = new Set<string>();
  await fs.promises.mkdir(dst, { recursive: true });
  await pool(files, 32, (rel) => copyEntry(path.join(src, rel), path.join(dst, rel), made));
}

/**
 * Record everything in a copy except large files: those would be stored again in its repository
 * and in every patch. Returns the large files left out.
 */
async function addAll(dir: string, what: string): Promise<BigFile[]> {
  const room = { maxBuffer: 256 * 1024 * 1024 };
  const list = async (flag: string): Promise<string[]> => (await gitOk(dir, ['ls-files', flag, '--exclude-standard', '-z'], what, room)).split('\0').filter(Boolean);
  const large = (rel: string): BigFile | undefined => {
    try {
      const st = fs.lstatSync(path.join(dir, rel));
      return st.isFile() && st.size > BIG_FILE ? { rel, size: st.size, at: path.join(dir, rel) } : undefined;
    } catch {
      return undefined;
    }
  };
  const untracked = (await list('-o')).map(large).filter((b): b is BigFile => !!b);
  const tracked = [...new Set(await list('-m'))].map(large).filter((b): b is BigFile => !!b);
  // A new large file is ignored from now on: restoring the copy then keeps it, and the copy does not read as changed.
  if (untracked.length) {
    const file = path.join(dir, '.git', 'info', 'exclude');
    const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const lines = untracked.filter((b) => !b.rel.includes('\n')).map((b) => '/' + b.rel.replace(/([*?[\\])/g, '\\$1')).filter((l) => !had.split('\n').includes(l));
    if (lines.length) fs.appendFileSync(file, (had && !had.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n');
  }
  // A large file the project tracks keeps its recorded version.
  const spec = ['.', ...tracked.map((b) => `:(exclude,literal)${b.rel}`)];
  await gitOk(dir, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], what, { input: spec.join('\0') + '\0' });
  return [...untracked, ...tracked];
}

async function copyWorkingTree(workspace: string, dir: string): Promise<void> {
  const out = await gitOk(workspace, ['ls-files', '-co', '--exclude-standard', '-z'], 'Listing project files', {
    maxBuffer: 256 * 1024 * 1024,
  });
  const files = out.split('\0').filter(Boolean);
  const made = new Set<string>();
  await pool(files, 32, (rel) => copyEntry(path.join(workspace, rel), path.join(dir, rel), made));
}

async function copyRef(workspace: string, dir: string, ref: string): Promise<void> {
  const tar = path.join(dir, '.arena-base.tar');
  await gitOk(workspace, ['archive', '--format=tar', '-o', tar, ref], `Exporting ${ref}`);
  const r = await run('tar', ['-xf', tar, '-C', dir]);
  await fs.promises.rm(tar, { force: true });
  if (r.error || r.code !== 0) throw new Error(`Unpacking ${ref} failed: ${tail(r.stderr || r.error || '', 400)}`);
}

async function copyPlainFolder(workspace: string, dir: string): Promise<void> {
  await copyTree(workspace, dir, (name) => SKIP_WITHOUT_GIT.has(name));
}

interface History {
  /** The commit the copy is built on. */
  commit: string;
  /** Where the project keeps its objects. */
  objects: string;
}

/**
 * Whether a copy can be built on the project's own history, and from which commit. Not for a
 * folder inside a larger repository, a repository with no commit yet, or one whose files are not
 * all plain files of its own history (submodules, a sparse or partial checkout): those get a plain copy.
 */
async function historyOf(workspace: string, base: string): Promise<History | undefined> {
  const top = await git(workspace, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return undefined;
  try {
    if (fs.realpathSync(top.stdout.trim()) !== fs.realpathSync(workspace)) return undefined;
  } catch {
    return undefined;
  }
  const ref = base === 'working' || base === 'head' ? 'HEAD' : base;
  const commit = await git(workspace, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  if (commit.code !== 0 || !commit.stdout.trim()) return undefined;
  for (const key of ['core.sparseCheckout', 'extensions.partialClone', 'extensions.objectFormat']) {
    const v = (await git(workspace, ['config', '--get', key])).stdout.trim();
    if (v && v !== 'false' && v !== 'sha1') return undefined;
  }
  const staged = await git(workspace, ['ls-files', '-s', '-z'], { maxBuffer: 256 * 1024 * 1024 });
  if (staged.code !== 0 || /(^|\0)160000 /.test(staged.stdout)) return undefined;
  const objects = await git(workspace, ['rev-parse', '--git-path', 'objects']);
  if (objects.code !== 0) return undefined;
  const dir = path.resolve(workspace, objects.stdout.trim());
  return fs.existsSync(dir) ? { commit: commit.stdout.trim(), objects: dir } : undefined;
}

/** Start the copy's repository on the project's commit, borrowing the project's objects. */
async function startOnHistory(dir: string, h: History): Promise<void> {
  await gitOk(dir, ['init', '-q'], 'git init');
  await fs.promises.mkdir(path.join(dir, '.git', 'objects', 'info'), { recursive: true });
  await fs.promises.writeFile(path.join(dir, '.git', 'objects', 'info', 'alternates'), h.objects + '\n');
  await gitOk(dir, ['update-ref', 'HEAD', h.commit], 'Starting from the project\'s commit');
  await gitOk(dir, ['read-tree', h.commit], 'Starting from the project\'s commit');
  await gitOk(dir, ['tag', '-f', ORIGIN_TAG, h.commit], 'Starting from the project\'s commit');
}

export interface SandboxOptions {
  workspace: string;
  dir: string;
  /** `working`, `head`, or a git ref. */
  base: string;
  link: string[];
  /** Share the project folder instead of copying it. The caller has checked that it can be (`shareable`). */
  shared?: boolean;
}

/**
 * Why agents cannot share this project folder and need a copy each; nothing when they can share it.
 * `root`: where the sandboxes of the run go.
 */
export async function shareable(workspace: string, root: string, base: string): Promise<string | undefined> {
  if (base !== 'working') return 'the agents start from a commit, not from the project as it is now';
  let ws: string;
  try {
    ws = fs.realpathSync(workspace);
  } catch {
    return 'the project folder cannot be read';
  }
  if (isInside(path.resolve(root), ws)) return 'the sandbox folder is inside the project';
  if (await isGitRepo(ws)) {
    // An agent's own git must find a repository inside the view, or it would write to the real one.
    if (!(await historyOf(ws, base))) return 'the project is part of a larger repository, has no commit yet, or has submodules or a partial checkout';
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(path.join(ws, '.git'));
    } catch {
      st = undefined;
    }
    if (!st?.isDirectory()) return 'the project is a linked work tree, whose git data is kept elsewhere';
  }
  await fs.promises.mkdir(root, { recursive: true });
  return layersWork(ws, root);
}

async function createSharedSandbox(workspace: string, dir: string): Promise<void> {
  const ws = fs.realpathSync(workspace);
  const origin = (await isGitRepo(ws)) ? await historyOf(ws, 'working') : undefined;
  let changed: string[] = [];
  let excludes = '';
  if (origin) {
    // Reading only: the project's index is not refreshed, so a file may be listed that turns out equal.
    const out = await gitOk(ws, ['--no-optional-locks', 'diff-index', '--name-only', '-z', 'HEAD'], 'Listing the uncommitted changes', {
      maxBuffer: 256 * 1024 * 1024,
    });
    changed = out.split('\0').filter(Boolean);
    try {
      excludes = fs.readFileSync(path.join(ws, '.git', 'info', 'exclude'), 'utf8');
    } catch {
      excludes = '';
    }
  }
  await createShared({ workspace: ws, dir, origin, changed, excludes });
}

/** Create one sandbox and record the base every patch is measured against. */
export async function createSandbox(o: SandboxOptions): Promise<void> {
  const workspace = path.resolve(o.workspace);
  const dir = path.resolve(o.dir);
  if (isInside(dir, workspace)) {
    throw new Error(`The sandbox folder (${dir}) is inside the workspace; set "sandbox.root" to a folder outside it`);
  }
  await wipe(dir);
  await fs.promises.mkdir(dir, { recursive: true });
  if (o.shared) {
    await createSharedSandbox(workspace, dir);
    return;
  }

  let onHistory = false;
  if (await isGitRepo(workspace)) {
    const history = await historyOf(workspace, o.base);
    if (history) {
      try {
        await startOnHistory(dir, history);
        onHistory = true;
      } catch {
        // A repository git cannot borrow from: fall back to a plain copy with its own history.
        await fs.promises.rm(dir, { recursive: true, force: true });
        await fs.promises.mkdir(dir, { recursive: true });
      }
    }
    if (o.base === 'working') await copyWorkingTree(workspace, dir);
    else if (onHistory) await gitOk(dir, ['checkout-index', '-a', '-f', '-q'], 'Writing the project files');
    else await copyRef(workspace, dir, o.base === 'head' ? 'HEAD' : o.base);
  } else {
    await copyPlainFolder(workspace, dir);
  }

  const excluded = ['.arena/'];
  for (const rel of o.link) {
    const src = path.resolve(workspace, rel);
    const dst = path.resolve(dir, rel);
    if (!isInside(src, workspace) || !isInside(dst, dir) || !fs.existsSync(src)) continue;
    if (fs.existsSync(dst)) continue; // the project tracks it; the copy already has its own
    await fs.promises.mkdir(path.dirname(dst), { recursive: true });
    await fs.promises.symlink(src, dst);
    excluded.push('/' + rel.split(path.sep).join('/').replace(/\/+$/, ''));
  }

  if (!onHistory) await gitOk(dir, ['init', '-q'], 'git init');
  await fs.promises.mkdir(path.join(dir, '.git', 'info'), { recursive: true });
  await fs.promises.writeFile(path.join(dir, '.git', 'info', 'exclude'), excluded.join('\n') + '\n');
  await addAll(dir, 'Recording the base');
  await gitOk(dir, ['commit', '-q', '--allow-empty', '--no-verify', '-m', 'arena base'], 'Recording the base');
  await gitOk(dir, ['tag', '-f', BASE_TAG], 'Tagging the base');
}

/** Make the sandbox's current state the base (after the setup command, whose output is not the agent's work). */
export async function markBase(dir: string): Promise<void> {
  const s = sharedAt(dir);
  if (s) {
    await recordShared(dir, s, 'arena base (after setup)', true);
    return;
  }
  await addAll(dir, 'Recording the base');
  await gitOk(dir, ['commit', '-q', '--allow-empty', '--no-verify', '-m', 'arena base (after setup)'], 'Recording the base');
  await gitOk(dir, ['tag', '-f', BASE_TAG], 'Tagging the base');
}

export interface Snapshot {
  /** Commit in the copy's own repository that holds this state. */
  commit: string;
  patch: string;
  changedFiles: string[];
  insertions: number;
  deletions: number;
  /** Large files the agent wrote: left out of the patch, still on disk. */
  big: BigFile[];
}

function counted(commit: string, patch: string, numstat: string, big: BigFile[]): Snapshot {
  const changedFiles: string[] = [];
  let insertions = 0;
  let deletions = 0;
  for (const entry of numstat.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(entry);
    if (!m) continue;
    changedFiles.push(m[3]);
    insertions += m[1] === '-' ? 0 : Number(m[1]);
    deletions += m[2] === '-' ? 0 : Number(m[2]);
  }
  return { commit, patch, changedFiles, insertions, deletions, big };
}

/** Commit whatever the agent left in its sandbox and return it as one patch against the base. */
export async function snapshot(dir: string, label: string): Promise<Snapshot> {
  const s = sharedAt(dir);
  if (s) {
    const r = await recordShared(dir, s, label);
    return counted(r.commit, r.patch, r.numstat, r.big);
  }
  const big = await addAll(dir, 'Recording changes');
  await gitOk(dir, ['commit', '-q', '--allow-empty', '--no-verify', '-m', label], 'Recording changes');
  const room = { maxBuffer: 256 * 1024 * 1024 };
  const patch = await gitOk(dir, ['diff', '--binary', '--no-color', BASE_TAG, 'HEAD'], 'Reading the diff', room);
  const numstat = await gitOk(dir, ['diff', '--numstat', '-z', '--no-renames', BASE_TAG, 'HEAD'], 'Reading the diff', room);
  const commit = (await gitOk(dir, ['rev-parse', 'HEAD'], 'Reading the commit')).trim();
  return counted(commit, patch, numstat, big);
}

/** Whether anything in the sandbox differs from its last snapshot. */
export async function hasChanges(dir: string): Promise<boolean> {
  const s = sharedAt(dir);
  if (s) return sharedHasChanges(dir, s).catch(() => true);
  const status = await git(dir, ['status', '--porcelain']);
  return status.code !== 0 || status.stdout.trim().length > 0;
}

const NOT_WORK = /(^|\/)(node_modules|__pycache__|\.venv|venv|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.cache|\.arena)(\/|$)/;

/**
 * What an agent has changed so far, for someone looking in from outside while it works: the path in
 * the project and where the file can be read now. Newest first, `max` at most; `more` counts the rest.
 */
export async function peek(dir: string, max = 30): Promise<{ files: { rel: string; at: string }[]; more: number }> {
  let all: { rel: string; at: string }[] = [];
  const s = sharedAt(dir);
  if (s) {
    all = sharedTouched(dir, s);
  } else {
    const names = new Set<string>();
    const status = await git(dir, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']);
    const parts = status.code === 0 ? status.stdout.split('\0') : [];
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      names.add(e.slice(3));
      // A rename is followed by the old name, as an entry of its own.
      if (e[0] === 'R' || e[0] === 'C') i++;
    }
    const since = await git(dir, ['diff', '--name-only', '-z', BASE_TAG, 'HEAD']);
    if (since.code === 0) for (const n of since.stdout.split('\0')) if (n) names.add(n);
    all = [...names].map((rel) => ({ rel, at: path.join(dir, rel) }));
  }
  const timed: { rel: string; at: string; m: number }[] = [];
  for (const f of all) {
    if (NOT_WORK.test(f.rel)) continue;
    try {
      const st = fs.statSync(f.at);
      if (st.isFile()) timed.push({ ...f, m: st.mtimeMs });
    } catch {
      /* deleted, or a link to nowhere */
    }
  }
  timed.sort((a, b) => b.m - a.m);
  return { files: timed.slice(0, max).map(({ rel, at }) => ({ rel, at })), more: Math.max(0, timed.length - max) };
}

/** Drop anything changed since the last snapshot (used after turns that must not edit). */
export async function discardChanges(dir: string): Promise<boolean> {
  const s = sharedAt(dir);
  if (s) return sharedDiscard(dir, s);
  // Never in a folder that is not a sandbox of the arena: this throws work away.
  const ours = await git(dir, ['rev-parse', '-q', '--verify', `refs/tags/${BASE_TAG}`]);
  if (ours.code !== 0) throw new Error(`${dir} is not a sandbox of Agent Arena, so nothing in it is put back`);
  const status = await git(dir, ['status', '--porcelain']);
  const dirty = status.code === 0 && status.stdout.trim().length > 0;
  if (dirty) {
    await git(dir, ['reset', '-q', '--hard', 'HEAD']);
    await git(dir, ['clean', '-fdq']);
  }
  return dirty;
}

/** A file as it is in the base (`ref` omitted) or in a recorded candidate commit. Empty when it does not exist there. */
export async function fileAt(dir: string, file: string, ref?: string): Promise<string> {
  const r = await git(dir, ['show', `${ref ?? BASE_TAG}:${file}`], { maxBuffer: 32 * 1024 * 1024 });
  return r.code === 0 ? r.stdout : '';
}

export interface ApplyResult {
  ok: boolean;
  how: string;
  error?: string;
}

/**
 * Apply a candidate's patch to the real workspace, or with `reverse` take it out again. Called when
 * the user asks, or by itself when they chose that results are applied automatically.
 */
export async function applyToWorkspace(workspace: string, patchFile: string, reverse = false): Promise<ApplyResult> {
  const patch = await fs.promises.readFile(patchFile, 'utf8');
  if (!patch.trim()) return { ok: true, how: 'nothing to apply (the candidate changed no files)' };
  const base = ['apply', '--whitespace=nowarn', ...(reverse ? ['-R'] : [])];
  const check = await git(workspace, [...base, '--check', patchFile]);
  if (check.code === 0) {
    const r = await git(workspace, [...base, patchFile]);
    return r.code === 0 ? { ok: true, how: reverse ? 'taken out cleanly' : 'applied cleanly' } : { ok: false, how: 'apply', error: tail(r.stderr, 1500) };
  }
  if (await isGitRepo(workspace)) {
    const three = await git(workspace, [...base, '--3way', patchFile]);
    if (three.code === 0) return { ok: true, how: `${reverse ? 'taken out' : 'applied'} with a three-way merge (the workspace changed in between)` };
    return {
      ok: false,
      how: '3way',
      error:
        (reverse ? 'Those files were changed since the result was applied, so it cannot be taken out as one piece.\n' : 'The workspace changed since the run began and the patch no longer fits.\n') +
        tail(three.stderr || check.stderr, 1500),
    };
  }
  return { ok: false, how: 'check', error: tail(check.stderr, 1500) };
}

export interface ResultBranch {
  name: string;
  commit: string;
  /** The project commit the branch starts from. */
  from: string;
  /** True when the branch also holds, as its first commit, what was uncommitted when the run began. */
  withUncommitted: boolean;
}

/** A branch name from free text: lower case, letters, digits and hyphens. */
export function branchSlug(text: string, fallback: string): string {
  const slug = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return slug || fallback;
}

/**
 * Put a candidate on a new branch of the project, as one commit by the user. Nothing is checked
 * out and no file of the project changes. The commit sits on the commit the project was on when
 * the run began; when the change builds on work that was not committed then, that work comes
 * first as a commit of its own. Returns a reason instead when the copy has no link to the
 * project's history.
 */
export async function resultBranch(o: {
  workspace: string;
  sandbox: string;
  patchFile: string;
  message: string;
  /** Wanted name; a number is added when it is taken. */
  name: string;
  /** The branch made when the work began: the result goes on it, unless someone moved it since. */
  start?: { name: string; commit: string; gone?: boolean };
}): Promise<ResultBranch | { skipped: string }> {
  const origin = (await git(o.sandbox, ['rev-parse', '--verify', '-q', `${ORIGIN_TAG}^{commit}`])).stdout.trim();
  if (!origin) return { skipped: 'this project is not a git repository the result could be put on a branch of' };
  if (!(await fs.promises.readFile(o.patchFile, 'utf8')).trim()) return { skipped: 'the result changes no files' };

  const own = async (key: string): Promise<string> => (await run('git', ['-C', o.workspace, 'config', '--get', key])).stdout.trim();
  const who: string[] = [];
  const [name, email] = [await own('user.name'), await own('user.email')];
  if (name && email) who.push('-c', `user.name=${name}`, '-c', `user.email=${email}`);

  const repo = isShared(o.sandbox) ? gitDirOf(o.sandbox) : path.join(o.sandbox, '.git');
  const index = path.join(repo, `arena-result-${process.pid}.index`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  /** The tree of `parent` with the patch on it, or nothing when the patch does not fit there. */
  const treeOn = async (parent: string): Promise<string | undefined> => {
    await fs.promises.rm(index, { force: true });
    await gitOk(o.sandbox, ['read-tree', parent], 'Building the result', { env });
    const applied = await git(o.sandbox, ['apply', '--cached', '--whitespace=nowarn', o.patchFile], { env });
    if (applied.code !== 0) return undefined;
    return (await gitOk(o.sandbox, ['write-tree'], 'Building the result', { env })).trim();
  };
  const commitOf = async (tree: string, parent: string, message: string): Promise<string> =>
    (await gitOk(o.sandbox, [...who, 'commit-tree', tree, '-p', parent, '-m', message], 'Building the result')).trim();

  let commit: string;
  let withUncommitted = false;
  try {
    let parent = origin;
    let tree = await treeOn(origin);
    if (!tree) {
      // The change builds on what was uncommitted when the run began: that goes first.
      const baseTree = (await gitOk(o.sandbox, ['rev-parse', `${BASE_TAG}^{tree}`], 'Building the result')).trim();
      parent = await commitOf(baseTree, origin, 'Work in progress when the agents started\n\nWhat was in the project and not yet committed when the run began.');
      tree = await treeOn(parent);
      if (!tree) throw new Error('Building the result failed: the change does not fit the project it was made on');
      withUncommitted = true;
    }
    commit = await commitOf(tree, parent, o.message);
  } finally {
    await fs.promises.rm(index, { force: true });
  }
  await gitOk(o.sandbox, ['update-ref', 'refs/arena/result', commit], 'Building the result');

  // `arena/x` cannot exist next to a branch called `arena`; then the name is flattened.
  const taken = async (n: string): Promise<boolean> => (await git(o.workspace, ['show-ref', '--verify', '-q', `refs/heads/${n}`])).code === 0;
  let lastError = '';
  if (o.start && !o.start.gone && (await git(o.workspace, ['rev-parse', '-q', '--verify', `refs/heads/${o.start.name}`])).stdout.trim() === o.start.commit) {
    const moved = await git(o.workspace, [
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
      'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      isShared(o.sandbox) ? repo : o.sandbox, `+refs/arena/result:refs/heads/${o.start.name}`,
    ]);
    // Refused when it is checked out somewhere: then the result gets a branch of its own.
    if (moved.code === 0) return { name: o.start.name, commit, from: origin, withUncommitted };
  }
  for (const wanted of [o.name, o.name.replace(/\//g, '-')]) {
    let branch = wanted;
    for (let n = 2; await taken(branch); n++) branch = `${wanted}-${n}`;
    const fetched = await git(o.workspace, [
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
      'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      isShared(o.sandbox) ? repo : o.sandbox, `refs/arena/result:refs/heads/${branch}`,
    ]);
    if (fetched.code === 0) return { name: branch, commit, from: origin, withUncommitted };
    lastError = tail(fetched.stderr || fetched.error || '', 400).trim();
  }
  throw new Error(`Creating the branch failed: ${lastError}`);
}

/**
 * A branch of the project that holds it as it is right now, what is not committed included, made
 * from the folder the agents are about to work in. Nothing is checked out. undefined: the project
 * is not a git repository a branch could be made in.
 */
export async function startBranch(o: { workspace: string; sandbox: string; name: string }): Promise<{ name: string; commit: string; withUncommitted: boolean } | undefined> {
  const rev = async (what: string): Promise<string> => (await git(o.sandbox, ['rev-parse', '--verify', '-q', what])).stdout.trim();
  const origin = await rev(`${ORIGIN_TAG}^{commit}`);
  if (!origin) return undefined;
  const tree = await rev(`${BASE_TAG}^{tree}`);
  let commit = origin;
  const withUncommitted = tree !== '' && tree !== (await rev(`${origin}^{tree}`));
  if (withUncommitted) {
    const own = async (key: string): Promise<string> => (await run('git', ['-C', o.workspace, 'config', '--get', key])).stdout.trim();
    const [name, email] = [await own('user.name'), await own('user.email')];
    const who = name && email ? ['-c', `user.name=${name}`, '-c', `user.email=${email}`] : [];
    commit = (await gitOk(o.sandbox, [...who, 'commit-tree', tree, '-p', origin, '-m', 'Work in progress when the agents started\n\nWhat was in the project and not yet committed when the run began.'], 'Making the branch')).trim();
  }
  await gitOk(o.sandbox, ['update-ref', 'refs/arena/start', commit], 'Making the branch');
  const taken = async (n: string): Promise<boolean> => (await git(o.workspace, ['show-ref', '--verify', '-q', `refs/heads/${n}`])).code === 0;
  let lastError = '';
  // `arena/x` cannot exist next to a branch called `arena`; then the name is flattened.
  for (const wanted of [o.name, o.name.replace(/\//g, '-')]) {
    let branch = wanted;
    for (let n = 2; await taken(branch); n++) branch = `${wanted}-${n}`;
    const made = await git(o.workspace, [
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
      'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      isShared(o.sandbox) ? gitDirOf(o.sandbox) : o.sandbox, `refs/arena/start:refs/heads/${branch}`,
    ]);
    if (made.code === 0) return { name: branch, commit, withUncommitted };
    lastError = tail(made.stderr || made.error || '', 400).trim();
  }
  throw new Error(lastError || 'git would not make it');
}

/** Take a branch made by `startBranch` away again, only when it still is where it was put and nobody has it checked out. */
export async function dropBranch(workspace: string, b: { name: string; commit: string }): Promise<boolean> {
  const ref = `refs/heads/${b.name}`;
  const used = await git(workspace, ['worktree', 'list', '--porcelain']);
  if (used.code === 0 && used.stdout.split('\n').includes(`branch ${ref}`)) return false;
  return (await git(workspace, ['update-ref', '-d', ref, b.commit])).code === 0;
}

/**
 * `codex exec` records every folder it runs in as a trusted project in ~/.codex/config.toml.
 * When sandboxes are deleted, remove exactly those entries again (and nothing else).
 */
export async function forgetCodexProjects(underDir: string): Promise<number> {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const file = path.join(home, 'config.toml');
  let text: string;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch {
    return 0;
  }
  const root = path.resolve(underDir);
  const block = /\[projects\."((?:[^"\\\n]|\\.)*)"\]\ntrust_level = "trusted"\n\n?/g;
  let removed = 0;
  const next = text.replace(block, (all: string, p: string) => {
    const dir = p.replace(/\\(.)/g, '$1');
    if (!isInside(path.resolve(dir), root) || path.resolve(dir) === path.parse(root).root) return all;
    removed++;
    return '';
  });
  if (!removed) return 0;
  const tmp = `${file}.arena-${process.pid}.tmp`;
  const mode = (await fs.promises.stat(file)).mode & 0o777;
  await fs.promises.writeFile(tmp, next, { mode });
  await fs.promises.rename(tmp, file);
  return removed;
}

/** Delete sandboxes under `root` and the Codex trust entries they caused. */
export async function removeSandboxes(root: string): Promise<void> {
  if (!root || path.resolve(root) === path.parse(path.resolve(root)).root) return;
  await wipe(root);
  await forgetCodexProjects(root).catch(() => 0);
}
