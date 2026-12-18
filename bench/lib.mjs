// Shared by the benchmark scripts: reading tasks, making a fresh copy of a task's project, and
// running and counting its tests.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BENCH = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.dirname(BENCH);
export const TASKS = path.join(BENCH, 'tasks');
/** Where the hidden tests are put in a copy being graded. Never present while the agents work. */
export const HIDDEN_DIR = 'bench_hidden';

/**
 * A task: tasks/<id>/task.json, the starting project in repo/, the grading tests in hidden/ and a
 * reference solution in solution/ (files laid over repo/; used only to check the task).
 */
export function loadTasks(only = []) {
  const ids = fs.readdirSync(TASKS).filter((d) => fs.existsSync(path.join(TASKS, d, 'task.json'))).sort();
  return ids.filter((id) => !only.length || only.includes(id)).map((id) => {
    const dir = path.join(TASKS, id);
    const t = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
    for (const k of ['title', 'language', 'prompt', 'test', 'grade']) if (!t[k]) throw new Error(`${id}: task.json has no "${k}"`);
    return { ...t, id, dir };
  });
}

export function copyDir(from, to) {
  // Build leftovers from someone's local test runs never become part of a task.
  const junk = new Set(['__pycache__', 'node_modules', '.pytest_cache']);
  fs.cpSync(from, to, { recursive: true, filter: (src) => !junk.has(path.basename(src)) && !src.endsWith('.pyc') });
}

export function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `arena-bench-${prefix}-`));
}

/** The task's starting project in a new folder, as a git repository with one commit. */
export async function freshRepo(task, prefix = task.id) {
  const dir = tmpDir(prefix);
  copyDir(path.join(task.dir, 'repo'), dir);
  const git = (...args) => sh('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', ...args], { cwd: dir });
  await git('init', '-q');
  await git('add', '-A');
  await git('commit', '-qm', 'start');
  return dir;
}

/** Run a command; never throws for a failing exit code. */
export function sh(cmd, args, { cwd, timeoutMs = 10 * 60 * 1000, env, input } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    if (input !== undefined) p.stdin.end(input);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-p.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }, timeoutMs);
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? -1 : code, out, timedOut });
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out: String(e), timedOut: false });
    });
  });
}

/** A shell command line, run with bash in `cwd`. */
export function shell(line, cwd, timeoutMs) {
  return sh('bash', ['-c', line], { cwd, timeoutMs });
}

/**
 * Passed and total tests from a test run's output. `format`: node-tap (node --test
 * --test-reporter=tap) or unittest (python -m unittest -v).
 */
export function countTests(format, out) {
  if (format === 'node-tap') {
    const n = (k) => Number((out.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [])[1] ?? NaN);
    const pass = n('pass');
    const total = n('tests');
    return Number.isFinite(pass) && Number.isFinite(total) ? { passed: pass, total } : { passed: 0, total: 0 };
  }
  if (format === 'unittest') {
    const ran = Number((out.match(/^Ran (\d+) tests?/m) || [])[1] ?? NaN);
    if (!Number.isFinite(ran)) return { passed: 0, total: 0 };
    const bad = (k) => Number((out.match(new RegExp(`${k}=(\\d+)`)) || [])[1] ?? 0);
    const failedLine = /^FAILED \(/m.test(out);
    // unittest counts each failing subTest as a failure of its own, so failures can exceed the
    // tests run: the passed count is then too low, and is kept from going below zero. Hidden
    // tests should not use subTest.
    return { passed: failedLine ? Math.max(0, ran - bad('failures') - bad('errors')) : ran, total: ran };
  }
  throw new Error(`unknown test format ${format}`);
}

/** Lay the hidden tests into a copy and run the grading command. */
export async function grade(task, dir) {
  fs.rmSync(path.join(dir, HIDDEN_DIR), { recursive: true, force: true });
  copyDir(path.join(task.dir, 'hidden'), path.join(dir, HIDDEN_DIR));
  const r = await shell(task.grade.command, dir, 5 * 60 * 1000);
  return { ...countTests(task.grade.format, r.out), out: r.out };
}

/** The task's visible tests, as the agents run them. */
export async function visible(task, dir) {
  const r = await shell(task.test.command, dir, 5 * 60 * 1000);
  return { ...countTests(task.test.format, r.out), code: r.code, out: r.out };
}
