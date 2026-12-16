import * as fs from 'node:fs';
import * as path from 'node:path';
import { folderOf, isShared, pathIn, runIn } from './sandbox';
import type { TestCase, TestConfig, TestResult } from './types';

/**
 * Runs the project's test command inside one candidate's copy and turns the result into cases.
 * Sources, in order: a JSON report file, JUnit XML, a JSON object on stdout, the exit code.
 *
 * JSON shapes accepted:
 *   {"cases": [{"id": "clip-1", "pass": true, "score": 0.9, "detail": "..."}]}
 *   {"clip-1": true, "clip-2": 0.4, "clip-3": {"pass": false, "detail": "..."}}
 */

function toCase(id: string, v: unknown, passScore: number): TestCase | undefined {
  if (typeof v === 'boolean') return { id, pass: v };
  if (typeof v === 'number' && Number.isFinite(v)) return { id, pass: v >= passScore, score: v };
  if (typeof v === 'string') {
    const s = v.toLowerCase();
    if (['pass', 'passed', 'ok', 'success'].includes(s)) return { id, pass: true };
    if (['fail', 'failed', 'error', 'ko'].includes(s)) return { id, pass: false };
    return undefined;
  }
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const score = typeof o.score === 'number' && Number.isFinite(o.score) ? o.score : undefined;
  const flag = o.pass ?? o.passed ?? o.ok ?? o.success ?? o.status ?? o.result;
  let pass: boolean | undefined;
  if (typeof flag === 'boolean') pass = flag;
  else if (typeof flag === 'string') pass = toCase(id, flag, passScore)?.pass;
  if (pass === undefined && score !== undefined) pass = score >= passScore;
  if (pass === undefined) return undefined;
  const detail = [o.detail, o.message, o.reason, o.error].find((d) => typeof d === 'string') as string | undefined;
  return { id, pass, score, detail: detail?.slice(0, 2000) };
}

export function casesFromJson(data: unknown, passScore: number): TestCase[] | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const root = data as Record<string, unknown>;
  const list = Array.isArray(data) ? data : (root.cases ?? root.tests ?? root.results);
  const cases: TestCase[] = [];
  if (Array.isArray(list)) {
    list.forEach((item, i) => {
      const o = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
      const id = String(o.id ?? o.name ?? o.case ?? o.title ?? `case-${i + 1}`);
      const c = toCase(id, item, passScore);
      if (c) cases.push(c);
    });
    return cases.length ? cases : undefined;
  }
  const map = typeof list === 'object' && list !== null ? (list as Record<string, unknown>) : root;
  for (const [id, v] of Object.entries(map)) {
    const c = toCase(id, v, passScore);
    if (c) cases.push(c);
  }
  return cases.length ? cases : undefined;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? unescapeXml(m[2] ?? m[3] ?? '') : undefined;
}

export function casesFromJunit(xml: string): TestCase[] {
  const cases: TestCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const open = m[1];
    const body = m[3] ?? '';
    const name = attr(open, 'name') ?? `case-${cases.length + 1}`;
    const cls = attr(open, 'classname');
    if (/<skipped\b/.test(body)) continue;
    const fail = /<(failure|error)\b([^>]*)>?/.exec(body);
    const detail = fail ? (attr(fail[2], 'message') ?? '').slice(0, 2000) : undefined;
    cases.push({ id: cls ? `${cls}::${name}` : name, pass: !fail, detail });
  }
  return cases;
}

function readJunit(target: string): TestCase[] | undefined {
  if (!fs.existsSync(target)) return undefined;
  const files = fs.statSync(target).isDirectory()
    ? fs
        .readdirSync(target)
        .filter((f) => f.endsWith('.xml'))
        .map((f) => path.join(target, f))
    : [target];
  const cases = files.flatMap((f) => casesFromJunit(fs.readFileSync(f, 'utf8')));
  return cases.length ? cases : undefined;
}

