import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  Arena, agentFor, applyToWorkspace, autoRoster, fileAt, forgetCodexProjects, isShared, removeSandboxes, resolveConfig, resultBranch, shareable,
  type Agent, type AgentConfig, type ArenaEvent, type Provider, type TurnRequest, type TurnResult,
} from '../engine';
import { createSandbox, discardChanges, folderOf, hasChanges, markBase, runIn, snapshot } from '../engine/sandbox';
import { createAgent } from '../engine/agents';
import { extractJson } from '../engine/json';
import { modelRefused } from '../engine/routing';
import { casesFromJson, casesFromJunit } from '../engine/tests';

const CALC = `exports.add = (a, b) => a - b;\nexports.sub = (a, b) => a + b;\nexports.mul = (a, b) => a + b;\n`;
const CHECK = `const c = require('./calc');
const cases = { add: c.add(2, 3) === 5, sub: c.sub(5, 3) === 2, mul: c.mul(2, 3) === 6 };
console.log('some log line');
console.log(JSON.stringify({ cases }));
`;

function sh(cwd: string, ...args: string[]): string {
  return execFileSync(args[0], args.slice(1), { cwd, encoding: 'utf8' });
}

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-ws-'));
  fs.writeFileSync(path.join(dir, 'calc.js'), CALC);
  fs.writeFileSync(path.join(dir, 'check.js'), CHECK);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.txt\n');
  sh(dir, 'git', 'init', '-q');
  sh(dir, 'git', 'add', '-A');
  sh(dir, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'untracked but not ignored\n');
  fs.writeFileSync(path.join(dir, 'ignored.txt'), 'ignored\n');
  return dir;
}

type Phase = 'steer' | 'answer' | 'rework' | 'route' | 'intake' | 'triage' | 'propose' | 'review' | 'discuss' | 'moderate' | 'summary' | 'plan' | 'merge' | 'vote' | 'judge' | 'note' | 'writeup';

function phaseOf(prompt: string): Phase {
  if (prompt.includes('the user has written to you while the run is going')) return 'steer';
  if (prompt.includes('while the run is going. Answer it now.')) return 'answer';
  if (prompt.includes('# After you finished')) return 'rework';
  if (prompt.startsWith('The user sent this while you were working')) return 'note';
  if (prompt.startsWith('A change to this project is finished')) return 'writeup';
  if (prompt.includes('The user has sent a follow-up')) return 'route';
  if (prompt.includes('Decide whether a common')) return 'plan';
  if (prompt.includes('decide whether the user must be asked anything')) return 'intake';
  if (prompt.includes('You decide what the user is actually asked')) return 'triage';
  if (prompt.includes('you are moderating a conversation')) return 'moderate';
  if (prompt.includes('Sum it up for the user')) return 'summary';
  if (prompt.startsWith('You are the judge')) return 'judge';
  if (prompt.includes('You are writing the common')) return 'merge';
  if (prompt.includes('Decide whether you accept it')) return 'vote';
  if (prompt.includes('are now talking to each other')) return 'discuss';
  if (prompt.includes('Now review the others')) return 'review';
  return 'propose';
}

function fix(cwd: string, ...names: string[]): void {
  const file = path.join(cwd, 'calc.js');
  let src = fs.readFileSync(file, 'utf8');
  for (const n of names) {
    const op = { add: '+', sub: '-', mul: '*' }[n]!;
    src = src.replace(new RegExp(`exports\\.${n} = .*`), `exports.${n} = (a, b) => a ${op} b;`);
  }
  fs.writeFileSync(file, src);
}

type Script = (phase: Phase, req: TurnRequest, call: number) => TurnResult | Promise<TurnResult>;

function factory(scripts: Record<string, Script>, seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = []) {
  const calls = new Map<string, number>();
  return (config: AgentConfig): Agent => ({
    config,
    async run(req: TurnRequest): Promise<TurnResult> {
      const phase = phaseOf(req.prompt);
      const n = (calls.get(config.id + phase) ?? 0) + 1;
      calls.set(config.id + phase, n);
      seen.push({ id: config.id, phase, readOnly: req.readOnly, resume: req.resume });
      req.onEvent({ t: Date.now(), kind: 'text', text: `${config.id} ${phase}` });
      const r = await scripts[config.id](phase, req, n);
      return { sessionId: `${config.id}-session`, ...r };
    },
  });
}

const ok = (text: string): TurnResult => ({ ok: true, text });
const json = (o: unknown): string => 'Thoughts.\n\n```json\n' + JSON.stringify(o) + '\n```';

function runsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-run-'));
}

const base = {
  agents: [{ id: 'a', type: 'custom', command: 'x' }, { id: 'b', type: 'custom', command: 'x' }],
  judge: { id: 'judge', type: 'custom', command: 'x' },
  test: { command: 'node check.js' },
  limits: { retries: 0 },
  lead: 'best',
  writeup: false,
  discussion: 0,
  // These agents run inside this process and write to `req.cwd` directly, so each needs a real folder of its own.
  sandbox: { mode: 'copy' },
};

test('two partial solutions become one that passes everything', async () => {
  const ws = makeRepo();
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig(base),
    agentFactory: factory({
      a: (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add', 'sub');
          assert.ok(fs.existsSync(path.join(req.cwd, 'notes.txt')), 'untracked files are copied');
          assert.ok(!fs.existsSync(path.join(req.cwd, 'ignored.txt')), 'ignored files are not copied');
          return ok('## Approach\nfixed add and sub');
        }
        if (phase === 'review') return ok(json({ best: 'a', adopt: ['mul fix from b'], reject: [] }));
        if (phase === 'merge') {
          assert.match(req.prompt, /exports\.mul = \(a, b\) => a \* b/, 'the lead sees the other diff');
          assert.match(req.prompt, /\| mul \| FAIL \| pass \|/, 'the lead sees the scoreboard');
          fix(req.cwd, 'mul');
          return ok('## Taken from each candidate\nmul from b');
        }
        throw new Error('a should not ' + phase);
      },
      b: (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'mul');
          return ok('## Approach\nfixed mul');
        }
        if (phase === 'review') {
          fs.writeFileSync(path.join(req.cwd, 'stray.txt'), 'must be discarded');
          return ok(json({ best: 'a' }));
        }
        if (phase === 'vote') {
          assert.ok(!fs.existsSync(path.join(req.cwd, 'stray.txt')), 'review edits are discarded');
          return ok(json({ approve: true, blocking: [], comments: 'fine' }));
        }
        throw new Error('b should not ' + phase);
      },
      judge: (phase, req) => {
        assert.equal(phase, 'judge');
        assert.equal(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8'), CALC, 'the judge has a clean copy');
        return ok(json({ winner: 'merged-r1', confidence: 0.9, reasons: 'passes all', risks: ['r'], followups: ['f'] }));
      },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  const by = Object.fromEntries(state.candidates.map((c) => [c.id, c]));
  assert.deepEqual([by.a.test?.passed, by.b.test?.passed, by['merged-r1'].test?.passed], [2, 1, 3]);
  assert.equal(by.a.test?.source, 'stdout');
  assert.deepEqual(by['merged-r1'].changedFiles, ['calc.js']);
  assert.deepEqual(state.verdict && [state.verdict.winner, state.verdict.decidedBy, state.verdict.consensus], ['merged-r1', 'judge', true]);
  assert.equal(seen.find((s) => s.id === 'a' && s.phase === 'merge')?.resume, 'a-session', 'the lead resumes its session');
  assert.equal(seen.find((s) => s.phase === 'review')?.readOnly, true);
  assert.equal(seen.find((s) => s.phase === 'propose')?.readOnly, false);

  // The workspace is untouched until the user applies a patch.
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), CALC);
  assert.equal(sh(ws, 'git', 'worktree', 'list').trim().split('\n').length, 1);
  const applied = await applyToWorkspace(ws, by['merged-r1'].patchFile!);
  assert.ok(applied.ok, applied.error);
  assert.match(sh(ws, 'node', 'check.js'), /"add":true,"sub":true,"mul":true/);
  // The proposal's own patch still reflects the proposal, though its copy moved on to the merge.
  assert.doesNotMatch(fs.readFileSync(by.a.patchFile!, 'utf8'), /a \* b/);
  await removeSandboxes(state.sandboxRoot);
  assert.ok(!fs.existsSync(state.sandboxRoot));
});

test('a failing agent does not stop the run', async () => {
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({
      a: () => ({ ok: false, text: '', error: 'model not available' }),
      b: (phase, req) => {
        assert.equal(phase, 'propose');
        fix(req.cwd, 'add', 'sub', 'mul');
        return ok('done');
      },
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done');
  assert.equal(state.candidates.find((c) => c.id === 'a')?.status, 'failed');
  assert.deepEqual(state.verdict && [state.verdict.winner, state.verdict.decidedBy], ['b', 'only-candidate']);
  assert.equal(state.agents.find((x) => x.id === 'a')?.status, 'failed');
  await removeSandboxes(state.sandboxRoot);
});

test('a rejected merge is revised, and agreement then decides without a judge', async () => {
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', config: resolveConfig({ ...base, judge: null, maxRounds: 3 }),
    agentFactory: factory({
      a: (phase, req, n) => {
        if (phase === 'propose') fix(req.cwd, 'add', 'sub');
        if (phase === 'merge' && n === 2) {
          assert.match(req.prompt, /Required: also fix mul/);
          assert.match(req.prompt, /previous attempt fails: mul/);
          fix(req.cwd, 'mul');
        }
        return ok(phase === 'review' ? json({ best: 'a' }) : 'report');
      },
      b: (phase, req, n) => {
        if (phase === 'propose') fix(req.cwd, 'mul');
        if (phase === 'vote') return ok(json(n === 1 ? { approve: false, blocking: ['also fix mul'] } : { approve: 'yes' }));
        return ok(json({ best: 'a' }));
      },
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(state.votes.map((v) => v.approve), [false, true]);
  assert.deepEqual(state.verdict && [state.verdict.winner, state.verdict.decidedBy], ['merged-r2', 'consensus']);
  assert.equal(state.candidates.find((c) => c.id === 'merged-r2')?.test?.passed, 3);
  await removeSandboxes(state.sandboxRoot);
});

test('an approved merge that regresses is not adopted', async () => {
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', config: resolveConfig({ ...base, judge: null, maxRounds: 1 }),
    agentFactory: factory({
      a: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'add', 'sub');
        if (phase === 'merge') fs.writeFileSync(path.join(req.cwd, 'calc.js'), CALC);
        return ok(json({ best: 'a' }));
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'mul');
        return ok(json({ approve: true, best: 'a' }));
      },
    }),
  });
  const state = await arena.run();
  assert.deepEqual(state.verdict && [state.verdict.winner, state.verdict.decidedBy, state.verdict.consensus], ['a', 'scoreboard', false]);
  await removeSandboxes(state.sandboxRoot);
});

test('discuss mode: answers, no patches, edits discarded, peers pick the lead', async () => {
  const ws = makeRepo();
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Why is mul wrong?', config: resolveConfig({ ...base, judge: null, mode: 'discuss' }),
    agentFactory: factory({
      a: (phase, req) => {
        assert.equal(req.readOnly, true);
        if (phase === 'propose') fs.writeFileSync(path.join(req.cwd, 'calc.js'), 'changed');
        if (phase === 'vote') {
          assert.equal(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8'), CALC);
          return ok(json({ approve: true }));
        }
        return ok(phase === 'review' ? json({ best: 'b' }) : 'answer from a');
      },
      b: (phase) => ok(phase === 'review' ? json({ best: 'b' }) : phase === 'merge' ? 'the common answer' : 'answer from b'),
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  const merged = state.candidates.find((c) => c.id === 'merged-r1');
  assert.deepEqual([merged?.author, merged?.summary, merged?.patchFile], ['b', 'the common answer', undefined]);
  assert.equal(state.phases.find((p) => p.name === 'test')?.status, 'skipped');
  assert.deepEqual(state.verdict && [state.verdict.winner, state.verdict.decidedBy], ['merged-r1', 'consensus']);
  await removeSandboxes(state.sandboxRoot);
});

test('stop ends the run as stopped', async () => {
  let arena!: Arena;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', config: resolveConfig(base),
    agentFactory: factory({
      a: () => new Promise((res) => setTimeout(() => res(ok('late')), 300)),
      b: () => {
        arena.stop();
        return ok('x');
      },
      judge: () => ok('x'),
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'stopped');
  assert.equal(state.verdict, undefined);
  await removeSandboxes(state.sandboxRoot);
});

test('a judge that names no candidate falls back to the scoreboard', async () => {
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', config: resolveConfig({ ...base, maxRounds: 0 }),
    agentFactory: factory({
      a: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(json({ best: 'a' }));
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'add', 'mul');
        return ok(json({ best: 'b' }));
      },
      judge: () => ok(json({ winner: 'nobody' })),
    }),
  });
  const state = await arena.run();
  assert.deepEqual(state.verdict && [state.verdict.winner, state.verdict.decidedBy], ['b', 'scoreboard']);
  await removeSandboxes(state.sandboxRoot);
});

test('extractJson finds the verdict in prose and fences', () => {
  assert.deepEqual(extractJson('x {"a": 1} y ```json\n{"approve": true, "n": {"k": "}"}}\n``` tail'), { approve: true, n: { k: '}' } });
  assert.deepEqual(extractJson('first {"a":1} then {"winner":"b","x":{"y":2}} end'), { winner: 'b', x: { y: 2 } });
  assert.equal(extractJson('no json here { broken'), undefined);
});

test('test reports are read in every accepted shape', () => {
  assert.deepEqual(casesFromJson({ cases: [{ id: 'x', pass: true }, { name: 'y', status: 'failed', message: 'm' }] }, 0.5), [
    { id: 'x', pass: true, score: undefined, detail: undefined },
    { id: 'y', pass: false, score: undefined, detail: 'm' },
  ]);
  assert.deepEqual(casesFromJson({ a: true, b: 0.4, c: { score: 0.9 } }, 0.5)?.map((c) => [c.id, c.pass]), [['a', true], ['b', false], ['c', true]]);
  const xml = `<testsuite><testcase classname="m.T" name="ok" time="0.1"/><testcase classname="m.T" name="bad"><failure message="1 &lt; 2">trace</failure></testcase><testcase name="s"><skipped/></testcase></testsuite>`;
  assert.deepEqual(casesFromJunit(xml), [{ id: 'm.T::ok', pass: true, detail: undefined }, { id: 'm.T::bad', pass: false, detail: '1 < 2' }]);
});

test('config errors name the problem', () => {
  assert.throws(() => resolveConfig({ agents: [{ id: 'a', type: 'custom' }] }), /needs "command"/);
  assert.throws(() => resolveConfig({ agents: [{ id: 'a', type: 'claude' }, { id: 'a', type: 'codex' }] }), /used twice/);
  assert.throws(() => resolveConfig({ agents: [{ id: 'a', type: 'claude' }], lead: 'nobody' }), /not one of the agents/);
  assert.throws(() => resolveConfig({ ask: 'sometimes' }), /"ask" must be/);
  assert.throws(() => resolveConfig({ agents: [{ id: 'a', type: 'claude', access: 'all' }] }), /"access" must be/);
  assert.equal(resolveConfig({ test: { command: ' npm test ', report: '' } }).test.command, 'npm test');
  // No agents written out: whoever starts the run fills them in from what is installed.
  const auto = resolveConfig(undefined);
  assert.deepEqual([auto.agents.length, auto.judge, auto.ask], [0, undefined, 'always']);
});

