import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Where a project's runs are kept: one folder per project, named after the project's path, as
 * Claude Code does. The panel and the CLI use the same one, so a project's history is the same
 * however it is opened.
 */
export function projectHome(workspace: string, home = path.join(os.homedir(), '.agent-arena')): string {
  const full = path.resolve(workspace);
  const dir = path.join(home, 'projects', full.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const note = path.join(dir, 'project.json');
  if (!fs.existsSync(note)) fs.writeFileSync(note, JSON.stringify({ path: full }, null, 1) + '\n');
  return dir;
}

/** The runs of one project. */
export function projectRuns(workspace: string, home?: string): string {
  const dir = path.join(projectHome(workspace, home), 'runs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Every project's runs folder, and the one runs went to before they were kept per project. */
export function allRunRoots(home = path.join(os.homedir(), '.agent-arena')): string[] {
  const projects = path.join(home, 'projects');
  const roots = fs.existsSync(projects) ? fs.readdirSync(projects).map((p) => path.join(projects, p, 'runs')) : [];
  return [...roots, path.join(home, 'runs')].filter((r) => fs.existsSync(r));
}

/**
 * Moves the runs and attachments kept under `from` (a folder with `runs/` and `attachments/`) to
 * `to`, and rewrites the paths a run keeps in its `state.json`. A run still going, or one `to`
 * already has, stays where it is. Returns how many runs moved.
 */
export function moveRuns(from: string, to: string): number {
  if (path.resolve(from) === path.resolve(to)) return 0;
  const runsFrom = path.join(from, 'runs');
  if (!fs.existsSync(runsFrom)) return 0;
  // Inside a state.json the folders are JSON strings: on Windows their backslashes are doubled.
  const quoted = (p: string): string => JSON.stringify(path.resolve(p) + path.sep).slice(1, -1);
  const now = quoted(to);
  const move = (a: string, b: string): void => {
    fs.mkdirSync(path.dirname(b), { recursive: true });
    try {
      fs.renameSync(a, b);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      fs.cpSync(a, b, { recursive: true });
      fs.rmSync(a, { recursive: true, force: true });
    }
  };
  let moved = 0;
  for (const id of fs.readdirSync(runsFrom)) {
    const a = path.join(runsFrom, id);
    const b = path.join(to, 'runs', id);
    const file = path.join(a, 'state.json');
    if (!fs.existsSync(file) || fs.existsSync(b)) continue;
    const text = fs.readFileSync(file, 'utf8');
    let state: { status?: string; runDir?: string };
    try {
      state = JSON.parse(text) as typeof state;
    } catch {
      continue;
    }
    if (state.status === 'running') continue;
    // A run copied here from elsewhere still records the folder it was made in: both are rewritten.
    const bases = new Set([quoted(from)]);
    if (state.runDir) bases.add(quoted(path.dirname(path.dirname(state.runDir))));
    let out = text;
    for (const was of bases) out = out.split(was).join(now);
    move(a, b);
    fs.writeFileSync(path.join(b, 'state.json'), out);
    moved++;
  }
  const attFrom = path.join(from, 'attachments');
  if (fs.existsSync(attFrom)) {
    for (const name of fs.readdirSync(attFrom)) {
      const b = path.join(to, 'attachments', name);
      if (!fs.existsSync(b)) move(path.join(attFrom, name), b);
    }
  }
  return moved;
}