/** The last line (or the whole output) that is a JSON object with cases in it. */
function casesFromStdout(stdout: string, passScore: number): TestCase[] | undefined {
  const tryParse = (s: string): TestCase[] | undefined => {
    try {
      const data: unknown = JSON.parse(s);
      if (typeof data !== 'object' || data === null) return undefined;
      const o = data as Record<string, unknown>;
      // Only an explicit report counts here: arbitrary JSON log lines must not be read as cases.
      if (!Array.isArray(o.cases) && !(typeof o.cases === 'object' && o.cases !== null)) return undefined;
      return casesFromJson(data, passScore);
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(stdout.trim());
  if (whole) return whole;
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i--) {
    const line = lines[i].trim();
    if (line.startsWith('{') && line.endsWith('}')) {
      const c = tryParse(line);
      if (c) return c;
    }
  }
  return undefined;
}

export interface TestRun {
  config: TestConfig;
  sandbox: string;
  logFile: string;
  env: Record<string, string>;
  signal: AbortSignal;
  onLine?: (line: string) => void;
}

export async function runTests(t: TestRun): Promise<TestResult> {
  const shared = isShared(t.sandbox);
  let reportPath = t.config.report ? path.resolve(t.sandbox, t.config.report) : undefined;
  let junitPath = t.config.junit ? path.resolve(t.sandbox, t.config.junit) : undefined;
  // A report left by an earlier run (or by the agent) must not be mistaken for this run's.
  if (!shared) {
    if (reportPath) fs.rmSync(reportPath, { force: true });
    if (junitPath && fs.existsSync(junitPath) && fs.statSync(junitPath).isFile()) fs.rmSync(junitPath, { force: true });
  }

  const started = Date.now();
  const r = await runIn(t.sandbox, t.config.command, [], {
    shell: true,
    env: { ...process.env, ...t.env },
    timeoutMs: t.config.timeoutSec * 1000,
    signal: t.signal,
    onStdout: t.onLine,
    onStderr: t.onLine,
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  if (shared) {
    // The command wrote inside the agent's view. A report is this run's only if it was written since the run began.
    const fresh = (rel: string): string | undefined => {
      const folder = folderOf(t.sandbox);
      const inside = path.relative(folder, path.resolve(folder, rel));
      const p = inside.startsWith('..') || path.isAbsolute(inside) ? path.resolve(folder, rel) : pathIn(t.sandbox, inside);
      if (!p || !fs.existsSync(p)) return undefined;
      const st = fs.statSync(p);
      return st.isDirectory() || st.mtimeMs >= started - 2000 ? p : undefined;
    };
    reportPath = t.config.report ? fresh(t.config.report) : undefined;
    junitPath = t.config.junit ? fresh(t.config.junit) : undefined;
  }
  fs.mkdirSync(path.dirname(t.logFile), { recursive: true });
  fs.writeFileSync(
    t.logFile,
    `$ ${t.config.command}\n[exit ${r.code}${r.timedOut ? ', timed out' : ''}${r.error ? ', ' + r.error : ''}]\n\n` +
      `--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}\n`,
  );

  let cases: TestCase[] | undefined;
  let source = '';
  if (reportPath && fs.existsSync(reportPath)) {
    try {
      cases = casesFromJson(JSON.parse(fs.readFileSync(reportPath, 'utf8')), t.config.passScore);
      source = 'report';
    } catch {
      cases = undefined;
    }
  }
  if (!cases && junitPath) {
    cases = readJunit(junitPath);
    source = 'junit';
  }
  if (!cases) {
    cases = casesFromStdout(r.stdout, t.config.passScore);
    source = 'stdout';
  }
  if (!cases) {
    const why = r.timedOut ? 'timed out' : r.error ? r.error : `exit code ${r.code}`;
    cases = [{ id: 'test command', pass: r.code === 0 && !r.timedOut, detail: r.code === 0 ? undefined : why }];
    source = 'exit-code';
  } else if (r.timedOut) {
    cases.push({ id: 'test command', pass: false, detail: 'timed out before finishing' });
  }

  return {
    exitCode: r.code,
    timedOut: r.timedOut,
    durationMs,
    cases,
    passed: cases.filter((c) => c.pass).length,
    total: cases.length,
    source,
    logFile: t.logFile,
  };
}