test('only the arena\'s own Codex trust entries are removed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-codex-'));
  const keep = `model = "m"\n\n[projects."/home/me/work"]\ntrust_level = "trusted"\n\n`;
  fs.writeFileSync(path.join(home, 'config.toml'), `${keep}[projects."/tmp/agent-arena/r1/a"]\ntrust_level = "trusted"\n\n[projects."/tmp/agent-arena/r1/b"]\ntrust_level = "trusted"\n\n[features]\nx = true\n`);
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    assert.equal(await forgetCodexProjects('/tmp/agent-arena/r1'), 2);
    assert.equal(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'), `${keep}[features]\nx = true\n`);
  } finally {
    if (before === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before;
  }
});

test('the judge asks the user before the start and before the merge, and the answers reach every agent', async () => {
  const asked: string[][] = [];
  const prompts: Record<string, string> = {};
  let arena!: Arena;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', interactive: true, context: '# Earlier in this conversation\nfirst run',
    config: resolveConfig({ ...base, maxRounds: 1 }),
    agentFactory: factory({
      a: (phase, req) => {
        prompts['a:' + phase] = req.prompt;
        if (phase === 'propose') fix(req.cwd, 'add', 'sub');
        if (phase === 'merge') fix(req.cwd, 'mul');
        return ok(phase === 'review' ? json({ best: 'a', ask_user: ['Should mul([]) throw?'] }) : 'report');
      },
      b: (phase, req) => {
        prompts['b:' + phase] = req.prompt;
        if (phase === 'propose') fix(req.cwd, 'mul');
        return ok(json({ approve: true, best: 'a', ask_user: ['Is sub allowed to return negatives?'] }));
      },
      judge: (phase, req) => {
        prompts['judge:' + phase] = req.prompt;
        if (phase === 'intake') return ok(json({ questions: [{ question: 'Integers only?', why: 'scope', options: ['Yes', 'No'], recommended: 'Yes' }, { question: 'Keep the API?' }, 'not a question object is still a question'] }));
        if (phase === 'triage') return ok(json({ answered: [{ question: 'Is sub allowed to return negatives?', answer: 'Yes, check.js expects it.' }], questions: [{ question: 'Should mul([]) throw?', options: ['Throw', 'Return 0'] }] }));
        return ok(json({ winner: 'merged-r1', reasons: 'ok' }));
      },
    }),
  });
  arena.on('event', (e: ArenaEvent) => {
    if (e.type !== 'state' || !e.state.pending || asked.length === (e.state.pending.stage === 'start' ? 1 : 2)) return;
    const { stage, questions } = e.state.pending;
    asked.push(questions.map((q) => q.question));
    // First round: answer one, leave the rest to the agents. Second round: pick an option.
    setImmediate(() => arena.answer(stage === 'start' ? { q1: 'Yes', q2: '  ' } : { q1: 'Return 0' }));
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(asked, [['Integers only?', 'Keep the API?', 'not a question object is still a question'], ['Should mul([]) throw?']]);
  assert.deepEqual(state.clarifications, [
    { question: 'Integers only?', answer: 'Yes', by: 'user' },
    { question: 'Is sub allowed to return negatives?', answer: 'Yes, check.js expects it.', by: 'judge' },
    { question: 'Should mul([]) throw?', answer: 'Return 0', by: 'user' },
  ]);
  assert.equal(state.pending, undefined);
  assert.deepEqual(state.phases.filter((p) => p.name === 'ask').map((p) => p.status), ['done', 'done']);
  assert.match(prompts['a:propose'], /Integers only\?\n  The user: Yes/);
  assert.match(prompts['a:propose'], /Earlier in this conversation\nfirst run/);
  assert.doesNotMatch(prompts['a:propose'], /mul\(\[\]\)/);
  assert.match(prompts['judge:triage'], /- a: Should mul\(\[\]\) throw\?/);
  assert.match(prompts['a:merge'], /The user: Return 0/);
  assert.match(prompts['a:merge'], /The judge: Yes, check\.js expects it\./);
  assert.equal(state.prompt, 'Fix it.', 'the stored prompt is what the user typed, without the carried context');
  await removeSandboxes(state.sandboxRoot);
});

