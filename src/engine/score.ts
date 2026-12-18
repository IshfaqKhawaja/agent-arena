import type { Candidate, PeerPick, Ranking } from './types';

function meanScore(c: Candidate): number | undefined {
  const scores = (c.test?.cases ?? []).map((k) => k.score).filter((s): s is number => typeof s === 'number');
  return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : undefined;
}

/**
 * Whom the agents' rankings pick. Each ranking gives a candidate as many points as it ranks others
 * below it; one it left out gets none. Most points wins; a tie goes to the scoreboard's order.
 */
export function peerPick(rankings: Ranking[], candidates: Candidate[]): PeerPick | undefined {
  if (!rankings.length || !candidates.length) return undefined;
  const n = candidates.length;
  const points: Record<string, number> = Object.fromEntries(candidates.map((c) => [c.id, 0]));
  const firsts = new Map<string, number>();
  for (const r of rankings) {
    r.order.forEach((id, i) => {
      if (id in points) points[id] += n - 1 - i;
    });
    if (r.order[0]) firsts.set(r.order[0], (firsts.get(r.order[0]) ?? 0) + 1);
  }
  const board = [...candidates].sort(compareCandidates).map((c) => c.id);
  const winner = [...board].sort((a, b) => points[b] - points[a] || board.indexOf(a) - board.indexOf(b))[0];
  return { winner, points, firsts: firsts.get(winner) ?? 0, voters: rankings.length };
}

/** Negative: `a` ranks ahead of `b`. Tests first, then scores, then the merged one, then the smaller change. */
export function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.test && !b.test) return -1;
  if (!a.test && b.test) return 1;
  if (a.test && b.test) {
    if (a.test.passed !== b.test.passed) return b.test.passed - a.test.passed;
    const sa = meanScore(a);
    const sb = meanScore(b);
    if (sa !== undefined && sb !== undefined && Math.abs(sa - sb) > 1e-9) return sb - sa;
  }
  if (a.kind !== b.kind) return a.kind === 'merged' ? -1 : 1;
  if (a.kind === 'merged' && a.round !== b.round) return b.round - a.round;
  return a.insertions + a.deletions - (b.insertions + b.deletions);
}

export function rank(candidates: Candidate[]): Candidate[] {
  return candidates.filter((c) => c.status === 'ready').sort(compareCandidates);
}

/** Case ids, in first-seen order, across the given candidates. */
export function caseIds(candidates: Candidate[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    for (const k of c.test?.cases ?? []) {
      if (!seen.has(k.id)) {
        seen.add(k.id);
        ids.push(k.id);
      }
    }
  }
  return ids;
}

/** Cases that at least one of `others` passes and `c` does not. */
export function lostCases(c: Candidate, others: Candidate[]): string[] {
  if (!c.test) return [];
  const mine = new Map(c.test.cases.map((k) => [k.id, k.pass]));
  const lost: string[] = [];
  for (const id of caseIds(others)) {
    const someonePasses = others.some((o) => o.test?.cases.some((k) => k.id === id && k.pass));
    if (someonePasses && mine.get(id) !== true) lost.push(id);
  }
  return lost;
}

/** The scoreboard as a Markdown table, for prompts and the CLI. */
export function scoreboardText(candidates: Candidate[], maxCases = 120): string {
  const tested = candidates.filter((c) => c.status === 'ready' && c.test);
  if (!tested.length) return '(no test results)';
  let ids = caseIds(tested);
  let note = '';
  if (ids.length > maxCases) {
    // Too many to list: keep the cases the candidates disagree on, then failures.
    const split = ids.filter((id) => new Set(tested.map((c) => c.test!.cases.find((k) => k.id === id)?.pass)).size > 1);
    const failing = ids.filter((id) => !split.includes(id) && tested.some((c) => c.test!.cases.find((k) => k.id === id)?.pass === false));
    const shown = [...split, ...failing].slice(0, maxCases);
    note = `\n(${ids.length} cases in all; showing the ${shown.length} where candidates differ or fail. Every other case passes for all.)`;
    ids = shown;
  }
  const cell = (c: Candidate, id: string): string => {
    const k = c.test!.cases.find((x) => x.id === id);
    if (!k) return '-';
    const mark = k.pass ? 'pass' : 'FAIL';
    return k.score !== undefined ? `${mark} (${Number(k.score.toFixed(3))})` : mark;
  };
  const head = `| case | ${tested.map((c) => c.id).join(' | ')} |`;
  const sep = `|---|${tested.map(() => '---').join('|')}|`;
  const rows = ids.map((id) => `| ${id.replace(/\|/g, '/')} | ${tested.map((c) => cell(c, id)).join(' | ')} |`);
  const total = `| **passed** | ${tested.map((c) => `${c.test!.passed}/${c.test!.total}`).join(' | ')} |`;
  return [head, sep, ...rows, total].join('\n') + note;
}
