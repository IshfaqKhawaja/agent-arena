#!/usr/bin/env node
// Sums up a benchmark run: per condition, how many tasks were solved (every hidden test passing),
// the share of hidden tests passed, cost and time; and per task, who solved it.
//   node bench/report.mjs bench/results/<name>
// Writes <name>/report.md and prints it.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? '');
const file = path.join(dir, 'results.jsonl');
if (!fs.existsSync(file)) {
  console.error(`No results.jsonl in ${dir}`);
  process.exit(1);
}
const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const setup = fs.existsSync(path.join(dir, 'setup.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'setup.json'), 'utf8')) : { conditions: {} };
const conds = [...new Set(rows.map((r) => r.condition))];
const tasks = [...new Set(rows.map((r) => r.task))].sort();
const label = (c) => setup.conditions?.[c]?.label ?? c;
const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
const money = (x) => (Number.isFinite(x) ? `$${x.toFixed(2)}` : '–');
const mins = (s) => (Number.isFinite(s) ? `${(s / 60).toFixed(1)} min` : '–');
const share = (r) => (r.hiddenTotal ? r.hiddenPassed / r.hiddenTotal : 0);

const lines = [];
lines.push(`# Agent Arena benchmark`, '', `${tasks.length} tasks · ${rows.length} runs · ${dir}`, '');
const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);
lines.push('| Condition | Solved | Hidden tests passed (mean) | Cost (API prices, total) | Cost per solved task | Tokens per run (median, in + out) | Time per run (median) |', '|---|---|---|---|---|---|---|');
const perCond = {};
for (const c of conds) {
  const rs = rows.filter((r) => r.condition === c);
  const solved = rs.filter((r) => r.solved).length;
  const cost = rs.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  // An agent that reports tokens but no price (Codex) shows as $0: say so rather than print $0.
  const priced = cost > 0 || !rs.some((r) => r.inputTokens > 0);
  perCond[c] = { solved, runs: rs.length };
  lines.push(`| ${label(c)} | ${solved}/${rs.length} (${pct(solved, rs.length)}) | ${pct(rs.reduce((n, r) => n + share(r), 0), rs.length)} | ${priced ? money(cost) : 'not reported'} | ${priced && solved ? money(cost / solved) : '–'} | ${tok(median(rs.map((r) => (r.inputTokens ?? 0) + (r.outputTokens ?? 0))))} | ${mins(median(rs.map((r) => r.seconds)))} |`);
}
// The best single agent per task, chosen after the fact: an upper bound no single run reaches by itself.
const singles = conds.filter((c) => c !== 'arena');
if (singles.length > 1) {
  let solved = 0;
  for (const t of tasks) if (rows.some((r) => r.task === t && singles.includes(r.condition) && r.solved)) solved++;
  lines.push(`| Best single agent per task (picked afterwards) | ${solved}/${tasks.length} (${pct(solved, tasks.length)}) | | | | | |`);
}
for (const d of ['hard', 'easy']) {
  const rs = rows.filter((r) => (r.difficulty ?? 'hard') === d);
  if (!rs.length || rs.length === rows.length) continue;
  lines.push('', `**${d === 'hard' ? 'Hard' : 'Easy'} tasks only:** ` + conds.map((c) => {
    const x = rs.filter((r) => r.condition === c);
    return `${label(c)} ${x.filter((r) => r.solved).length}/${x.length}, ${money(x.reduce((n, r) => n + (r.costUsd ?? 0), 0))}`;
  }).join(' · '));
}
lines.push('', 'Cost is what the agents report at API prices; on a subscription login it counts against the plan instead of being charged. Codex reports tokens but no price, so a cost that includes Codex leaves its share out: compare tokens for those.', '');

lines.push('## Per task', '', `| Task | ${conds.map(label).join(' | ')} |`, `|---|${conds.map(() => '---').join('|')}|`);
for (const t of tasks) {
  const cell = (c) => {
    const rs = rows.filter((r) => r.task === t && r.condition === c);
    if (!rs.length) return '';
    return rs.map((r) => `${r.solved ? '✔' : '✖'} ${r.hiddenPassed}/${r.hiddenTotal}${r.status !== 'done' ? ` (${r.status})` : ''}`).join(', ');
  };
  lines.push(`| ${t} | ${conds.map(cell).join(' | ')} |`);
}

if (perCond.arena) {
  const pairs = [];
  for (const s of singles) {
    let win = 0, loss = 0;
    for (const t of tasks) {
      const a = rows.filter((r) => r.task === t && r.condition === 'arena');
      const b = rows.filter((r) => r.task === t && r.condition === s);
      if (!a.length || !b.length) continue;
      const sa = a.filter((r) => r.solved).length / a.length;
      const sb = b.filter((r) => r.solved).length / b.length;
      if (sa > sb) win++;
      else if (sb > sa) loss++;
    }
    pairs.push(`- Arena against ${label(s)}: solved more on ${win} task(s), fewer on ${loss}.`);
  }
  lines.push('', '## Head to head', '', ...pairs);
}
const failed = rows.filter((r) => r.status !== 'done');
if (failed.length) lines.push('', '## Runs that did not finish', '', ...failed.map((r) => `- ${r.task} · ${label(r.condition)} · #${r.rep}: ${r.status}${r.error ? ` — ${String(r.error).split('\n')[0].slice(0, 200)}` : ''}`));

const text = lines.join('\n') + '\n';
fs.writeFileSync(path.join(dir, 'report.md'), text);
console.log(text);