test('nobody is asked when nobody can answer, and a stop ends a wait', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean }[] = [];
  const scripts = {
    a: (phase: Phase, req: TurnRequest) => {
      if (phase === 'propose') fix(req.cwd, 'add');
      return ok(json({ best: 'a', approve: true, ask_user: ['Anything?'] }));
    },
    b: (phase: Phase, req: TurnRequest) => {
      if (phase === 'propose') fix(req.cwd, 'mul');
      return ok(json({ best: 'a', approve: true }));
    },
    judge: (phase: Phase) => ok(json(phase === 'intake' ? { questions: [{ question: 'Really?' }] } : { winner: 'a' })),
  };
  const quiet = await new Arena({ workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', config: resolveConfig(base), agentFactory: factory(scripts, seen) }).run();
  assert.equal(quiet.status, 'done');
  assert.ok(!seen.some((s) => s.phase === 'intake' || s.phase === 'triage'), 'a run with nobody to answer never asks the judge for questions');

  let arena!: Arena;
  arena = new Arena({ workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', interactive: true, config: resolveConfig({ ...base, ask: 'start' }), agentFactory: factory(scripts) });
  arena.on('event', (e: ArenaEvent) => {
    if (e.type === 'state' && e.state.pending) setImmediate(() => arena.stop());
  });
  const stopped = await arena.run();
  assert.deepEqual([stopped.status, stopped.pending, stopped.candidates.length], ['stopped', undefined, 0]);
  await removeSandboxes(quiet.sandboxRoot);
  await removeSandboxes(stopped.sandboxRoot);
});

test('one tool can sit in a run several times with different models', () => {
  const claude: Provider = {
    id: 'claude', label: 'Claude Code', type: 'claude', command: '/bin/claude', version: '1.0', source: 'PATH', verified: true, defaultModel: '',
    models: [{ id: '', label: 'Default' }, { id: 'opus', label: 'Opus' }], efforts: ['low', 'high'],
  };
  const gemini: Provider = {
    id: 'gemini', label: 'Gemini CLI', type: 'custom', command: '/bin/gemini', version: '1.0', source: 'PATH', verified: false, defaultModel: '',
    models: [{ id: '', label: 'Default' }], efforts: [], modelFlag: '-m', template: { args: ['--yolo', '-p', 'Read {promptFile}'], promptVia: 'file' },
  };
  const taken = new Set<string>();
  const team = [
    agentFor(claude, { provider: 'claude', model: 'opus', effort: 'high' }, taken),
    agentFor(claude, { provider: 'claude', model: 'opus', effort: 'high' }, taken),
    agentFor(claude, { provider: 'claude', model: '', effort: '' }, taken),
    agentFor(gemini, { provider: 'gemini', model: 'gemini-pro', effort: '' }, taken),
    agentFor(claude, { provider: 'claude', model: 'opus', effort: '' }, taken, 'judge'),
  ];
  assert.deepEqual(team.map((a) => a.id), ['claude-opus-high', 'claude-opus-high-2', 'claude', 'gemini-gemini-pro', 'judge']);
  assert.deepEqual(team.map((a) => a.label), ['Claude · Opus · high', 'Claude · Opus · high', 'Claude', 'Gemini · gemini-pro', 'Judge (Claude · Opus)']);
  assert.deepEqual([team[0].model, team[0].effort, team[2].model], ['opus', 'high', undefined]);
  assert.deepEqual(team[3].args, ['-m', 'gemini-pro', '--yolo', '-p', 'Read {promptFile}']);
  assert.throws(() => new Arena({ workspace: '.', runDir: runsDir(), prompt: 'x', config: { ...resolveConfig(undefined), agents: [team[0], { ...team[0] }], judge: null } }), /used twice/);
  // Only tools whose adapter was run against the real thing are put in a run unasked.
  assert.deepEqual(autoRoster({ providers: [gemini, claude], unsupported: [] }), { agents: [{ provider: 'claude', model: '', effort: '' }], judge: { provider: 'claude', model: '', effort: '' } });
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test('what the user says mid-run reaches a working agent in its session, and every later turn', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const prompts: { id: string; phase: Phase; prompt: string }[] = [];
  const said: { agentId: string; text: string }[] = [];
  let arena!: Arena;
  const keep = (id: string, phase: Phase, req: TurnRequest): void => void prompts.push({ id, phase, prompt: req.prompt });
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig(base),
    agentFactory: factory({
      a: async (phase, req) => {
        keep('a', phase, req);
        if (phase === 'propose') {
          await sleep(20);
          assert.equal(arena.say('Also fix mul.')?.to, 'all');
          assert.equal(arena.say('Leave sub alone.', 'b')?.to, 'b');
          assert.equal(arena.say('   '), undefined, 'an empty message is not a message');
          fix(req.cwd, 'add');
          return ok('a first');
        }
        if (phase === 'note') {
          assert.equal(req.resume, 'a-session', 'the message goes into the session that did the work');
          assert.match(req.prompt, /Also fix mul\./);
          assert.doesNotMatch(req.prompt, /Leave sub alone/, 'a message for one agent stays with that agent');
          fix(req.cwd, 'mul');
          return ok('a redone');
        }
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req) => {
        keep('b', phase, req);
        if (phase === 'propose') {
          await sleep(80);
          fix(req.cwd, 'add');
          return ok('b first');
        }
        if (phase === 'note') {
          assert.match(req.prompt, /Also fix mul\.[\s\S]*Leave sub alone\./);
          fix(req.cwd, 'mul');
          return ok('b redone');
        }
        return ok(json({ best: 'a', approve: true }));
      },
      judge: (phase, req) => {
        keep('judge', phase, req);
        return ok(json({ winner: 'merged-r1', reasons: 'ok' }));
      },
    }, seen),
  });
  arena.on('event', (e: ArenaEvent) => {
    if (e.type === 'stream' && e.item.kind === 'user') said.push({ agentId: e.agentId, text: e.item.text });
  });
  const state = await arena.run();
  assert.equal(state.status, 'done');
  assert.deepEqual(seen.filter((x) => x.phase === 'note').map((x) => x.id).sort(), ['a', 'b'], 'each working agent takes the message in once');
  assert.deepEqual(state.candidates.filter((c) => c.kind === 'proposal').map((c) => [c.summary, c.test?.passed]), [['a redone', 2], ['b redone', 2]], 'the redone reply and work are what is recorded');
  const review = prompts.find((x) => x.id === 'a' && x.phase === 'review')!.prompt;
  assert.match(review, /# Messages from the user during this run[\s\S]*Also fix mul\./, 'later turns carry it');
  assert.doesNotMatch(review, /Leave sub alone/);
  const judged = prompts.find((x) => x.id === 'judge' && x.phase === 'judge')!.prompt;
  assert.match(judged, /Also fix mul\./, 'the judge knows what was asked for');
  assert.deepEqual(state.notes.map((n) => [n.to, [...n.seenBy].sort()]), [['all', ['a', 'b', 'judge']], ['b', ['b']]]);
  assert.deepEqual(said.map((x) => `${x.agentId}:${x.text}`).sort(), ['a:Also fix mul.', 'b:Also fix mul.', 'b:Leave sub alone.', 'judge:Also fix mul.']);
  assert.equal(arena.say('too late'), undefined, 'a finished run takes no messages');
  await removeSandboxes(state.sandboxRoot);
});

test('an agent with no session to resume gets the whole task again along with the message', async () => {
  const prompts: string[] = [];
  let arena!: Arena;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig({ ...base, agents: [base.agents[0]], judge: null }),
    agentFactory: factory({
      a: async (phase, req, call) => {
        if (phase === 'answer') return ok('Both are fixed now.');
        prompts.push(req.prompt);
        if (call === 1) {
          await sleep(10);
          arena.say('And mul.');
          fix(req.cwd, 'add');
          return { ok: true, text: 'first', sessionId: undefined };
        }
        assert.ok(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8').includes('a + b'), 'the earlier work is still in the copy');
        fix(req.cwd, 'mul');
        return { ok: true, text: 'second', sessionId: undefined };
      },
    }),
  });
  const state = await arena.run();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /# The task[\s\S]*Fix add\.[\s\S]*# While you were working[\s\S]*And mul\./);
  assert.deepEqual([state.status, state.candidates[0].summary, state.candidates[0].test?.passed], ['done', 'second', 2]);
  assert.deepEqual(state.notes[0].replies?.map((r) => [r.by, r.text]), [['a', 'Both are fixed now.']], 'with no judge the agent answers what was said to everyone');
  await removeSandboxes(state.sandboxRoot);
});

function fakeCli(lines: unknown[]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-cli-')), 'tool');
  const out = lines.map((l) => JSON.stringify(l)).join('\n');
  fs.writeFileSync(file, `#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on('end', () => { process.stdout.write(${JSON.stringify(out + '\n')}); });\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

test('the thinking of Claude and of Codex reaches the stream', async () => {
  const scratch = runsDir();
  const turn = async (config: AgentConfig): Promise<{ result: TurnResult; items: string[] }> => {
    const items: string[] = [];
    const result = await createAgent(config).run({
      prompt: 'hello', cwd: scratch, readOnly: true, timeoutMs: 20000, signal: new AbortController().signal, workspace: scratch, scratchDir: scratch,
      onEvent: (i) => void items.push(`${i.kind}:${i.text}`),
    });
    return { result, items };
  };
  const claude = await turn({
    id: 'c', type: 'claude', env: { ANTHROPIC_API_KEY: null },
    command: fakeCli([
      { type: 'system', subtype: 'init', session_id: 's1' },
      { type: 'assistant', session_id: 's1', message: { content: [{ type: 'thinking', thinking: 'Nine are left, so 27.', signature: 'x' }, { type: 'thinking', thinking: '' }] } },
      { type: 'assistant', session_id: 's1', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'assistant', session_id: 's1', message: { content: [{ type: 'text', text: '27' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '27', session_id: 's1', total_cost_usd: 0.01, usage: { input_tokens: 3, output_tokens: 2 } },
    ]),
  });
  assert.deepEqual([claude.result.ok, claude.result.text, claude.result.sessionId], [true, '27', 's1']);
  assert.deepEqual(claude.items, ['thinking:Nine are left, so 27.', 'tool:Bash ls', 'text:27'], 'thinking without text is not shown as an empty block');

  const codex = await turn({
    id: 'x', type: 'codex',
    command: fakeCli([
      { type: 'thread.started', thread_id: 't1' },
      { type: 'item.completed', item: { id: 'i0', type: 'reasoning', text: '**Counting the sheep**' } },
      { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'ls' } },
      { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '27' } },
      { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 1 } },
    ]),
  });
  assert.deepEqual([codex.result.ok, codex.result.text, codex.result.sessionId], [true, '27', 't1']);
  assert.deepEqual(codex.items, ['thinking:**Counting the sheep**', 'tool:ls', 'text:27']);
});

const TIERED = { strong: { model: 'big', effort: 'high' }, balanced: { model: 'mid' }, cheap: { model: 'small', effort: 'low' } };
const autoBase = {
  ...base,
  lead: 'auto',
  writeup: true,
  agents: base.agents.map((a) => ({ ...a, model: 'auto', tiers: TIERED })),
  judge: { ...base.judge, model: 'auto', tiers: TIERED },
};

test('a seat on auto uses a strong model to solve, a middle one to review, the cheapest for the write-up', async () => {
  const used: string[] = [];
  const resumed: string[] = [];
  const note = (id: string, phase: Phase, req: TurnRequest): void => {
    used.push(`${id} ${phase} ${req.model}${req.effort ? '/' + req.effort : ''}`);
    if (req.resume) resumed.push(`${id} ${phase}`);
  };
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig(autoBase),
    agentFactory: factory({
      a: (phase, req) => {
        note('a', phase, req);
        if (phase === 'propose') fix(req.cwd, 'add', 'sub');
        if (phase === 'merge') fix(req.cwd, 'mul');
        return ok(phase === 'propose' || phase === 'merge' ? 'report' : json({ best: 'a', approve: true }));
      },
      b: (phase, req) => {
        note('b', phase, req);
        if (phase === 'propose') fix(req.cwd, 'mul');
        return ok(phase === 'propose' ? 'report' : json({ best: 'a', approve: true }));
      },
      judge: (phase, req) => {
        note('judge', phase, req);
        if (phase === 'plan') return ok(json({ merge: true, lead: 'a', why: 'a is the best base and b has the mul fix' }));
        if (phase === 'writeup') {
          assert.match(req.prompt, /exports\.mul = \(a, b\) => a \* b/, 'the writer sees the winning patch');
          return ok(json({ commit_message: 'Fix add, sub and mul\n\nThey used the wrong operators.', pr_title: 'Fix the calculator', pr_body: 'Fixes three operators.' }));
        }
        return ok(json({ winner: 'merged-r1', reasons: 'passes everything' }));
      },
    }),
  }).run();
  assert.equal(state.status, 'done');
  assert.deepEqual(used.sort(), [
    'a merge big/high', 'a propose big/high', 'a review mid',
    'b propose big/high', 'b review mid', 'b vote mid',
    'judge judge big/high', 'judge plan mid', 'judge writeup small/low',
  ]);
  assert.deepEqual(resumed, ['a merge', 'b vote'], 'a session is resumed only by the model that made it: merge follows propose, vote follows review');
  assert.deepEqual(state.plan, { merge: true, lead: 'a', why: 'a is the best base and b has the mul fix' });
  assert.deepEqual([state.writeup?.by, state.writeup?.model, state.writeup?.candidateId, state.writeup?.title], ['judge', 'small · low', 'merged-r1', 'Fix the calculator']);
  assert.match(fs.readFileSync(path.join(state.runDir, 'writeup.md'), 'utf8'), /Fix add, sub and mul/);
  const a = state.agents.find((x) => x.id === 'a')!;
  assert.equal(a.auto, true);
  assert.deepEqual(a.models?.map((m) => [m.model, m.jobs, m.usage.turns]), [['big · high', ['propose', 'merge'], 2], ['mid', ['review'], 1]]);
  assert.deepEqual(state.phases.map((p) => p.name).filter((n) => n === 'plan' || n === 'writeup'), ['plan', 'writeup']);
  await removeSandboxes(state.sandboxRoot);
});

test('a model the account cannot use is replaced by the seat\'s next one, without failing the step', async () => {
  const used: string[] = [];
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.',
    config: resolveConfig({ ...autoBase, agents: [autoBase.agents[0]], judge: null, writeup: false }),
    agentFactory: factory({
      a: (phase, req) => {
        used.push(`${phase} ${req.model}`);
        if (req.model === 'big') return { ok: false, text: '', error: 'The model `big` does not exist or you do not have access to it.' };
        fix(req.cwd, 'add');
        return ok('done');
      },
    }),
  }).run();
  assert.deepEqual(used, ['propose big', 'propose mid']);
  assert.deepEqual([state.status, state.candidates[0].status, state.candidates[0].test?.passed], ['done', 'ready', 1]);
  assert.deepEqual(state.agents[0].models?.map((m) => m.model), ['big · high', 'mid']);
  await removeSandboxes(state.sandboxRoot);
});

test('a seat with a fixed model the account refuses runs on a stand-in from its tool, for the whole run', async () => {
  const used: string[] = [];
  const seat = { ...base.agents[0], model: 'gone', effort: 'max', tiers: TIERED };
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.',
    config: resolveConfig({ ...base, agents: [seat, base.agents[1]], judge: null }),
    agentFactory: factory({
      a: (phase, req) => {
        used.push(`${phase} ${req.model ?? 'own'}${req.effort ? '/' + req.effort : ''}`);
        if (!req.model) return { ok: false, text: '', error: "The 'gone' model is not supported when using Codex with a ChatGPT account." };
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(phase === 'propose' ? 'done' : '{"reviews": [], "approve": true, "lead": "a"}');
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(phase === 'propose' ? 'done' : '{"reviews": [], "approve": true, "lead": "a"}');
      },
    }),
  }).run();
  // The refused model is tried once; after that every step of the seat goes to the stand-in, with the seat's effort.
  assert.equal(used[0], 'propose own');
  assert.ok(used.length > 2 && used.slice(1).every((u) => / (big|mid|small)\/max$/.test(u)), used.join(', '));
  assert.equal(state.agents[0].status === 'failed', false);
  assert.equal(state.candidates.find((c) => c.author === 'a')?.status, 'ready');
  await removeSandboxes(state.sandboxRoot);
});

test('a default model known not to work is never the model of a seat', () => {
  const tool: Provider = {
    id: 'codex', label: 'Codex', type: 'codex', command: 'codex', version: '1', source: 'PATH', verified: true, efforts: [],
    models: [{ id: '', label: 'Default', unusable: true }, { id: 'works', label: 'Works' }], defaultModel: 'works',
    tiers: { strong: { model: 'works', effort: 'high' }, balanced: { model: 'works', effort: 'medium' }, cheap: { model: 'works', effort: 'low' } },
  };
  const seat = agentFor(tool, { provider: 'codex', model: '', effort: '' }, new Set());
  assert.equal(seat.model, 'works');
  assert.equal(seat.label, 'Codex · Works');
  // A fixed choice still carries the tool's models, as stand-ins.
  assert.equal(agentFor(tool, { provider: 'codex', model: 'works', effort: 'high' }, new Set()).tiers?.cheap?.model, 'works');
});

test('what the user attaches is in every copy, named in the task, and never part of a change', async () => {
  const ws = makeRepo();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-att-'));
  fs.writeFileSync(path.join(outside, 'spec.md'), 'add must add\n');
  fs.mkdirSync(path.join(outside, 'shots'));
  fs.writeFileSync(path.join(outside, 'shots', 'one.png'), 'png');
  const places = ['.arena/attachments/spec.md', '.arena/attachments/shots/one.png', 'calc.js', '.arena/attachments/ignored.txt'];
  const saw: Record<string, string[]> = {};
  const prompts: string[] = [];
  const look = (id: string) => (phase: Phase, req: TurnRequest): TurnResult => {
    if (phase === 'propose') {
      prompts.push(req.prompt);
      saw[id] = places.filter((p) => fs.existsSync(path.join(req.cwd, p)));
      fix(req.cwd, 'add');
    }
    return ok(phase === 'propose' ? 'done' : '{"reviews": [], "approve": true, "lead": "a"}');
  };
  const state = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix add.',
    config: resolveConfig({ ...base, judge: null }),
    attachments: [
      { name: 'spec.md', path: path.join(outside, 'spec.md') },
      { name: 'shots', path: path.join(outside, 'shots') },
      { name: 'calc.js', path: path.join(ws, 'calc.js') },
      // In the project but ignored, so no copy has it: it is brought in like an outside file.
      { name: 'ignored.txt', path: path.join(ws, 'ignored.txt') },
      { name: 'calc.js:1', text: 'exports.add = (a, b) => a - b;', from: 'calc.js, line 1' },
      { name: 'gone.txt', path: path.join(outside, 'gone.txt') },
    ],
    agentFactory: factory({ a: look('a'), b: look('b') }),
  }).run();
  assert.deepEqual(saw, { a: places, b: places });
  assert.match(prompts[0], /# Attached by the user/);
  assert.match(prompts[0], /`\.arena\/attachments\/spec\.md` \(a file\)/);
  assert.match(prompts[0], /`\.arena\/attachments\/shots\/` \(a folder\)/);
  assert.match(prompts[0], /`calc\.js` \(a file\)/);
  assert.match(prompts[0], /Text the user selected in calc\.js, line 1:\n\n```\nexports\.add = \(a, b\) => a - b;\n```/);
  assert.doesNotMatch(prompts[0], /gone\.txt/);
  assert.deepEqual(state.attachments?.map((x) => `${x.name} ${x.kind}`), ['spec.md file', 'shots folder', 'calc.js file', 'ignored.txt file', 'calc.js:1 text']);
  // Attachments are not the agent's work: only its own edit is in the change.
  for (const c of state.candidates) assert.deepEqual(c.changedFiles, ['calc.js'], c.id);
  await removeSandboxes(state.sandboxRoot);
});

test('a message sent during a run can carry attachments, placed before any agent is told of them', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-att-'));
  fs.writeFileSync(path.join(outside, 'late.md'), 'mul must multiply\n');
  const told: string[] = [];
  let arena: Arena;
  let sent = false;
  const script = (id: string) => (phase: Phase, req: TurnRequest): TurnResult => {
    if (phase === 'propose') {
      if (id === 'a' && !sent) {
        sent = true;
        arena.say('Also do mul.', 'all', [{ name: 'late.md', path: path.join(outside, 'late.md') }, { name: 'calc.js:3', text: 'exports.mul', from: 'calc.js, line 3' }]);
      }
      fix(req.cwd, 'add');
    }
    if (phase === 'note' || phase === 'review') {
      // Whoever is told of the attachment finds it in its own folder at that moment.
      if (/late\.md/.test(req.prompt)) told.push(`${id} ${phase} ${fs.existsSync(path.join(req.cwd, '.arena/attachments/late.md'))}`);
    }
    return ok(phase === 'propose' || phase === 'note' ? 'done' : '{"reviews": [], "approve": true, "lead": "a"}');
  };
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.',
    config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({ a: script('a'), b: script('b') }),
  });
  const state = await arena.run();
  assert.ok(told.length >= 2, told.join(', '));
  assert.ok(told.every((x) => x.endsWith(' true')), told.join(', '));
  const note = state.notes[0];
  assert.deepEqual(note.attached?.map((x) => `${x.name} ${x.kind} ${x.where}`), ['late.md file .arena/attachments/late.md', 'calc.js:3 text ']);
  assert.match(note.attachedText ?? '', /`\.arena\/attachments\/late\.md` \(a file\)/);
  assert.match(note.attachedText ?? '', /Text the user selected in calc\.js, line 3/);
  // Kept as given, so a follow-up can attach them again.
  assert.equal(note.attached?.[0].path, path.join(outside, 'late.md'));
  for (const c of state.candidates) assert.deepEqual(c.changedFiles, ['calc.js'], c.id);
  await removeSandboxes(state.sandboxRoot);
});

test('the judge decides whether a common solution is written, and may write it itself', async () => {
  const contestants = {
    a: (phase: Phase, req: TurnRequest) => {
      if (phase === 'propose') fix(req.cwd, 'add', 'sub');
      return ok(phase === 'propose' ? 'report a' : json({ best: 'a', approve: true }));
    },
    b: (phase: Phase, req: TurnRequest) => {
      if (phase === 'propose') fix(req.cwd, 'mul');
      return ok(phase === 'propose' ? 'report b' : json({ best: 'a', approve: true }));
    },
  };
  const config = resolveConfig({ ...base, lead: 'auto' });

  const seenNo: { id: string; phase: Phase; readOnly: boolean }[] = [];
  const none = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config,
    agentFactory: factory({
      ...contestants,
      judge: (phase) => ok(json(phase === 'plan' ? { merge: false, why: 'the user asked for no merge' } : { winner: 'a', reasons: 'more cases' })),
    }, seenNo),
  }).run();
  assert.ok(!seenNo.some((s) => s.phase === 'merge' || s.phase === 'vote'), 'nobody merges or votes when the judge sees no need');
  assert.deepEqual([none.status, none.verdict?.winner, none.plan?.merge, none.candidates.length], ['done', 'a', false, 2]);

  const seen: { id: string; phase: Phase; readOnly: boolean }[] = [];
  const own = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator. Judge, merge it yourself.', config,
    agentFactory: factory({
      ...contestants,
      judge: (phase, req) => {
        if (phase === 'plan') return ok(json({ merge: true, lead: 'judge', why: 'the user asked the judge to merge' }));
        if (phase === 'merge') {
          assert.match(req.prompt, /is the project before anyone's changes/, 'the judge is told its copy is untouched');
          assert.ok(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8').includes('exports.add = (a, b) => a - b'), 'and it is');
          fix(req.cwd, 'add', 'sub', 'mul');
          return ok('merged by the judge');
        }
        assert.match(req.prompt, /holds candidate `merged-r1`, which you wrote yourself/);
        return ok(json({ winner: 'merged-r1', reasons: 'passes everything' }));
      },
    }, seen),
  }).run();
  const merged = own.candidates.find((c) => c.id === 'merged-r1')!;
  assert.deepEqual([own.status, merged.author, merged.test?.passed, own.verdict?.winner], ['done', 'judge', 3, 'merged-r1']);
  assert.deepEqual(seen.filter((s) => s.phase === 'vote').map((s) => s.id).sort(), ['a', 'b'], 'every agent votes on what the judge wrote');
  assert.equal(seen.find((s) => s.phase === 'merge')?.readOnly, false);
  await removeSandboxes(none.sandboxRoot);
  await removeSandboxes(own.sandboxRoot);
});

test('auto needs a model for each strength, and the step table is checked', () => {
  const claude = resolveConfig({ agents: [{ id: 'c', type: 'claude', model: 'auto' }] }).agents[0];
  assert.deepEqual([claude.tiers?.strong?.model, claude.tiers?.balanced?.model, claude.tiers?.cheap?.model], ['fable', 'sonnet', 'haiku']);
  assert.throws(() => resolveConfig({ agents: [{ id: 'x', type: 'custom', command: 'x', model: 'auto' }] }), /needs "tiers"/);
  assert.throws(() => resolveConfig({ routing: { review: 'huge' } }), /strong, balanced or cheap/);
  assert.throws(() => resolveConfig({ routing: { lunch: 'cheap' } }), /no step "lunch"/);
  const routed = resolveConfig({ routing: { review: 'strong' } }).routing;
  assert.deepEqual([routed.review, routed.propose, routed.writeup], ['strong', 'strong', 'cheap']);
  const claudeTool: Provider = { id: 'claude', label: 'Claude Code', type: 'claude', command: 'claude', version: '1', source: 'PATH', models: [{ id: '', label: 'Default' }], defaultModel: '', efforts: [], verified: true, tiers: claude.tiers };
  const seat = agentFor(claudeTool, { provider: 'claude', model: 'auto', effort: 'max' }, new Set());
  assert.deepEqual([seat.id, seat.label, seat.model, seat.effort, seat.tiers?.cheap?.model], ['claude-auto', 'Claude · Auto', 'auto', undefined, 'haiku']);
  assert.equal(autoRoster({ providers: [claudeTool], unsupported: [] }).agents[0].model, 'auto');
  const plain = agentFor({ ...claudeTool, id: 'other', tiers: undefined }, { provider: 'other', model: 'auto', effort: '' }, new Set());
  assert.equal(plain.model, undefined, 'auto on a tool with nothing to choose from is its default model');
});

test('the refusals the real tools give for a model are recognised, and ordinary failures are not', () => {
  // Taken from claude 2.1.341 and codex 0.147.0 asked for a model that does not exist.
  assert.ok(modelRefused("There's an issue with the selected model (no-such-model-zz). It may not exist or you may not have access to it. Run --model to pick a different model."));
  assert.ok(modelRefused("The 'no-such-model-zz' model is not supported when using Codex with a ChatGPT account."));
  assert.ok(!modelRefused('timed out after 600 s'));
  assert.ok(!modelRefused('exit 1: tests failed'));
});

test('a step\'s model and effort reach the command line of each tool', async () => {
  const scratch = runsDir();
  // A stand-in CLI that answers with its own arguments.
  const echo = (shape: 'claude' | 'codex'): string => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-cli-')), 'tool');
    const reply = shape === 'claude'
      ? `JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: process.argv.slice(2).join(' '), session_id: 's' })`
      : `JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: process.argv.slice(2).join(' ') } })`;
    fs.writeFileSync(file, `#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on('end', () => { process.stdout.write(${reply} + '\\n'); });\n`);
    fs.chmodSync(file, 0o755);
    return file;
  };
  const run = async (config: AgentConfig, model?: string, effort?: string): Promise<string> =>
    (await createAgent(config).run({
      prompt: 'hello', cwd: scratch, readOnly: true, timeoutMs: 20000, signal: new AbortController().signal, workspace: scratch, scratchDir: scratch,
      model, effort, onEvent: () => undefined,
    })).text;

  const claude: AgentConfig = { id: 'c', type: 'claude', command: echo('claude'), model: 'auto', env: { ANTHROPIC_API_KEY: null } };
  assert.match(await run(claude, 'haiku', 'low'), /--model haiku --effort low/);
  assert.match(await run(claude, 'fable', 'high'), /--model fable --effort high/);
  assert.doesNotMatch(await run(claude), /--model|--effort/, 'auto with nothing chosen leaves the model to the tool');
  assert.match(await run({ ...claude, model: 'opus', effort: 'max' }), /--model opus --effort max/, 'a seat with its own model keeps it');
  assert.match(await run({ ...claude, model: 'opus', effort: 'max' }, 'sonnet'), /--model sonnet(?! --effort)/, 'a step\'s model does not inherit the seat\'s effort');

  const codex: AgentConfig = { id: 'x', type: 'codex', command: echo('codex'), model: 'auto' };
  assert.match(await run(codex, 'gpt-5.6-luna', 'low'), /-m gpt-5\.6-luna -c model_reasoning_effort="low"/);
  assert.match(await run(codex, '', 'high'), /model_reasoning_effort="high"/);
  assert.doesNotMatch(await run(codex, '', 'high'), / -m /, 'an empty model means the tool\'s default');
});

