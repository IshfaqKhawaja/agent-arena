#!/usr/bin/env node
// Runs the benchmark: every task under every condition, through the Agent Arena CLI exactly as a
// user would run it, then grades the result each run picked against the task's hidden tests.
//
//   node bench/run.mjs [--tasks a,b] [--conditions claude,codex,arena] [--repeat n]
//                      [--out bench/results/<name>] [--timeout-min 90] [--jobs n] [--dry]
//
// Results go to <out>/results.jsonl, one line per run, written as each run ends; a run already in
// that file is skipped, so an interrupted benchmark picks up where it stopped. Then run report.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { BENCH, ROOT, freshRepo, grade, loadTasks, sh, visible } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const list = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);

const conditions = JSON.parse(fs.readFileSync(opt('conditions-file', path.join(BENCH, 'conditions.json')), 'utf8'));
const wanted = list(opt('conditions')).length ? list(opt('conditions')) : Object.keys(conditions);
for (const c of wanted) if (!conditions[c]) throw new Error(`unknown condition "${c}"; known: ${Object.keys(conditions).join(', ')}`);
const tasks = loadTasks(list(opt('tasks')));
const repeat = Math.max(1, Number(opt('repeat', '1')));
const timeoutMs = Number(opt('timeout-min', '90')) * 60 * 1000;
const out = path.resolve(opt('out', path.join(BENCH, 'results', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))));
const dry = args.includes('--dry');
const cli = path.join(ROOT, 'out', 'cli.js');
if (!fs.existsSync(cli)) throw new Error('Build first: npm run build');
const { removeSandboxes } = createRequire(import.meta.url)(path.join(ROOT, 'out', 'engine', 'index.js'));

fs.mkdirSync(out, { recursive: true });
const resultsFile = path.join(out, 'results.jsonl');
const done = new Set(fs.existsSync(resultsFile) ? fs.readFileSync(resultsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  const r = JSON.parse(l);
  return `${r.task}|${r.condition}|${r.rep}`;
}) : []);
fs.writeFileSync(path.join(out, 'setup.json'), JSON.stringify({ started: new Date().toISOString(), conditions: Object.fromEntries(wanted.map((c) => [c, conditions[c]])), tasks: tasks.map((t) => t.id), repeat }, null, 2));

const jobs = [];
for (let rep = 1; rep <= repeat; rep++) for (const task of tasks) for (const c of wanted) if (!done.has(`${task.id}|${c}|${rep}`)) jobs.push({ task, c, rep });
console.log(`${jobs.length} run(s) to do (${done.size} already in ${resultsFile})`);
if (dry) {
  for (const j of jobs) console.log(`  ${j.task.id} · ${j.c} · #${j.rep}`);
  process.exit(0);
}

const sum = (state, k) => state.agents.reduce((n, a) => n + (a.usage?.[k] ?? 0), 0);

// --jobs n runs n at a time. Each run has its own workspace, run folder and sandboxes; only the
// agents' logins (and their usage limits) are shared.
const width = Math.max(1, Number(opt('jobs', '1')));
let next = 0;
await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, async () => {
  while (next < jobs.length) {
    const i = next++;
    await runOne(i, jobs[i]);
  }
}));
console.log(`\nDone. Report: node bench/report.mjs ${path.relative(process.cwd(), out) || out}`);

async function runOne(i, { task, c, rep }) {
  const label = `[${i + 1}/${jobs.length}] ${task.id} · ${c} · #${rep}`;
  console.log(`${new Date().toISOString().slice(11, 19)} start ${label}`);
  const ws = await freshRepo(task, `${task.id}-${c}`);
  const runs = path.join(out, 'runs', `${task.id}--${c}--${rep}`);
  fs.rmSync(runs, { recursive: true, force: true });
  fs.mkdirSync(runs, { recursive: true });
  const t0 = Date.now();
  const r = await sh(process.execPath, [cli, 'run', task.prompt, '--workspace', ws, '--runs', runs, '--ask', 'never', '--mode', 'solve',
    '--test', task.test.command, '--no-writeup', '--no-branch', '--quiet', ...conditions[c].args], { cwd: ws, timeoutMs });
  fs.writeFileSync(path.join(runs, 'cli-output.txt'), r.out);
  const row = { task: task.id, condition: c, rep, language: task.language, difficulty: task.difficulty ?? 'hard', seconds: Math.round((Date.now() - t0) / 1000), timedOut: r.timedOut };
  let state;
  try {
    const dir = fs.readdirSync(runs).find((d) => fs.existsSync(path.join(runs, d, 'state.json')));
    state = dir && JSON.parse(fs.readFileSync(path.join(runs, dir, 'state.json'), 'utf8'));
  } catch {
    state = undefined;
  }
  if (!state) {
    Object.assign(row, { status: 'no-run', solved: false, hiddenPassed: 0, hiddenTotal: 0, error: r.out.slice(-800) });
  } else {
    const v = state.verdict;
    const ready = state.candidates.filter((x) => x.status === 'ready');
    const pick = (v && state.candidates.find((x) => x.id === v.winner)) || (ready.length === 1 ? ready[0] : undefined);
    Object.assign(row, {
      run: state.id, status: state.status, error: state.error, decidedBy: v?.decidedBy, winner: pick?.id, winnerKind: pick?.kind,
      candidates: state.candidates.length,
      costUsd: +sum(state, 'costUsd').toFixed(4), planUsd: +sum(state, 'planUsd').toFixed(4),
      inputTokens: sum(state, 'inputTokens'), outputTokens: sum(state, 'outputTokens'), turns: sum(state, 'turns'),
      runSeconds: state.endedAt ? Math.round((state.endedAt - state.startedAt) / 1000) : undefined,
      changedFiles: pick?.changedFiles?.length ?? 0,
      // Where it went: by kind of step (propose, review, discuss, merge, vote, judge…).
      byJob: (state.steps ?? []).reduce((m, s) => {
        const j = (m[s.job] ??= { costUsd: 0, tokens: 0, turns: 0 });
        j.costUsd = +(j.costUsd + s.usage.costUsd).toFixed(4);
        j.tokens += s.usage.inputTokens + s.usage.outputTokens;
        j.turns += 1;
        return m;
      }, {}),
    });
    // Grade the picked result on a clean copy: its patch, then the hidden tests.
    const graded = await freshRepo(task, `${task.id}-${c}-graded`);
    let applied = true;
    if (pick?.patchFile && pick.changedFiles?.length) {
      const a = await sh('git', ['apply', '--whitespace=nowarn', pick.patchFile], { cwd: graded });
      applied = a.code === 0;
      if (!applied) row.applyError = a.out.slice(-500);
    }
    const h = applied ? await grade(task, graded) : { passed: 0, total: 0 };
    const vis = applied ? await visible(task, graded) : { passed: 0, total: 0 };
    Object.assign(row, { hiddenPassed: h.passed, hiddenTotal: h.total, visiblePassed: vis.passed, visibleTotal: vis.total, solved: !!pick && h.total > 0 && h.passed === h.total });
    fs.rmSync(graded, { recursive: true, force: true });
    await removeSandboxes(state.sandboxRoot).catch(() => {});
  }
  fs.rmSync(ws, { recursive: true, force: true });
  fs.appendFileSync(resultsFile, JSON.stringify(row) + '\n');
  console.log(`${new Date().toISOString().slice(11, 19)} end   ${label}: ${row.solved ? 'SOLVED' : 'not solved'} · hidden ${row.hiddenPassed}/${row.hiddenTotal} · ${row.status} · ${row.seconds}s${row.costUsd !== undefined ? ` · $${row.costUsd}` : ''}`);
}
