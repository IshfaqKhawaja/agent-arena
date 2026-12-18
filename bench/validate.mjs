#!/usr/bin/env node
// Checks every task before it is used: the starting project does not already pass the hidden tests,
// and the reference solution passes both the visible and the hidden tests.
//   node bench/validate.mjs [task-id ...]
import fs from 'node:fs';
import path from 'node:path';
import { copyDir, freshRepo, grade, loadTasks, visible } from './lib.mjs';

const tasks = loadTasks(process.argv.slice(2));
let bad = 0;
for (const task of tasks) {
  const problems = [];
  for (const d of ['repo', 'hidden', 'solution']) if (!fs.existsSync(path.join(task.dir, d))) problems.push(`no ${d}/ folder`);
  if (problems.length) {
    console.log(`✖ ${task.id}: ${problems.join('; ')}`);
    bad++;
    continue;
  }
  const start = await freshRepo(task, `${task.id}-start`);
  const v0 = await visible(task, start);
  const h0 = await grade(task, start);
  const solved = await freshRepo(task, `${task.id}-ref`);
  copyDir(path.join(task.dir, 'solution'), solved);
  const v1 = await visible(task, solved);
  const h1 = await grade(task, solved);
  if (!h0.total && !h1.total) problems.push('the hidden tests did not run');
  if (h0.total && h0.passed === h0.total) problems.push('the starting project already passes every hidden test');
  if (!h1.total || h1.passed !== h1.total) problems.push(`the reference solution fails hidden tests (${h1.passed}/${h1.total})\n${h1.out.slice(-1500)}`);
  if (!v1.total || v1.passed !== v1.total) problems.push(`the reference solution fails visible tests (${v1.passed}/${v1.total})\n${v1.out.slice(-1500)}`);
  if (h1.total && h1.total < 4) problems.push(`only ${h1.total} hidden tests: too coarse to grade`);
  fs.rmSync(start, { recursive: true, force: true });
  fs.rmSync(solved, { recursive: true, force: true });
  const line = `start: visible ${v0.passed}/${v0.total}, hidden ${h0.passed}/${h0.total} · reference: visible ${v1.passed}/${v1.total}, hidden ${h1.passed}/${h1.total}`;
  if (problems.length) {
    bad++;
    console.log(`✖ ${task.id} (${line})\n  - ${problems.join('\n  - ')}`);
  } else console.log(`✔ ${task.id} (${line})`);
}
console.log(`\n${tasks.length - bad} of ${tasks.length} tasks valid`);
process.exit(bad ? 1 : 0);