const solo = { agents: [{ id: 'a', type: 'custom', command: 'x' }], test: { command: 'node check.js' }, limits: { retries: 0 }, writeup: false, sandbox: { mode: 'copy' } };
const fixesAll = (extra?: (req: TurnRequest) => void): Record<string, Script> => ({
  a: (phase, req) => {
    assert.equal(phase, 'propose');
    extra?.(req);
    fix(req.cwd, 'add', 'sub', 'mul');
    return ok('## Approach\nfixed all three');
  },
});

test('the winner is put on a new branch by itself; the project\'s files and current branch stay as they were', async () => {
  const ws = makeRepo();
  sh(ws, 'git', 'config', 'user.name', 'Pat Example');
  sh(ws, 'git', 'config', 'user.email', 'pat@example.test');
  const head = sh(ws, 'git', 'rev-parse', 'HEAD').trim();
  const on = sh(ws, 'git', 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator!\nAll three operations.', config: resolveConfig(solo),
    agentFactory: factory(fixesAll((req) => {
      // The copy is built on the project's history, and has no way back to it.
      assert.equal(sh(req.cwd, 'git', 'rev-parse', 'arena-origin').trim(), head);
      assert.match(sh(req.cwd, 'git', 'log', '--format=%s'), /^arena base\ninit\n$/);
      assert.equal(sh(req.cwd, 'git', 'remote').trim(), '');
      assert.equal(sh(req.cwd, 'git', 'count-objects', '-v').match(/^count: (\d+)/m)?.[1], '3', 'only the new commit, its tree and notes.txt are stored in the copy');
    })),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(state.branch && [state.branch.name, state.branch.from, state.branch.withUncommitted], ['arena/fix-the-calculator', head, false]);
  await removeSandboxes(state.sandboxRoot);

  assert.equal(sh(ws, 'git', 'rev-parse', 'HEAD').trim(), head);
  assert.equal(sh(ws, 'git', 'rev-parse', '--abbrev-ref', 'HEAD').trim(), on);
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), CALC);
  assert.equal(sh(ws, 'git', 'status', '--porcelain').trim(), '?? notes.txt');
  assert.equal(sh(ws, 'git', 'worktree', 'list').trim().split('\n').length, 1);
  assert.ok(!fs.existsSync(path.join(ws, '.git', 'FETCH_HEAD')));
  // One commit, by the user, on the commit the project was on, holding the change and nothing else.
  assert.equal(sh(ws, 'git', 'log', '--format=%an <%ae> %s', 'arena/fix-the-calculator').trim(), 'Pat Example <pat@example.test> Fix the calculator!\nt <t@t> init');
  assert.equal(sh(ws, 'git', 'diff', '--name-only', head, 'arena/fix-the-calculator').trim(), 'calc.js');
  assert.match(sh(ws, 'git', 'show', 'arena/fix-the-calculator:calc.js'), /a \+ b;\n.*a - b;\n.*a \* b;/);
  sh(ws, 'git', 'fsck', '--no-dangling', '--connectivity-only');
  // Switching to it carries what was uncommitted along, as git does.
  sh(ws, 'git', 'switch', '-q', 'arena/fix-the-calculator');
  assert.match(sh(ws, 'node', 'check.js'), /"add":true,"sub":true,"mul":true/);
  assert.ok(fs.existsSync(path.join(ws, 'notes.txt')));
});

test('a result that builds on uncommitted work gets that work as the branch\'s first commit; a taken name gets a number', async () => {
  const ws = makeRepo();
  const head = sh(ws, 'git', 'rev-parse', 'HEAD').trim();
  sh(ws, 'git', 'branch', 'arena/fix-it');
  const mine = '// my half-done edit\n' + CALC;
  fs.writeFileSync(path.join(ws, 'calc.js'), mine);
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix it', config: resolveConfig(solo),
    agentFactory: factory(fixesAll((req) => assert.equal(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8'), mine))),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(state.branch && [state.branch.name, state.branch.withUncommitted], ['arena/fix-it-2', true]);
  assert.match(sh(ws, 'git', 'log', '--format=%s', 'arena/fix-it-2'), /^Fix it\nWork in progress when the agents started\ninit\n$/);
  assert.equal(sh(ws, 'git', 'show', 'arena/fix-it-2~1:calc.js'), mine);
  assert.match(sh(ws, 'git', 'show', 'arena/fix-it-2:calc.js'), /^\/\/ my half-done edit\n.*a \+ b;/);
  assert.equal(sh(ws, 'git', 'rev-parse', 'arena/fix-it').trim(), head, 'the branch that had the name is not moved');
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), mine);
  await removeSandboxes(state.sandboxRoot);
});

test('no branch is made when it is turned off, in a folder inside a larger repository, or without git', async () => {
  const off = makeRepo();
  const inside = makeRepo();
  fs.mkdirSync(path.join(inside, 'pkg'));
  for (const f of ['calc.js', 'check.js']) fs.copyFileSync(path.join(inside, f), path.join(inside, 'pkg', f));
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-plain-'));
  fs.writeFileSync(path.join(plain, 'calc.js'), CALC);
  fs.writeFileSync(path.join(plain, 'check.js'), CHECK);
  for (const [ws, config, repo] of [[off, { ...solo, branch: false }, off], [path.join(inside, 'pkg'), solo, inside], [plain, solo, '']] as const) {
    const arena = new Arena({ workspace: ws, runDir: runsDir(), prompt: 'Fix it', config: resolveConfig(config), agentFactory: factory(fixesAll()) });
    const state = await arena.run();
    assert.equal(state.status, 'done', state.error);
    assert.equal(state.candidates[0].test?.passed, 3);
    assert.equal(state.branch, undefined);
    if (repo) assert.doesNotMatch(sh(repo, 'git', 'branch', '--list'), /arena/);
    const applied = await applyToWorkspace(ws, state.candidates[0].patchFile!);
    assert.ok(applied.ok, applied.error);
    await removeSandboxes(state.sandboxRoot);
  }
});

const EARLIER = '# Earlier in this conversation\n\nThe user first asked:\n\nFix the calculator.\n\nOutcome: candidate "a" was chosen (judge).';

test('a follow-up that is a question is answered by the judge alone: no other copy, no other agent', async () => {
  const ws = makeRepo();
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Where is the calculator?', parent: 'earlier-run', context: EARLIER, interactive: true, config: resolveConfig(base),
    agentFactory: factory({
      a: () => { throw new Error('a is not needed'); },
      b: () => { throw new Error('b is not needed'); },
      judge: (phase, req) => {
        assert.equal(phase, 'route');
        assert.match(req.prompt, /Where is the calculator\?[\s\S]*# Earlier in this conversation[\s\S]*Fix the calculator\./);
        assert.match(req.prompt, /id `a`.*id `b`/);
        fs.writeFileSync(path.join(req.cwd, 'stray.txt'), 'the judge must not leave files');
        return ok('It is `calc.js`, at the top of the project.\n\n```json\n{"handle": "answer", "why": "a question"}\n```');
      },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(state.reply, { by: 'judge', text: 'It is `calc.js`, at the top of the project.' });
  assert.deepEqual(state.route, { handle: 'answer', why: 'a question' });
  assert.deepEqual([state.candidates.length, state.verdict, state.branch], [0, undefined, undefined]);
  assert.deepEqual(seen.map((s) => [s.id, s.phase, s.readOnly]), [['judge', 'route', true]]);
  assert.deepEqual(fs.readdirSync(state.sandboxRoot), ['judge'], 'only the judge got a copy');
  assert.deepEqual(state.agents.map((a) => [a.id, a.status, a.skipped === true]), [['a', 'done', true], ['b', 'done', true], ['judge', 'done', false]]);
  await removeSandboxes(state.sandboxRoot);
});

test('a follow-up the judge gives to one agent is done by that one, with the attachments; an unclear ruling calls everyone', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-att-'));
  fs.writeFileSync(path.join(outside, 'spec.txt'), 'mul must multiply\n');
  const run = async (ruling: string): Promise<{ state: Awaited<ReturnType<Arena['run']>>; seen: { id: string; phase: Phase }[] }> => {
    const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
    const solve = (id: string): Script => (phase, req) => {
      if (phase === 'propose') {
        assert.equal(fs.readFileSync(path.join(req.cwd, '.arena', 'attachments', 'spec.txt'), 'utf8'), 'mul must multiply\n', `${id} has the attachment`);
        assert.match(req.prompt, /\.arena\/attachments\/spec\.txt/);
        fix(req.cwd, 'add', 'sub', 'mul');
        return ok('## Approach\nfixed');
      }
      if (phase === 'review') return ok(json({ best: 'a' }));
      throw new Error(`${id} should not ${phase}`);
    };
    const arena = new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Now fix mul too.', parent: 'earlier-run', context: EARLIER, config: resolveConfig({ ...base, maxRounds: 0 }),
      attachments: [{ name: 'spec.txt', path: path.join(outside, 'spec.txt') }],
      agentFactory: factory({
        a: solve('a'), b: solve('b'),
        judge: (phase) => (phase === 'route' ? ok(ruling) : ok(json({ winner: phase === 'judge' ? 'b' : '', confidence: 0.8, reasons: 'fine', risks: [], followups: [] }))),
      }, seen),
    });
    return { state: await arena.run(), seen };
  };

  const one = await run('One edit.\n\n```json\n{"handle": "one", "agent": "b", "why": "a small fix"}\n```');
  assert.equal(one.state.status, 'done', one.state.error);
  assert.deepEqual(one.state.route, { handle: 'one', agent: 'b', why: 'a small fix' });
  assert.deepEqual(one.seen.map((s) => `${s.id}:${s.phase}`), ['judge:route', 'b:propose', 'judge:judge']);
  assert.deepEqual(one.state.candidates.map((c) => [c.id, c.test?.passed]), [['b', 3]]);
  assert.deepEqual(fs.readdirSync(one.state.sandboxRoot).sort(), ['b', 'judge'], 'the agent left out got no copy');
  assert.deepEqual(one.state.agents.filter((a) => a.skipped).map((a) => a.id), ['a']);
  assert.equal(one.state.verdict?.winner, 'b');
  await removeSandboxes(one.state.sandboxRoot);

  const all = await run('I am not sure what this is.');
  assert.equal(all.state.status, 'done', all.state.error);
  assert.equal(all.state.route?.handle, 'all');
  assert.deepEqual(all.seen.filter((s) => s.phase === 'propose').map((s) => s.id).sort(), ['a', 'b']);
  assert.equal(all.state.agents.some((a) => a.skipped), false);
  await removeSandboxes(all.state.sandboxRoot);
});

test('picking by hand: nobody names a winner; a result can be applied and taken out again', async () => {
  const ws = makeRepo();
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, maxRounds: 0, apply: 'manual', writeup: true }),
    agentFactory: factory({
      a: (phase, req) => { if (phase === 'propose') fix(req.cwd, 'add', 'sub', 'mul'); return ok(phase === 'propose' ? '## Approach\nall three' : json({ best: 'a' })); },
      b: (phase, req) => { if (phase === 'propose') fix(req.cwd, 'mul'); return ok(phase === 'propose' ? '## Approach\nmul' : json({ best: 'a' })); },
      judge: (phase) => { throw new Error('the judge should not ' + phase); },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual([state.verdict, state.writeup, state.branch], [undefined, undefined, undefined]);
  assert.deepEqual(state.candidates.map((c) => [c.id, c.status, c.test?.passed]), [['a', 'ready', 3], ['b', 'ready', 1]]);
  assert.equal(seen.some((s) => s.id === 'judge'), false);
  assert.doesNotMatch(sh(ws, 'git', 'branch', '--list'), /arena/);
  assert.throws(() => resolveConfig({ ...base, apply: 'sometimes' }), /"apply" must be auto, approve or manual/);

  const patch = state.candidates[0].patchFile!;
  assert.ok((await applyToWorkspace(ws, patch)).ok);
  assert.match(sh(ws, 'node', 'check.js'), /"add":true,"sub":true,"mul":true/);
  const out = await applyToWorkspace(ws, patch, true);
  assert.ok(out.ok, out.error);
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), CALC);
  // Taking out what is no longer there is refused, and changes nothing.
  assert.equal((await applyToWorkspace(ws, patch, true)).ok, false);
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), CALC);
  await removeSandboxes(state.sandboxRoot);
});

/** The parts of a conversation prompt an agent is shown. */
const shownTo = (prompt: string): { reviews: string; thread: string } => ({
  reviews: prompt.includes('in their reviews') ? prompt.split('in their reviews')[1].split('# The conversation so far')[0] : '',
  thread: prompt.split('# The conversation so far')[1].split('# What to do')[0],
});

