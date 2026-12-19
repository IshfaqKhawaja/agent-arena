import * as fs from 'node:fs';
import * as path from 'node:path';
import { readState } from './arena';
import { removeSandboxes } from './sandbox';
import { unfinished } from './store';
import type { RunState } from './types';

/**
 * The agents' copies of the project are kept after a run so a follow-up can carry on in them. Kept
 * for every run, they fill the disk: a project with large files, run a few dozen times, can take
 * tens of gigabytes. So only the copies of the latest run of the `keep` most recent conversations
 * are kept, with every copy those runs still use, and the copies of a run still going. The runs
 * themselves (what was said, the results, the patches) are all kept.
 *
 * Returns the sandbox folders removed.
 */
export async function pruneCopies(runsDir: string, keep = 3): Promise<string[]> {
  let names: string[];
  try {
    names = fs.readdirSync(runsDir);
  } catch {
    return [];
  }
  const runs = names.map((n) => readState(path.join(runsDir, n))).filter((r): r is RunState => !!r && typeof r.sandboxRoot === 'string');
  const byId = new Map(runs.map((r) => [r.id, r]));
  const rootOf = (r: RunState): string => {
    let at = r;
    const seen = new Set<string>([r.id]);
    while (at.parent && byId.has(at.parent) && !seen.has(at.parent)) {
      seen.add(at.parent);
      at = byId.get(at.parent)!;
    }
    return at.id;
  };
  const latest = new Map<string, RunState>();
  for (const r of runs) {
    const k = rootOf(r);
    const had = latest.get(k);
    if (!had || r.startedAt > had.startedAt) latest.set(k, r);
  }
  const kept = new Set<string>();
  const keepRun = (r: RunState): void => {
    kept.add(path.resolve(r.sandboxRoot));
    // A discussion carries on in the copies of an earlier run: those stay with it.
    for (const dir of Object.values(r.copies ?? {})) kept.add(path.resolve(path.dirname(dir)));
  };
  for (const r of [...latest.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, keep)) {
    keepRun(r);
    // Stopped before its result: a follow-up carries on in the copies of the runs before it that were
    // stopped too, each agent where it last worked. Those stay until a run of it finishes.
    for (let at: RunState | undefined = r; at && unfinished(at); at = at.parent ? byId.get(at.parent) : undefined) keepRun(at);
  }
  for (const r of runs) if (r.status === 'running') keepRun(r);
  const removed: string[] = [];
  const busy = busyRoots();
  for (const r of runs) {
    const root = path.resolve(r.sandboxRoot);
    if (kept.has(root) || !fs.existsSync(root)) continue;
    // A job an agent started (training, a server) still runs in it.
    if (busy(root)) continue;
    await removeSandboxes(root).catch(() => undefined);
    removed.push(root);
  }
  return removed;
}

/**
 * Whether a process still works in a sandbox folder: its current folder is in it, or it sees the
 * project through a view whose layers are in it. Linux only; elsewhere nothing reads as busy.
 */
export function busyRoots(): (root: string) => boolean {
  if (process.platform !== 'linux') return () => false;
  const cwds: string[] = [];
  const mounts: string[] = [];
  const seenNs = new Set<string>();
  let pids: string[] = [];
  try {
    pids = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n));
  } catch {
    return () => false;
  }
  for (const pid of pids) {
    try {
      cwds.push(fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch {
      /* gone, or not ours */
    }
    try {
      const ns = fs.readlinkSync(`/proc/${pid}/ns/mnt`);
      if (seenNs.has(ns)) continue;
      seenNs.add(ns);
      mounts.push(fs.readFileSync(`/proc/${pid}/mountinfo`, 'utf8'));
    } catch {
      /* gone, or not ours */
    }
  }
  return (root: string): boolean => {
    const r = root.endsWith(path.sep) ? root : root + path.sep;
    return cwds.some((c) => c === root || c.startsWith(r)) || mounts.some((m) => m.includes(r));
  };
}
