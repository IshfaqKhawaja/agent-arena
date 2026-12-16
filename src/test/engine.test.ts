import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  Arena, agentFor, applyToWorkspace, autoRoster, forgetCodexProjects, removeSandboxes, resolveConfig, type Agent, type AgentConfig,
  type ArenaEvent, type Provider, type TurnRequest, type TurnResult,
} from '../engine';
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

type Phase = 'route' | 'intake' | 'triage' | 'propose' | 'review' | 'discuss' | 'plan' | 'merge' | 'vote' | 'judge' | 'note' | 'writeup';

function phaseOf(prompt: string): Phase {
  if (prompt.startsWith('The user sent this while you were working')) return 'note';
  if (prompt.startsWith('A change to this project is finished')) return 'writeup';
  if (prompt.includes('The user has sent a follow-up')) return 'route';
  if (prompt.includes('Decide whether a common')) return 'plan';
  if (prompt.includes('decide whether the user must be asked anything')) return 'intake';
  if (prompt.includes('You decide what the user is actually asked')) return 'triage';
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
      a: async (_phase, req, call) => {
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

const solo = { agents: [{ id: 'a', type: 'custom', command: 'x' }], test: { command: 'node check.js' }, limits: { retries: 0 }, writeup: false };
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

test('after the reviews the agents talk to each other until nobody has more to add, and the next steps are shown it', async () => {
  const ws = makeRepo();
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const heard: Record<string, string[]> = { a: [], b: [] };
  const said = (prompt: string): string => prompt.split('# What the others said')[1].split('# What to do')[0];
  const speak = (id: 'a' | 'b', req: TurnRequest, n: number): TurnResult => {
    heard[id].push(said(req.prompt));
    fs.writeFileSync(path.join(req.cwd, 'stray.txt'), 'talking must not leave files');
    if (id === 'a') return ok(n === 1 ? 'B, you are right that mul was wrong in mine.\n\n```json\n{"done": false, "best": "b"}\n```' : 'Nothing to add.\n\n```json\n{"done": true, "best": "b"}\n```');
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
        assert.equal(phase, 'judge');
        assert.match(req.prompt, /# What the agents said to each other after the reviews[\s\S]*A, does your sub handle negatives\?/);
        return ok(json({ winner: 'merged-r1', confidence: 0.9, reasons: 'all pass', risks: [], followups: [] }));
      },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  // Two rounds of the three allowed: in the second both said they were done.
  assert.deepEqual(state.phases.filter((p) => p.name === 'discuss').map((p) => [p.round, p.status, p.note]), [[1, 'done', '2 messages'], [2, 'done', '2 messages']]);
  assert.deepEqual(state.talk!.map((m) => [m.round, m.from, m.done]).sort(), [[1, 'a', false], [1, 'b', false], [2, 'a', true], [2, 'b', true]]);
  assert.equal(state.talk!.find((m) => m.from === 'a' && m.round === 1)!.text, 'B, you are right that mul was wrong in mine.', 'the JSON block is not part of what was said');
  // Round 1: each is handed the other's review, not its own, and without the JSON. Round 2: only what the other said since.
  assert.match(heard.a[0], /in their reviews[\s\S]*REVIEW-BY-B/);
  assert.doesNotMatch(heard.a[0], /REVIEW-BY-A|"best"/);
  assert.match(heard.a[1], /since you last spoke[\s\S]*A, does your sub handle negatives\?/);
  assert.doesNotMatch(heard.a[1], /REVIEW-BY-B|B, you are right/);
  assert.match(heard.b[1], /B, you are right that mul was wrong in mine\./);
  assert.ok(seen.filter((s) => s.phase === 'discuss').every((s) => s.readOnly && s.resume), 'talking is read-only and continues each agent\'s session');
  assert.equal(seen.filter((s) => s.phase === 'discuss').length, 4);
  // A changed mind is recorded: a now says it would build on b.
  assert.equal(state.reviews.find((r) => r.agentId === 'a')?.best, 'b');
  assert.equal(state.candidates.find((c) => c.id === 'merged-r1')?.test?.passed, 3);
  assert.throws(() => resolveConfig({ ...base, discussion: 9 }), /"discussion" must be a whole number from 0 to 5/);
  await removeSandboxes(state.sandboxRoot);
});