test('after the reviews the agents talk one at a time, each seeing everything said so far, until nobody has more to add', async () => {
  const ws = makeRepo();
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const heard: Record<string, { reviews: string; thread: string }[]> = { a: [], b: [] };
  const speak = (id: 'a' | 'b', req: TurnRequest, n: number): TurnResult => {
    heard[id].push(shownTo(req.prompt));
    fs.writeFileSync(path.join(req.cwd, 'stray.txt'), 'talking must not leave files');
    if (id === 'a') return ok(n === 1 ? 'B, you are right that mul was wrong in mine.\n\n```json\n{"done": false, "to": "b", "best": "b"}\n```' : 'Nothing to add.\n\n```json\n{"done": true, "best": "b"}\n```');
    return ok(n === 1 ? 'A, does your sub handle negatives?\n\n```json\n{"done": false, "best": "b"}\n```' : 'Agreed, then.\n\n```json\n{"done": true}\n```');
  };
  // Whoever writes the common solution is shown the whole discussion.
  const merge = (req: TurnRequest, missing: string): TurnResult => {
    assert.match(req.prompt, /# What the agents said to each other after the reviews[\s\S]*B, you are right that mul was wrong in mine\.[\s\S]*Agreed, then\./);
    assert.ok(!fs.existsSync(path.join(req.cwd, 'stray.txt')), 'files written while talking are discarded');
    fix(req.cwd, missing);
    return ok('## Taken from each candidate\nthe missing fix');
  };
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, discussion: 3, maxRounds: 1 }),
    agentFactory: factory({
      a: (phase, req, n) => {
        if (phase === 'propose') { fix(req.cwd, 'add', 'sub'); return ok('## Approach\nadd and sub'); }
        if (phase === 'review') return ok('REVIEW-BY-A: b fixed mul.\n\n' + json({ best: 'a' }).trim());
        if (phase === 'discuss') return speak('a', req, n);
        if (phase === 'merge') return merge(req, 'mul');
        if (phase === 'vote') return ok(json({ approve: true, blocking: [], comments: 'fine' }));
        throw new Error('a should not ' + phase);
      },
      b: (phase, req, n) => {
        if (phase === 'propose') { fix(req.cwd, 'add', 'mul'); return ok('## Approach\nadd and mul'); }
        if (phase === 'review') return ok('REVIEW-BY-B: a left mul broken.\n\n' + json({ best: 'b' }).trim());
        if (phase === 'discuss') return speak('b', req, n);
        if (phase === 'merge') return merge(req, 'sub');
        if (phase === 'vote') return ok(json({ approve: true, blocking: [], comments: 'fine' }));
        throw new Error('b should not ' + phase);
      },
      judge: (phase, req) => {
        assert.equal(phase, 'judge', 'after the reviews nobody moderates: the judge is only asked for the verdict');
        assert.match(req.prompt, /# What the agents said to each other after the reviews[\s\S]*A, does your sub handle negatives\?/);
        return ok(json({ winner: 'merged-r1', confidence: 0.9, reasons: 'all pass', risks: [], followups: [] }));
      },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  // One step, four messages, in turn: the six allowed were not needed.
  assert.deepEqual(state.phases.filter((p) => p.name === 'discuss').map((p) => [p.round, p.status, p.note]), [[1, 'done', '4 messages, nobody had more to add']]);
  assert.deepEqual(state.talk!.map((m) => [m.round, m.from, m.to, m.done]), [[1, 'a', 'b', false], [1, 'b', 'all', false], [2, 'a', 'all', true], [2, 'b', 'all', true]]);
  assert.deepEqual(state.talkEnd, { how: 'settled' });
  assert.equal(state.talk![0].text, 'B, you are right that mul was wrong in mine.', 'the JSON block is not part of what was said');
  // The first time, each is handed the other's review, not its own, and without the JSON.
  assert.match(heard.a[0].reviews, /REVIEW-BY-B/);
  assert.doesNotMatch(heard.a[0].reviews, /REVIEW-BY-A|"best"/);
  assert.match(heard.a[0].thread, /Nobody has spoken yet/);
  // B speaks second and already sees what A just said: nobody waits a round for an answer.
  assert.match(heard.b[0].reviews, /REVIEW-BY-A/);
  assert.match(heard.b[0].thread, /### a, to b\s+B, you are right that mul was wrong in mine\./);
  // Later turns: no reviews again, the whole conversation, and a mark where the new part begins.
  assert.equal(heard.a[1].reviews, '');
  assert.match(heard.a[1].thread, /B, you are right[\s\S]*new since you last spoke[\s\S]*A, does your sub handle negatives\?/);
  assert.match(heard.b[1].thread, /A, does your sub[\s\S]*new since you last spoke[\s\S]*Nothing to add\./);
  assert.ok(seen.filter((s) => s.phase === 'discuss').every((s) => s.readOnly && s.resume), 'talking is read-only and continues each agent\'s session');
  assert.deepEqual(seen.filter((s) => s.phase === 'discuss').map((s) => s.id), ['a', 'b', 'a', 'b']);
  // A changed mind is recorded: a now says it would build on b.
  assert.equal(state.reviews.find((r) => r.agentId === 'a')?.best, 'b');
  assert.equal(state.candidates.find((c) => c.id === 'merged-r1')?.test?.passed, 3);
  // The copies and sessions are kept with the run, for a discussion that carries on later.
  assert.deepEqual(Object.keys(state.copies!).sort(), ['a', 'b', 'judge']);
  assert.equal(state.sessions![`a\n${state.copies!.a}\n`], 'a-session');
  await removeSandboxes(state.sandboxRoot);
});

test('what the user says while the agents talk is a turn of the conversation: nobody redoes a reply, and the agent it is put to answers next', async () => {
  const ws = makeRepo();
  const order: string[] = [];
  let arena!: Arena;
  let bSaw = '';
  const proposeAndReview = (id: string, names: string[], phase: Phase, req: TurnRequest): TurnResult | undefined => {
    if (phase === 'propose') { fix(req.cwd, ...names); return ok('## Approach\n' + names.join(' and ')); }
    if (phase === 'review') return ok(`REVIEW-BY-${id}\n\n` + json({ best: id }).trim());
    if (phase === 'vote') return ok(json({ approve: true, blocking: [], comments: 'fine' }));
    return undefined;
  };
  arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, discussion: 3, maxRounds: 1 }),
    agentFactory: factory({
      a: (phase, req, n) => {
        const r = proposeAndReview('a', ['add', 'sub'], phase, req);
        if (r) return r;
        if (phase === 'discuss') { order.push('a' + n); return ok(n === 1 ? 'I fixed add and sub.\n\n```json\n{"done": false}\n```' : 'Fine by me.\n\n```json\n{"done": true}\n```'); }
        if (phase === 'merge') {
          // Later steps carry what the user said: in the discussion they read, and as part of the task.
          assert.match(req.prompt, /# What the agents said to each other after the reviews[\s\S]*### The user, to b\s+B, keep the function names\./);
          assert.match(req.prompt, /# Messages from the user during this run[\s\S]*B, keep the function names\./);
          fix(req.cwd, 'mul');
          return ok('## Taken from each candidate\nmul');
        }
        throw new Error('a should not ' + phase);
      },
      b: (phase, req, n) => {
        const r = proposeAndReview('b', ['add', 'mul'], phase, req);
        if (r) return r;
        if (phase === 'discuss') {
          order.push('b' + n);
          if (n === 1) {
            // The user speaks to b while b is in the middle of its turn.
            assert.ok(arena.say('B, keep the function names.', 'b'));
            return ok('I fixed add and mul.\n\n```json\n{"done": false}\n```');
          }
          bSaw = shownTo(req.prompt).thread;
          assert.doesNotMatch(req.prompt, /# Messages from the user during this run/, 'in the conversation the message is not repeated as a note');
          return ok('Understood: the names stay.\n\n```json\n{"done": true}\n```');
        }
        if (phase === 'merge') { fix(req.cwd, 'sub'); return ok('## Taken from each candidate\nsub'); }
        throw new Error('b should not ' + phase + ': a message in a conversation makes nobody redo a reply');
      },
      judge: () => ok(json({ winner: 'merged-r1', confidence: 0.9, reasons: 'all pass', risks: [], followups: [] })),
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  // b was spoken to, so b answers before a gets its second turn.
  assert.deepEqual(order, ['a1', 'b1', 'b2', 'a2']);
  assert.deepEqual(state.talk!.map((m) => [m.from, m.to]), [['a', 'all'], ['user', 'b'], ['b', 'all'], ['b', 'all'], ['a', 'all']]);
  assert.match(bSaw, /new since you last spoke[\s\S]*### The user, to b\s+B, keep the function names\./);
  assert.deepEqual(state.notes.map((n) => [n.text, n.to, n.inTalk]), [['B, keep the function names.', 'b', true]]);
  assert.equal(arena.wrapUp(), false, 'nothing to close once the conversation is over');
  await removeSandboxes(state.sandboxRoot);
});

test('a discussion the user starts carries on in the copies and sessions the agents have; the judge moderates and sums it up', async () => {
  const ws = makeRepo();
  // The run the discussion is about.
  const first = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, maxRounds: 0, lead: 'best' }),
    agentFactory: factory({
      a: (phase, req) => { if (phase === 'propose') { fix(req.cwd, 'add', 'sub', 'mul'); return ok('all three'); } return ok('REVIEW\n\n' + json({ best: 'a' }).trim()); },
      b: (phase, req) => { if (phase === 'propose') { fix(req.cwd, 'add'); return ok('add only'); } return ok('REVIEW\n\n' + json({ best: 'a' }).trim()); },
      judge: () => ok(json({ winner: 'a', confidence: 0.9, reasons: 'all pass', risks: [], followups: [] })),
    }),
  }).run();
  assert.equal(first.status, 'done', first.error);
  const copies = first.copies!;
  // Something of the user's own in a's copy: a discussion must not sweep it away.
  fs.writeFileSync(path.join(copies.a, 'mine.txt'), 'left here by hand');

  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const cwds: Record<string, string> = {};
  const prompts: string[] = [];
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'B, tell a why its mul is wrong, then settle on one approach.', parent: first.id, context: EARLIER, interactive: true,
    talk: true, carry: { copies, sessions: first.sessions }, config: resolveConfig({ ...base, talkLimit: 10 }),
    agentFactory: factory({
      a: (phase, req, n) => {
        assert.equal(phase, 'discuss');
        cwds.a = req.cwd;
        prompts.push(req.prompt);
        return ok(`a says ${n}\n\n` + '```json\n{"done": false, "to": "b"}\n```');
      },
      b: (phase, req, n) => {
        assert.equal(phase, 'discuss');
        cwds.b = req.cwd;
        prompts.push(req.prompt);
        fs.writeFileSync(path.join(req.cwd, 'stray.txt'), 'talking must not leave files');
        return ok(`b says ${n}\n\n` + '```json\n{"done": false}\n```');
      },
      judge: (phase, req) => {
        if (phase === 'moderate') {
          assert.match(req.prompt, /b says 1[\s\S]*a says 1[\s\S]*b says 2[\s\S]*a says 2/);
          return ok('```json\n{"continue": false, "next": "", "why": "They are repeating themselves."}\n```');
        }
        assert.equal(phase, 'summary');
        assert.match(req.prompt, /the conversation is over \(you closed it\)[\s\S]*B, tell a why[\s\S]*a says 2/);
        return ok('They settled on a\'s approach.\n\n```json\n{"agreed": ["Keep a\'s mul."], "open": ["Negative numbers."], "recommend": "Apply a\'s result.", "act": "Make mul multiply, as in a\'s result."}\n```');
      },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(state.kind, 'talk');
  // The user called on b by name, so b opens; then they take turns until the judge closes it at its first look.
  assert.deepEqual(state.talk!.map((m) => m.text), ['b says 1', 'a says 1', 'b says 2', 'a says 2']);
  assert.deepEqual(state.talkEnd, { how: 'judge', why: 'They are repeating themselves.' });
  assert.deepEqual(state.outcome, { by: 'judge', text: 'They settled on a\'s approach.', agreed: ['Keep a\'s mul.'], open: ['Negative numbers.'], recommend: 'Apply a\'s result.', act: 'Make mul multiply, as in a\'s result.' });
  assert.deepEqual(state.phases.map((p) => p.name), ['setup', 'discuss', 'summary']);
  assert.equal(state.candidates.length, 0);
  assert.equal(state.verdict, undefined);
  // Same copies, same sessions: nothing was copied again, and each agent carries on where it was.
  assert.deepEqual(cwds, { a: copies.a, b: copies.b });
  assert.ok(seen.every((s) => s.readOnly && s.resume === `${s.id}-session`), JSON.stringify(seen));
  assert.ok(!fs.existsSync(state.sandboxRoot), 'no new copy of the project was made');
  // A copy that was clean is restored after a turn; one the user had changed is left exactly as it was.
  assert.ok(!fs.existsSync(path.join(copies.b, 'stray.txt')));
  assert.equal(fs.readFileSync(path.join(copies.a, 'mine.txt'), 'utf8'), 'left here by hand');
  // The topic and what came before are in every turn; there are no reviews to hand over.
  assert.match(prompts[0], /The user has asked you and a \(id `a`\) to discuss something among yourselves[\s\S]*B, tell a why[\s\S]*# Earlier in this conversation/);
  assert.doesNotMatch(prompts[0], /in their reviews|"best"/);
  assert.match(prompts[0], /At most 9 more messages will follow yours/);
  assert.throws(() => new Arena({ workspace: ws, runDir: runsDir(), prompt: 'Discuss.', talk: true, config: resolveConfig(solo), agentFactory: factory({}) }), /A discussion needs at least two agents/);
  await removeSandboxes(first.sandboxRoot);
});

test('a follow-up the judge reads as something to discuss becomes a discussion; without a judge it runs to its limit or until the user closes it', async () => {
  const ws = makeRepo();
  const order: string[] = [];
  const routed = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Argue about whether sub should accept strings.', parent: 'earlier-run', context: EARLIER, interactive: true, config: resolveConfig(base),
    agentFactory: factory({
      a: (phase) => { assert.equal(phase, 'discuss'); order.push('a'); return ok('It should not.\n\n```json\n{"done": true}\n```'); },
      b: (phase) => { assert.equal(phase, 'discuss'); order.push('b'); return ok('It should not, agreed.\n\n```json\n{"done": true}\n```'); },
      judge: (phase, req) => {
        if (phase === 'route') {
          assert.match(req.prompt, /`talk`: the user wants the agents to discuss/);
          return ok('```json\n{"handle": "talk", "agent": "b", "why": "They are asked to argue it out."}\n```');
        }
        assert.equal(phase, 'summary', 'a conversation that settles in two messages needs no moderating');
        return ok('Both say no.\n\n```json\n{"agreed": ["sub takes numbers only"], "open": [], "recommend": "Leave it.", "act": ""}\n```');
      },
    }),
  });
  const state = await routed.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(state.route, { handle: 'talk', agent: 'b', why: 'They are asked to argue it out.' });
  assert.equal(state.kind, 'talk');
  assert.deepEqual(order, ['b', 'a'], 'the agent the judge named opens');
  assert.deepEqual(state.talkEnd, { how: 'settled' });
  assert.deepEqual([state.outcome!.text, state.outcome!.act], ['Both say no.', '']);
  assert.ok(fs.existsSync(path.join(state.sandboxRoot, 'a')), 'with nothing to carry on in, the agents get fresh copies');
  await removeSandboxes(state.sandboxRoot);

  // No judge: nobody moderates and nobody sums up. It stops at the limit.
  const never = (text: string) => (): TurnResult => ok(`${text}\n\n` + '```json\n{"done": false}\n```');
  const limited = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Discuss the calculator.', talk: true, config: resolveConfig({ ...base, judge: null, talkLimit: 3 }),
    agentFactory: factory({ a: never('a again'), b: never('b again') }),
  }).run();
  assert.equal(limited.status, 'done', limited.error);
  assert.deepEqual(limited.talk!.map((m) => m.from), ['a', 'b', 'a']);
  assert.deepEqual(limited.talkEnd, { how: 'limit' });
  assert.equal(limited.outcome, undefined);
  await removeSandboxes(limited.sandboxRoot);

  // The user closes it: whoever is speaking finishes, and that is the end.
  let closing!: Arena;
  closing = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Discuss the calculator.', talk: true, config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({ a: () => { assert.equal(closing.wrapUp(), true); return never('a once')(); }, b: never('b never') }),
  });
  const closed = await closing.run();
  assert.equal(closed.status, 'done', closed.error);
  assert.deepEqual(closed.talk!.map((m) => m.text), ['a once']);
  assert.deepEqual(closed.talkEnd, { how: 'user' });
  await removeSandboxes(closed.sandboxRoot);
});

test('with no limit the agents talk for as long as they need: the judge watches and closes it; with no judge it stops at the guard', async () => {
  const ws = makeRepo();
  const prompts: string[] = [];
  const never = (id: string, phase: Phase, req: TurnRequest, n: number, names: string[]): TurnResult => {
    if (phase === 'propose') { fix(req.cwd, ...names); return ok('## Approach\n' + names.join(' and ')); }
    if (phase === 'review') return ok(`REVIEW-BY-${id}\n\n` + json({ best: id }).trim());
    if (phase === 'vote') return ok(json({ approve: true, blocking: [], comments: 'fine' }));
    if (phase === 'merge') { fix(req.cwd, 'add', 'sub', 'mul'); return ok('## Taken from each candidate\nall'); }
    assert.equal(phase, 'discuss');
    prompts.push(req.prompt);
    return ok(`${id} point ${n}\n\n` + '```json\n{"done": false}\n```');
  };
  let looks = 0;
  const state = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, discussion: 'unlimited', maxRounds: 1 }),
    agentFactory: factory({
      a: (phase, req, n) => never('a', phase, req, n, ['add', 'sub']),
      b: (phase, req, n) => never('b', phase, req, n, ['add', 'mul']),
      judge: (phase, req) => {
        if (phase === 'moderate') {
          looks++;
          assert.match(req.prompt, /reviewed the others; now they are talking it over before the common one is decided/);
          assert.match(req.prompt, /There is no fixed length/);
          // Let it run past where a fixed limit used to cut it, then close it.
          return ok('```json\n' + JSON.stringify(looks < 3 ? { continue: true, next: '', why: 'Still working it out.' } : { continue: false, next: '', why: 'They are going in circles.' }) + '\n```');
        }
        return ok(json({ winner: 'merged-r1', confidence: 0.9, reasons: 'all pass', risks: [], followups: [] }));
      },
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  // Twelve messages: the judge looked in after 4, 8 and 12, and only then closed it.
  assert.equal(state.talk!.length, 12);
  assert.equal(looks, 3);
  assert.deepEqual(state.talkEnd, { how: 'judge', why: 'They are going in circles.' });
  assert.match(prompts[0], /The conversation has no fixed length/);
  assert.doesNotMatch(prompts[0], /more messages? will follow yours/);
  await removeSandboxes(state.sandboxRoot);

  // The defaults: no limit after the reviews, and no stop on a watched conversation.
  const plain = resolveConfig({ agents: base.agents });
  assert.deepEqual([plain.discussion, plain.talkLimit], ['unlimited', 0]);
  assert.throws(() => resolveConfig({ ...base, discussion: 'lots' }), /"discussion" must be "unlimited" or a whole number from 0 to 100/);
  assert.throws(() => resolveConfig({ ...base, talkLimit: 1 }), /"talkLimit" must be 0 \(no stop\) or a whole number from 2 to 10000/);

  // Nobody watching: a conversation that never settles still ends, at 40 messages.
  const endless = (text: string) => (): TurnResult => ok(`${text}\n\n` + '```json\n{"done": false}\n```');
  const unwatched = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Discuss the calculator.', talk: true, config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({ a: endless('a again'), b: endless('b again') }),
  }).run();
  assert.equal(unwatched.status, 'done', unwatched.error);
  assert.equal(unwatched.talk!.length, 40);
  assert.deepEqual(unwatched.talkEnd, { how: 'limit' });
  await removeSandboxes(unwatched.sandboxRoot);
});

// ---- Agents that share the project folder -------------------------------------------------------
// Here the agents are real processes: only a process started in a view sees it.

/** Every file under a folder with its content, git's own data left out. */
function contents(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else out[child] = fs.readFileSync(path.join(dir, child), 'latin1');
    }
  };
  walk('');
  return out;
}

function sharedRepo(): string {
  const ws = fs.realpathSync(makeRepo());
  fs.writeFileSync(path.join(ws, '.gitignore'), 'ignored.txt\ncache/\n');
  fs.mkdirSync(path.join(ws, 'docs'));
  fs.writeFileSync(path.join(ws, 'docs', 'a.md'), 'a\n');
  fs.writeFileSync(path.join(ws, 'docs', 'b.md'), 'b\n');
  fs.writeFileSync(path.join(ws, 'tool.sh'), '#!/bin/sh\necho tool\n', { mode: 0o755 });
  sh(ws, 'git', 'add', '-A');
  sh(ws, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'more');
  // Not committed: a changed tracked file, loose files, a large file, an ignored folder.
  fs.writeFileSync(path.join(ws, 'check.js'), CHECK + '// work in progress\n');
  fs.writeFileSync(path.join(ws, 'loose.txt'), 'loose\n');
  fs.mkdirSync(path.join(ws, 'drafts', 'old'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'drafts', 'x.txt'), 'x\n');
  fs.writeFileSync(path.join(ws, 'drafts', 'old', 'y.txt'), 'y\n');
  fs.mkdirSync(path.join(ws, 'data'));
  fs.writeFileSync(path.join(ws, 'data', 'model.bin'), Buffer.alloc(3 * 1024 * 1024, 7));
  fs.mkdirSync(path.join(ws, 'cache'));
  fs.writeFileSync(path.join(ws, 'cache', 'big.o'), Buffer.alloc(64 * 1024, 1));
  return ws;
}

function sizeOfTree(dir: string): number {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    try {
      total += e.isDirectory() ? sizeOfTree(p) : fs.lstatSync(p).size;
    } catch {
      // an overlay's own work folder cannot be read
    }
  }
  return total;
}

test('agents that share the project folder: nothing is copied, the project stays as it is, and each change is recorded exactly', async (t) => {
  const ws = sharedRepo();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-shared-'));
  const why = await shareable(ws, root, 'working');
  if (why) {
    t.skip(why);
    return;
  }
  assert.match((await shareable(ws, root, 'head')) ?? '', /start from a commit/);
  const before = contents(ws);
  const status = sh(ws, 'git', 'status', '--porcelain');
  const dir = path.join(root, 'a');
  const other = path.join(root, 'b');
  await createSandbox({ workspace: ws, dir, base: 'working', link: [], shared: true });
  await createSandbox({ workspace: ws, dir: other, base: 'working', link: [], shared: true });
  assert.ok(isShared(dir));
  assert.equal(folderOf(dir), ws);
  assert.ok(sizeOfTree(dir) < 200 * 1024, `the sandbox holds no copy of the project (${sizeOfTree(dir)} bytes)`);

  const inView = async (d: string, script: string): Promise<string> => {
    const r = await runIn(d, script, [], { shell: true });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  // The agent is in the project's own folder, with everything the project has: also what git ignores.
  assert.equal((await inView(dir, 'pwd')).trim(), ws);
  assert.equal((await inView(dir, 'cat ignored.txt && wc -c < data/model.bin && cat check.js | tail -1')).trim(), 'ignored\n3145728\n// work in progress');
  assert.match(await inView(dir, 'git log --format=%s -1 && git status --porcelain'), /^more\n M check.js/, 'the agent\'s own git reads the project\'s history');

  await inView(dir, [
    'sed -i "s/a - b/a + b/" calc.js',            // a tracked file
    'echo more >> loose.txt',                     // a file git does not track
    'echo "// and more" >> check.js',             // a tracked file with uncommitted changes
    'rm docs/a.md',                               // a tracked file deleted
    'rm -r docs && mkdir docs && echo c > docs/c.md', // a folder deleted and made again: b.md goes without being named
    'rm -r drafts',                               // a folder git does not track
    'echo new > new.txt && chmod +x new.txt',
    'ln -s calc.js link.js',
    'echo changed > ignored.txt && echo z > cache/z.o && rm cache/big.o', // ignored: never part of a change
    'git add -A && git -c user.name=x -c user.email=x@x commit -q -m "the agent commits anyway"',
  ].join(' && '));

  // The project itself: not one byte differs, and its repository has no new commit.
  assert.deepEqual(contents(ws), before);
  assert.equal(sh(ws, 'git', 'status', '--porcelain'), status);
  assert.equal(sh(ws, 'git', 'log', '--format=%s', '-1').trim(), 'more');
  // The other agent sees the project, not the first one's changes.
  assert.equal((await inView(other, 'cat loose.txt && ls docs')).trim(), 'loose\na.md\nb.md');

  const snap = await snapshot(dir, 'first');
  assert.deepEqual([...snap.changedFiles].sort(), ['calc.js', 'check.js', 'docs/a.md', 'docs/b.md', 'docs/c.md', 'drafts/old/y.txt', 'drafts/x.txt', 'link.js', 'loose.txt', 'new.txt']);
  assert.doesNotMatch(snap.patch, /ignored\.txt|cache\//);
  assert.match(snap.patch, /new file mode 100755\n[^\n]*\n--- \/dev\/null\n\+\+\+ b\/new\.txt/);
  assert.match(snap.patch, /new file mode 120000/);
  assert.equal(await fileAt(dir, 'loose.txt'), 'loose\n', 'the base has the file as the project had it');
  assert.equal(await fileAt(dir, 'check.js'), CHECK + '// work in progress\n', 'the base has uncommitted work');
  assert.equal(await fileAt(dir, 'loose.txt', snap.commit), 'loose\nmore\n');
  assert.equal(await fileAt(dir, 'data/model.bin'), '', 'a large file nobody touched is nowhere in the record');
  assert.ok(sizeOfTree(dir) < 300 * 1024, `still no copy (${sizeOfTree(dir)} bytes)`);
  assert.deepEqual(contents(ws), before);

  // Changes after a record can be dropped by themselves.
  assert.equal(await hasChanges(dir), false);
  await inView(dir, 'echo stray > stray.txt && rm calc.js && echo again >> loose.txt && echo z2 > cache/z2.o');
  assert.equal(await hasChanges(dir), true);
  assert.equal(await discardChanges(dir), true);
  assert.equal(await hasChanges(dir), false);
  assert.equal(await discardChanges(dir), false);
  assert.equal((await inView(dir, 'ls stray.txt 2>/dev/null; grep -c "add = (a, b) => a + b" calc.js; tail -1 loose.txt')).trim(), '1\nmore');
  // What only touches ignored files is no change.
  await inView(dir, 'echo z3 > cache/z3.o');
  assert.equal(await hasChanges(dir), false);

  // A later record holds everything since the base, and a file made and removed again leaves no trace.
  await inView(dir, 'rm new.txt && sed -i "s/a + b;$/a + b; \\/\\/ sub/" calc.js && mkdir -p deep/er && echo d > deep/er/d.txt');
  const second = await snapshot(dir, 'second');
  assert.deepEqual([...second.changedFiles].sort(), ['calc.js', 'check.js', 'deep/er/d.txt', 'docs/a.md', 'docs/b.md', 'docs/c.md', 'drafts/old/y.txt', 'drafts/x.txt', 'link.js', 'loose.txt']);

  // The patch fits the project as it is, and comes out again cleanly.
  const patchFile = path.join(root, 'second.patch');
  fs.writeFileSync(patchFile, second.patch);
  const applied = await applyToWorkspace(ws, patchFile);
  assert.ok(applied.ok, applied.error);
  const after = contents(ws);
  assert.equal(after['loose.txt'], 'loose\nmore\n');
  assert.equal(after['check.js'], CHECK + '// work in progress\n// and more\n');
  assert.deepEqual([after['docs/a.md'], after['docs/b.md'], after['docs/c.md'], after['drafts/x.txt'], after['deep/er/d.txt']], [undefined, undefined, 'c\n', undefined, 'd\n']);
  assert.equal(fs.readlinkSync(path.join(ws, 'link.js')), 'calc.js');
  assert.deepEqual([after['ignored.txt'], after['cache/big.o'] !== undefined, after['cache/z.o']], ['ignored\n', true, undefined], 'ignored files are left alone');
  const undone = await applyToWorkspace(ws, patchFile, true);
  assert.ok(undone.ok, undone.error);
  fs.rmSync(path.join(ws, 'deep'), { recursive: true, force: true }); // git leaves the emptied folders
  assert.deepEqual(contents(ws), before);

  // The result goes on a branch of the project: the uncommitted work it builds on first, then the change.
  const made = await resultBranch({ workspace: ws, sandbox: dir, patchFile, message: 'Shared result', name: 'arena/shared' });
  assert.ok(!('skipped' in made));
  assert.equal(made.withUncommitted, true);
  assert.equal(sh(ws, 'git', 'show', 'arena/shared:loose.txt'), 'loose\nmore\n');
  assert.equal(sh(ws, 'git', 'diff', '--name-only', 'arena/shared~1', 'arena/shared').trim().split('\n').length, 10);
  assert.deepEqual(sh(ws, 'git', 'diff', '--name-only', 'HEAD', 'arena/shared~1').trim().split('\n').sort(), ['check.js', 'drafts/old/y.txt', 'drafts/x.txt', 'loose.txt'], 'only the uncommitted work the change builds on');
  sh(ws, 'git', 'fsck', '--no-dangling', '--connectivity-only');
  assert.deepEqual(contents(ws), before);

  await removeSandboxes(root);
  assert.ok(!fs.existsSync(root));
});

test('a shared folder the user keeps working in: their later changes are never undone by a result', async (t) => {
  const ws = sharedRepo();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-shared-'));
  const why = await shareable(ws, root, 'working');
  if (why) {
    t.skip(why);
    return;
  }
  const dir = path.join(root, 'a');
  await createSandbox({ workspace: ws, dir, base: 'working', link: [], shared: true });
  const inView = async (script: string): Promise<string> => {
    const r = await runIn(dir, script, [], { shell: true });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  await inView('echo agent >> loose.txt && echo agent >> calc.js && echo agent > fresh.txt && echo agent >> notes.txt');
  // While the agent works, the user edits the same loose file, a tracked file the agent left alone, and makes a file of the same name.
  await new Promise((r) => setTimeout(r, 30));
  fs.writeFileSync(path.join(ws, 'loose.txt'), 'the user rewrote this\n');
  fs.writeFileSync(path.join(ws, 'notes.txt'), 'the user rewrote this too\n');
  fs.writeFileSync(path.join(ws, 'check.js'), CHECK + '// the user went on\n');
  fs.writeFileSync(path.join(ws, 'fresh.txt'), 'the user got there first\n');
  const snap = await snapshot(dir, 'work');
  // The user's own edit to a file the agent did not touch is not the agent's change.
  assert.deepEqual([...snap.changedFiles].sort(), ['calc.js', 'fresh.txt', 'loose.txt', 'notes.txt']);
  // A loose file: what the agent started from is not known any more, so the file counts as new.
  assert.match(snap.patch, /--- \/dev\/null\n\+\+\+ b\/loose\.txt/);
  // A tracked file: the base is what git had, so the patch is the agent's change alone.
  assert.match(snap.patch, /--- a\/notes\.txt\n\+\+\+ b\/notes\.txt\n@@ -1 \+1,2 @@\n untracked but not ignored\n\+agent\n/);
  const patchFile = path.join(root, 'work.patch');
  fs.writeFileSync(patchFile, snap.patch);
  const applied = await applyToWorkspace(ws, patchFile);
  assert.equal(applied.ok, false, 'the clash is reported');
  assert.equal(fs.readFileSync(path.join(ws, 'loose.txt'), 'utf8'), 'the user rewrote this\n');
  assert.equal(fs.readFileSync(path.join(ws, 'notes.txt'), 'utf8'), 'the user rewrote this too\n');
  assert.equal(fs.readFileSync(path.join(ws, 'fresh.txt'), 'utf8'), 'the user got there first\n');
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), CALC);
  await removeSandboxes(root);
});

test('a shared folder with a setup command, without git, and where it cannot be shared', async (t) => {
  // No git: a plain folder.
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-plain-')));
  fs.writeFileSync(path.join(plain, 'calc.js'), CALC);
  fs.mkdirSync(path.join(plain, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(plain, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-shared-'));
  const why = await shareable(plain, root, 'working');
  if (why) {
    t.skip(why);
    return;
  }
  const dir = path.join(root, 'a');
  await createSandbox({ workspace: plain, dir, base: 'working', link: [], shared: true });
  const inView = async (script: string): Promise<string> => {
    const r = await runIn(dir, script, [], { shell: true });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  // What a setup command leaves is the base, not the agent's work.
  await inView('echo built > generated.js && rm calc.js && printf "%s" "exports.add = (a, b) => a - b;" > calc.js');
  await markBase(dir);
  await inView('sed -i "s/a - b/a + b/" calc.js && echo x > node_modules/dep/extra.js && echo more >> generated.js');
  const snap = await snapshot(dir, 'work');
  assert.deepEqual([...snap.changedFiles].sort(), ['calc.js', 'generated.js'], 'dependency folders are left out of a plain folder\'s changes');
  assert.match(snap.patch, /-exports\.add = \(a, b\) => a - b;\n/);
  assert.equal(await fileAt(dir, 'generated.js'), 'built\n');
  assert.equal(fs.readFileSync(path.join(plain, 'calc.js'), 'utf8'), CALC);
  assert.ok(!fs.existsSync(path.join(plain, 'generated.js')));
  const made = await resultBranch({ workspace: plain, sandbox: dir, patchFile: path.join(root, 'none.patch'), message: 'x', name: 'arena/x' });
  assert.ok('skipped' in made);

  // A folder inside a larger repository: an agent's git would reach the real repository, so each agent gets a copy.
  const outer = fs.realpathSync(makeRepo());
  fs.mkdirSync(path.join(outer, 'pkg'));
  fs.writeFileSync(path.join(outer, 'pkg', 'f.txt'), 'f\n');
  assert.match((await shareable(path.join(outer, 'pkg'), root, 'working')) ?? '', /larger repository/);
  assert.match((await shareable(outer, path.join(outer, 'sandboxes'), 'working')) ?? '', /inside the project/);

  // "auto" falls back to copies and says why; "shared" refuses to.
  const config = { agents: [{ id: 'a', type: 'custom', command: 'x' }], judge: null, limits: { retries: 0 }, writeup: false, branch: false };
  const auto = new Arena({
    workspace: path.join(outer, 'pkg'), runDir: runsDir(), prompt: 'Change f.', config: resolveConfig(config),
    agentFactory: factory({ a: (_phase, req) => { fs.appendFileSync(path.join(req.cwd, 'f.txt'), 'more\n'); return ok('done'); } }),
  });
  const done = await auto.run();
  assert.equal(done.status, 'done', done.error);
  assert.ok(!done.shared);
  assert.ok(done.log.some((l) => /Every agent gets a copy of the project: .*larger repository/.test(l.text)), done.log.map((l) => l.text).join('\n'));
  const forced = await new Arena({
    workspace: path.join(outer, 'pkg'), runDir: runsDir(), prompt: 'Change f.', config: resolveConfig({ ...config, sandbox: { mode: 'shared' } }),
    agentFactory: factory({ a: () => ok('never') }),
  }).run();
  assert.equal(forced.status, 'failed');
  assert.match(forced.error ?? forced.agents.map((a) => a.activity).join(' '), /cannot be shared/);
  assert.throws(() => resolveConfig({ sandbox: { mode: 'linked' } }), /"sandbox.mode" must be auto, shared or copy/);
  await removeSandboxes(root);
  await removeSandboxes(done.sandboxRoot);
});

/** A scripted agent as a real program: it reads the prompt on stdin and works in the folder it is started in. */
const PROGRAM = String.raw`
const fs = require('fs');
const prompt = fs.readFileSync(0, 'utf8');
const id = process.argv[2];
const json = (o) => 'Thoughts.\n\n' + '~~~json\n'.replace(/~/g, '\x60') + JSON.stringify(o) + '\n' + '~~~'.replace(/~/g, '\x60');
const fix = (...names) => {
  let src = fs.readFileSync('calc.js', 'utf8');
  for (const n of names) src = src.replace(new RegExp('exports\\.' + n + ' = .*'), 'exports.' + n + ' = (a, b) => a ' + { add: '+', sub: '-', mul: '*' }[n] + ' b;');
  fs.writeFileSync('calc.js', src);
};
const seen = (what) => fs.appendFileSync(process.env.SEEN, id + ' ' + what + ' ' + process.cwd() + ' ' + fs.existsSync('stray.txt') + ' ' + fs.readFileSync('calc.js', 'utf8').split('\n').filter((l) => / [-+*] b;/.test(l) && !/a - b;.*add|a \+ b;.*(sub|mul)/.test(l)).length + '\n');
if (prompt.includes('You are writing the common')) { seen('merge'); fix('mul'); console.log('## Taken from each candidate\nmul from b'); }
else if (prompt.includes('Decide whether you accept it')) { seen('vote'); console.log(json({ approve: true, blocking: [], comments: 'fine' })); }
else if (prompt.includes('Now review the others')) { seen('review'); fs.writeFileSync('stray.txt', 'must be discarded'); console.log(json({ best: 'a' })); }
else { seen('propose'); if (id === 'a') fix('add', 'sub'); else fix('mul'); fs.writeFileSync('.arena-own-' + id, id); console.log('## Approach\nfixed'); }
`;

test('a whole run in the shared folder: two agents, tests, reviews, one common solution, a branch; the project untouched until applied', async (t) => {
  const ws = fs.realpathSync(makeRepo());
  const runDir = runsDir();
  const why = await shareable(ws, path.join(os.tmpdir(), 'agent-arena'), 'working');
  if (why) {
    t.skip(why);
    return;
  }
  const program = path.join(runDir, 'agent.js');
  fs.writeFileSync(program, PROGRAM);
  const seenFile = path.join(runDir, 'seen.txt');
  fs.writeFileSync(seenFile, '');
  const seat = (id: string): Record<string, unknown> => ({ id, type: 'custom', command: process.execPath, args: [program, id], env: { SEEN: seenFile } });
  const arena = new Arena({
    workspace: ws, runDir, prompt: 'Fix the calculator.',
    config: resolveConfig({ agents: [seat('a'), seat('b')], judge: null, test: { command: 'node check.js' }, limits: { retries: 0 }, lead: 'best', writeup: false, discussion: 0, maxRounds: 1 }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error ?? state.agents.map((a) => a.activity).join(' | '));
  assert.equal(state.shared, true);
  const by = Object.fromEntries(state.candidates.map((c) => [c.id, c]));
  assert.deepEqual([by.a.test?.passed, by.b.test?.passed, by['merged-r1'].test?.passed], [2, 1, 3]);
  assert.deepEqual([by.a.changedFiles, by.b.changedFiles, by['merged-r1'].changedFiles], [['.arena-own-a', 'calc.js'], ['.arena-own-b', 'calc.js'], ['.arena-own-a', 'calc.js']]);
  assert.equal(state.verdict?.winner, 'merged-r1');
  const seen = fs.readFileSync(seenFile, 'utf8').trim().split('\n').map((l) => l.split(' '));
  // Every turn ran in the project's own folder; what a review left behind was gone by the next turn.
  assert.ok(seen.every((l) => l[2] === ws), JSON.stringify(seen));
  assert.ok(seen.every((l) => l[3] === 'false'), 'review edits are discarded');
  assert.deepEqual(seen.filter((l) => l[1] === 'merge').map((l) => l[0]), ['a'], 'the agent with the best result writes the common one, on top of its own work');
  // The project is as it was; the result is on a branch, and fits when applied.
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), CALC);
  assert.equal(sh(ws, 'git', 'status', '--porcelain').trim(), '?? notes.txt');
  assert.ok(state.branch, 'a branch was made');
  assert.match(sh(ws, 'git', 'show', `${state.branch!.name}:calc.js`), /a \+ b;\n.*a - b;\n.*a \* b;/);
  const applied = await applyToWorkspace(ws, by['merged-r1'].patchFile!);
  assert.ok(applied.ok, applied.error);
  assert.match(sh(ws, 'node', 'check.js'), /"add":true,"sub":true,"mul":true/);
  await removeSandboxes(state.sandboxRoot);
  assert.ok(!fs.existsSync(state.sandboxRoot));
});

const until = async (what: () => boolean, ms = 5000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); ) {
    assert.ok(Date.now() < end, 'waited too long');
    await sleep(5);
  }
};

test('the judge answers the user at once while the agents work: it looks at them, puts worded asks to them, and they answer the user', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const prompts: { id: string; phase: Phase; prompt: string }[] = [];
  const order: string[] = [];
  let arena!: Arena;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const keep = (id: string, phase: Phase, req: TurnRequest): void => void prompts.push({ id, phase, prompt: req.prompt });
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig(base),
    agentFactory: factory({
      a: async (phase, req) => {
        keep('a', phase, req);
        if (phase === 'propose') {
          fs.writeFileSync(path.join(req.cwd, 'draft.md'), 'a is half way\n');
          req.onEvent({ t: Date.now(), kind: 'tool', text: 'Edit calc.js' });
          // Still working when the user writes to the judge, and until the judge has answered.
          await gate;
          fix(req.cwd, 'add');
          order.push('a ends its step');
          return ok('a first');
        }
        if (phase === 'note') {
          assert.match(req.prompt, /Put by the judge, on the user's behalf: Also fix sub in calc\.js, and say which lines you changed\./);
          assert.doesNotMatch(req.prompt, /hows it going/, 'the agent gets the judge\'s wording, not the user\'s');
          fix(req.cwd, 'sub');
          return ok('a redone');
        }
        if (phase === 'answer') {
          assert.equal(req.readOnly, true);
          assert.equal(req.resume, 'a-session', 'it answers in the session that did the work');
          assert.match(req.prompt, /the judge of this run, has put this to you on the user's behalf[\s\S]*Also fix sub in calc\.js/);
          assert.match(req.prompt, /You were given it in the step you just finished/);
          order.push('a answers');
          return ok('Sub is fixed, line 2.');
        }
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req) => {
        keep('b', phase, req);
        if (phase === 'propose') {
          fix(req.cwd, 'add');
          return ok('b first');
        }
        if (phase === 'answer') {
          assert.match(req.prompt, /Which functions of calc\.js have you changed/);
          assert.match(req.prompt, /Nothing about your work changes because of it/);
          fs.writeFileSync(path.join(req.cwd, 'stray.txt'), 'an answer must leave nothing behind');
          order.push('b answers');
          return ok('Only add.');
        }
        if (phase === 'review') assert.ok(!fs.existsSync(path.join(req.cwd, 'stray.txt')), 'what an answer wrote is gone');
        return ok(json({ best: 'a', approve: true }));
      },
      judge: (phase, req) => {
        keep('judge', phase, req);
        if (phase === 'steer') {
          assert.equal(req.readOnly, true);
          assert.equal(arena.state.agents.find((x) => x.id === 'a')!.status, 'working', 'the agents have not stopped for it');
          assert.match(req.prompt, /## a \(id `a`\): working, solving[\s\S]*tool: Edit calc\.js/, 'the judge is shown what each agent is doing');
          assert.match(req.prompt, /`draft\.md` at `[^`]*draft\.md`/, 'and where the files it has written so far can be read');
          assert.match(req.prompt, /# What the user wrote to you now\s+hows it going/);
          order.push('judge answers');
          return ok('A is still on add; B is done. I asked B what it changed and told A to take sub too.\n\n```json\n' + JSON.stringify({
            tell: [
              { to: 'b', kind: 'ask', message: 'Which functions of calc.js have you changed, by name?' },
              { to: 'a', kind: 'do', message: 'Also fix sub in calc.js, and say which lines you changed.' },
              { to: 'nobody', kind: 'do', message: 'dropped' },
            ],
            stop: false,
          }) + '\n```');
        }
        return ok(json({ winner: 'merged-r1', reasons: 'ok' }));
      },
    }, seen),
  });
  const running = arena.run();
  await until(() => arena.state.agents.find((x) => x.id === 'a')!.activity === 'solving' && arena.state.candidates.some((c) => c.id === 'b' && c.status === 'ready'));
  const note = arena.say('hows it going', 'judge')!;
  assert.deepEqual(note.waiting, ['judge']);
  // The judge's answer, and B's (B has nothing to do), are in while A is still in its step.
  await until(() => arena.state.notes.length === 3 && arena.state.notes[1].replies !== undefined);
  assert.equal(arena.state.status, 'running');
  assert.equal(arena.state.agents.find((x) => x.id === 'a')!.activity, 'solving');
  assert.deepEqual(note.replies?.map((r) => [r.by, r.text]), [['judge', 'A is still on add; B is done. I asked B what it changed and told A to take sub too.']]);
  assert.equal(note.waiting, undefined);
  assert.deepEqual(arena.state.notes[2].waiting, ['a'], 'A owes its answer until its step ends');
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(order, ['judge answers', 'b answers', 'a ends its step', 'a answers']);
  assert.deepEqual(state.notes.map((n) => [n.to, n.via, n.about, n.ask === true, n.replies?.map((r) => `${r.by}: ${r.text}`), n.waiting]), [
    ['judge', undefined, undefined, false, ['judge: A is still on add; B is done. I asked B what it changed and told A to take sub too.'], undefined],
    ['b', 'judge', 1, true, ['b: Only add.'], undefined],
    ['a', 'judge', 1, false, ['a: Sub is fixed, line 2.'], undefined],
  ]);
  assert.deepEqual(seen.filter((x) => x.phase === 'note').map((x) => x.id), ['a'], 'only the agent whose work changes redoes its step; a question redoes nothing');
  assert.equal(seen.filter((x) => x.id === 'judge' && x.phase === 'note').length, 0);
  assert.deepEqual(state.candidates.filter((c) => c.kind === 'proposal').map((c) => [c.id, c.summary, c.test?.passed, c.changedFiles]), [['a', 'a redone', 2, ['calc.js', 'draft.md']], ['b', 'b first', 1, ['calc.js']]]);
  const review = (id: string): string => prompts.find((x) => x.id === id && x.phase === 'review')!.prompt;
  assert.match(review('a'), /# Messages from the user during this run[\s\S]*Also fix sub in calc\.js/, 'an instruction stays with the agent for the rest of the run');
  assert.doesNotMatch(review('b'), /Which functions/, 'a question does not');
  assert.equal(state.agents.find((x) => x.id === 'judge')!.status, 'done');
  assert.equal(arena.say('too late', 'judge'), undefined);
  await removeSandboxes(state.sandboxRoot);
});

test('a message to an agent is answered by it: at once when it has nothing to do, when its step ends otherwise; a run does not close before the answers are in', async () => {
  let arena!: Arena;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const answered: string[] = [];
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase === 'propose') {
          await gate;
          fix(req.cwd, 'add');
          return ok('a first');
        }
        if (phase === 'answer') {
          answered.push('a');
          assert.match(req.prompt, /^The user has written to you while the run is going\. Answer it now\./);
          if (/Fail this one/.test(req.prompt)) return { ok: false, text: '', error: 'the tool crashed' };
          return ok('a: add is done.');
        }
        if (phase === 'note') return ok('a first');
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add');
          return ok('b first');
        }
        assert.notEqual(phase, 'rework', 'a question does not rework a finished result');
        if (phase === 'answer') {
          answered.push('b');
          assert.match(req.prompt, /Your result for the task is finished, and this reached you after it\./);
          return ok((/everyone/.test(req.prompt) ? 'b: here.' : 'b: add, one line.') + '\n\n```json\n{"rework": false}\n```');
        }
        return ok(json({ best: 'a', approve: true }));
      },
    }),
  });
  const running = arena.run();
  await until(() => arena.state.candidates.some((c) => c.id === 'b' && c.status === 'ready'));
  const toB = arena.say('What did you change?', 'b')!;
  await until(() => toB.replies !== undefined);
  assert.deepEqual([toB.replies!.map((r) => r.text), arena.state.agents.find((x) => x.id === 'a')!.status], [['b: add, one line.'], 'working'], 'B answers while A is still working');
  const toAll = arena.say('Is everyone fine?')!;
  assert.deepEqual(toAll.waiting, ['a', 'b'], 'with no judge, each agent answers what is said to everyone');
  const failing = arena.say('Fail this one.', 'a')!;
  await until(() => toAll.replies?.length === 1);
  assert.deepEqual(toAll.waiting, ['a']);
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(toAll.replies!.map((r) => r.text).sort(), ['a: add is done.', 'b: here.']);
  assert.deepEqual([failing.replies![0].failed, failing.replies![0].text], [true, 'It could not answer: the tool crashed']);
  assert.equal(state.agents.find((x) => x.id === 'a')!.status, 'done', 'an answer that fails does not fail the agent');
  assert.ok(state.notes.every((n) => n.waiting === undefined), 'nothing is left unanswered when the run closes');
  await removeSandboxes(state.sandboxRoot);

  // A stop ends the wait: what could not be answered says so.
  let stopping!: Arena;
  stopping = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig({ ...base, agents: [base.agents[0]] }),
    agentFactory: factory({
      a: (_phase, req) => new Promise<TurnResult>((resolve) => req.signal?.addEventListener('abort', () => resolve({ ok: false, text: '', error: 'stopped' }))),
      judge: (phase) => {
        assert.equal(phase, 'steer');
        return ok('Stopping it.\n\n```json\n{"tell": [], "stop": true}\n```');
      },
    }),
  });
  const ending = stopping.run();
  await until(() => stopping.state.agents.find((x) => x.id === 'a')!.activity === 'solving');
  const asked = stopping.say('stop everything', 'judge')!;
  const stopped = await ending;
  assert.equal(stopped.status, 'stopped');
  assert.deepEqual([asked.replies![0].text, asked.did], ['Stopping it.', { stopped: true }]);
  await removeSandboxes(stopped.sandboxRoot);
});

test('a new task that asks the agents to talk something over becomes a discussion: nobody builds first', async () => {
  const phases: string[] = [];
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Have a discussion about how to make the calculator smaller.', interactive: true, config: resolveConfig({ ...base, ask: 'never' }),
    agentFactory: factory({
      a: (phase) => { phases.push('a ' + phase); return ok('Drop sub.\n\n```json\n{"done": true}\n```'); },
      b: (phase) => { phases.push('b ' + phase); return ok('Agreed.\n\n```json\n{"done": true}\n```'); },
      judge: (phase, req) => {
        phases.push('judge ' + phase);
        if (phase === 'intake') {
          assert.match(req.prompt, /set `"discussion": true`/);
          return ok('They are asked to talk.\n\n```json\n{"discussion": true, "questions": [{"question": "Dropped, since questions are off?", "why": "x"}]}\n```');
        }
        return ok('They agree.\n\n```json\n{"agreed": ["drop sub"], "open": [], "recommend": "Drop it.", "act": ""}\n```');
      },
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(state.kind, 'talk');
  assert.deepEqual(phases, ['judge intake', 'a discuss', 'b discuss', 'judge summary']);
  assert.deepEqual([state.candidates.length, state.talk!.map((m) => m.from), state.outcome?.agreed, state.pending], [0, ['a', 'b'], ['drop sub'], undefined]);
  await removeSandboxes(state.sandboxRoot);

  // One agent cannot have a discussion, and is not offered one.
  const alone = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Discuss it.', interactive: true, config: resolveConfig({ ...base, agents: [base.agents[0]] }),
    agentFactory: factory({
      a: (phase, req) => { if (phase === 'propose') fix(req.cwd, 'add'); return ok('done'); },
      judge: (phase, req) => {
        if (phase === 'intake') {
          assert.doesNotMatch(req.prompt, /"discussion"/);
          return ok('```json\n{"discussion": true, "questions": []}\n```');
        }
        return ok(json({ winner: 'a', reasons: 'ok' }));
      },
    }),
  }).run();
  assert.deepEqual([alone.status, alone.kind, alone.candidates.length], ['done', undefined, 1]);
  await removeSandboxes(alone.sandboxRoot);
});

test('in a shared folder, a job an agent leaves running ends with its turn', async (t) => {
  const ws = sharedRepo();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-shared-'));
  const why = await shareable(ws, root, 'working');
  if (why) {
    t.skip(why);
    return;
  }
  const dir = path.join(root, 'a');
  await createSandbox({ workspace: ws, dir, base: 'working', link: [], shared: true });
  const mark = String(70000 + Math.floor(Math.random() * 20000));
  const left = (): string => {
    try {
      return execFileSync('pgrep', ['-f', `^sleep ${mark}$`], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  // Detached from the turn in every way a shell can: a new session, no hang-up, its output elsewhere.
  const r = await runIn(dir, 'sh', ['-c', `setsid nohup sleep ${mark} >/dev/null 2>&1 & sleep 0.2; pgrep -f '^sleep ${mark}$' >/dev/null && echo running`]);
  assert.match(r.stdout, /running/);
  await sleep(300);
  assert.equal(left(), '', 'nothing of the turn is still running');
  await removeSandboxes(root);
});

test('an instruction that reaches an agent after its result is finished reworks that result, while the others are still on theirs', async () => {
  const order: string[] = [];
  let arena!: Arena;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig({ ...base, agents: [...base.agents, { id: 'c', type: 'custom', command: 'x' }] }),
    agentFactory: factory({
      // Still working the whole time.
      a: async (phase, req) => {
        if (phase === 'propose') {
          await gate;
          fix(req.cwd, 'add');
          return ok('a first');
        }
        if (phase === 'note') {
          fix(req.cwd, 'mul');
          return ok('a redone');
        }
        if (phase === 'answer') return ok('a: mul is in.');
        return ok(json({ best: 'a', approve: true }));
      },
      // Finished early with add only: it says its result has to change, and gets a turn to change it.
      b: async (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add');
          return ok('b first');
        }
        if (phase === 'answer') {
          assert.equal(req.readOnly, true);
          assert.match(req.prompt, /Your result for the task is finished, and this reached you after it\. Do not change it now\./);
          assert.match(req.prompt, /\{"rework": <true or false>\}/);
          order.push('b answers');
          return ok('Mul is still wrong in my result. I will fix it.\n\n```json\n{"rework": true}\n```');
        }
        if (phase === 'rework') {
          assert.equal(req.readOnly, false);
          assert.equal(req.resume, 'b-session');
          assert.match(req.prompt, /# The task[\s\S]*Fix add\.[\s\S]*# After you finished[\s\S]*Put by the judge, on the user's behalf: Also fix mul in calc\.js\./);
          assert.ok(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8').includes('a + b;\nexports.sub'), 'its earlier work is still there');
          fix(req.cwd, 'mul');
          order.push('b reworks');
          return ok('b reworked');
        }
        return ok(json({ best: 'a', approve: true }));
      },
      // Finished early with add and mul already: its result stands, and nothing is redone.
      c: async (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add', 'mul');
          return ok('c first');
        }
        if (phase === 'answer') {
          order.push('c answers');
          return ok('Mul is already fixed in my result.\n\n```json\n{"rework": false}\n```');
        }
        assert.notEqual(phase, 'rework', 'a result that already does what is asked is left alone');
        return ok(json({ best: 'a', approve: true }));
      },
      judge: (phase) => {
        if (phase === 'steer') return ok('Telling all three.\n\n```json\n' + JSON.stringify({ tell: [{ to: 'all', kind: 'do', message: 'Also fix mul in calc.js.' }], stop: false }) + '\n```');
        return ok(json({ winner: 'merged-r1', reasons: 'ok' }));
      },
    }),
  });
  const running = arena.run();
  const ready = (id: string): boolean => arena.state.candidates.some((x) => x.id === id && x.status === 'ready');
  await until(() => ready('b') && ready('c'));
  assert.ok(arena.say('mul too pls', 'judge'));
  // B's result is reworked and recorded again while A is still on its own.
  await until(() => arena.state.candidates.find((x) => x.id === 'b')!.summary === 'b reworked');
  assert.equal(arena.state.agents.find((x) => x.id === 'a')!.activity, 'solving');
  assert.equal(arena.state.phases.find((p) => p.name === 'propose')!.status, 'running');
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(order.filter((x) => x.startsWith('b')), ['b answers', 'b reworks']);
  assert.ok(order.includes('c answers'));
  assert.deepEqual(state.candidates.filter((x) => x.kind === 'proposal').map((x) => [x.id, x.summary, x.test?.passed]), [['a', 'a redone', 2], ['b', 'b reworked', 2], ['c', 'c first', 2]]);
  const told = state.notes[1];
  assert.deepEqual([told.to, told.via, [...told.seenBy].sort(), told.waiting], ['all', 'judge', ['a', 'b', 'c', 'judge'], undefined]);
  assert.deepEqual(told.replies!.filter((r) => r.by === 'b').map((r) => [r.text, r.auto === true]), [['Mul is still wrong in my result. I will fix it.', false], ['reworked its result for this.', true]]);
  assert.deepEqual(told.replies!.filter((r) => r.by === 'c').map((r) => r.text), ['Mul is already fixed in my result.']);
  await removeSandboxes(state.sandboxRoot);

  // Said to everyone, with a judge to answer it: a finished agent takes it in without being asked. A rework that fails leaves the result as it was.
  let second!: Arena;
  let open!: () => void;
  const hold = new Promise<void>((r) => (open = r));
  second = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig(base),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase === 'propose') {
          await hold;
          fix(req.cwd, 'add');
          return ok('a first');
        }
        if (phase === 'note') return ok('a first');
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req, call) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add');
          return ok('b first');
        }
        if (phase === 'rework') {
          assert.match(req.prompt, /# After you finished[\s\S]*- (Also sub|And break it)\./);
          if (call === 1) {
            fix(req.cwd, 'sub');
            return ok('b with sub');
          }
          fs.writeFileSync(path.join(req.cwd, 'calc.js'), 'broken');
          return { ok: false, text: '', error: 'the tool crashed' };
        }
        assert.notEqual(phase, 'answer', 'the judge answers what is said to everyone');
        return ok(json({ best: 'a', approve: true }));
      },
      judge: (phase) => (phase === 'steer' ? ok('Noted.\n\n```json\n{"tell": [], "stop": false}\n```') : ok(json({ winner: 'merged-r1', reasons: 'ok' }))),
    }),
  });
  const going = second.run();
  await until(() => second.state.candidates.some((x) => x.id === 'b' && x.status === 'ready'));
  const first = second.say('Also sub.')!;
  await until(() => second.state.candidates.find((x) => x.id === 'b')!.summary === 'b with sub');
  const bad = second.say('And break it.')!;
  await until(() => bad.replies?.some((r) => r.by === 'b') === true);
  open();
  const ended = await going;
  assert.equal(ended.status, 'done', ended.error);
  assert.deepEqual(first.replies!.map((r) => [r.by, r.text, r.auto === true]).sort(), [['b', 'reworked its result for this.', true], ['judge', 'Noted.', false]]);
  assert.deepEqual(bad.replies!.filter((r) => r.by === 'b').map((r) => [r.failed, r.text]), [[true, 'could not rework its result (the tool crashed); its earlier result stands.']]);
  const b = ended.candidates.find((x) => x.id === 'b')!;
  assert.deepEqual([b.status, b.summary, b.test?.passed, ended.agents.find((x) => x.id === 'b')!.status], ['ready', 'b with sub', 2, 'done'], 'the result recorded before the failed rework stands, and its files are put back');
  await removeSandboxes(ended.sandboxRoot);
});

test('an API key that cannot pay is set aside for the login, said once in the run\'s notes and in no agent\'s lane', async () => {
  const tool = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-cli-')), 'tool');
  fs.writeFileSync(tool, `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on('end', () => {
  const lines = process.env.ANTHROPIC_API_KEY
    ? [{ type: 'result', subtype: 'success', is_error: true, result: 'Credit balance is too low', session_id: 's' }]
    : [{ type: 'system', subtype: 'init', session_id: 's' }, { type: 'assistant', session_id: 's', message: { content: [{ type: 'text', text: 'Twenty-seven.' }] } },
       { type: 'result', subtype: 'success', is_error: false, result: 'Twenty-seven.', session_id: 's', total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 } }];
  process.stdout.write(lines.map((l) => JSON.stringify(l)).join('\\n') + '\\n');
});
`);
  fs.chmodSync(tool, 0o755);
  const had = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-test-with-no-credit';
  try {
    const lanes: string[] = [];
    const arena = new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'How many sheep?',
      config: resolveConfig({ mode: 'discuss', agents: [{ id: 'one', type: 'claude', command: tool }, { id: 'two', type: 'claude', command: tool }], judge: { id: 'judge', type: 'claude', command: tool }, limits: { retries: 0 }, discussion: 0, sandbox: { mode: 'copy' } }),
    });
    arena.on('event', (e: ArenaEvent) => {
      if (e.type === 'stream' && /ANTHROPIC_API_KEY/.test(e.item.text)) lanes.push(e.agentId);
    });
    const state = await arena.run();
    assert.deepEqual(state.candidates.filter((c) => c.kind === 'proposal').map((c) => [c.status, c.summary]), [['ready', 'Twenty-seven.'], ['ready', 'Twenty-seven.']], 'every agent got its turn on the login');
    assert.deepEqual(lanes, [], 'no agent\'s lane carries a line about the machine');
    assert.deepEqual(state.log.filter((l) => /ANTHROPIC_API_KEY/.test(l.text)).map((l) => [l.level, l.text]), [
      ['info', 'The API key set on this machine (ANTHROPIC_API_KEY) has no credit left, so Claude is using your claude.ai login instead. Nothing is wrong with the run.'],
    ]);
    await removeSandboxes(state.sandboxRoot);
  } finally {
    if (had === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = had;
  }
});
