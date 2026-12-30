import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  Arena, agentFor, applyToWorkspace, autoRoster, fileAt, forgetCodexProjects, isShared, removeSandboxes, resolveConfig, resultBranch, shareable,
  type Agent, type AgentConfig, type ArenaEvent, type Provider, type RunState, type TurnRequest, type TurnResult,
} from '../engine';
import { closeTogether, createSandbox, discardChanges, folderOf, hasChanges, markBase, openTogether, runIn, snapshot } from '../engine/sandbox';
import { createAgent } from '../engine/agents';
import { withoutCredit } from '../engine/arena';
import { refusal } from '../engine/agents/claude';
import { readClaudeOffers } from '../engine/detect';
import { sharedViewWorks } from '../engine/layers';
import { extractJson } from '../engine/json';
import { allRunRoots, carryOnCopies, moveRuns, projectRuns } from '../engine/store';
import { CLAUDE_NAMES, DEFAULT_ROUTING, chooseFor, limitReached, modelLimit, modelRefused, tiersFor } from '../engine/routing';
import { knownLimits, rememberLimit, resetOf } from '../engine/limits';
import { busyRoots, pruneCopies } from '../engine/prune';
import { calledSkills, installedSkills, withSkills } from '../engine/skills';
import { cardsOf, glance, markSeen, nudge, post, readChat, unheard } from '../engine/talkserver';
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

type Phase = 'consult' | 'hear' | 'rank' | 'watch' | 'peers' | 'steer' | 'followup' | 'answer' | 'rework' | 'route' | 'intake' | 'triage' | 'propose' | 'review' | 'discuss' | 'moderate' | 'summary' | 'plan' | 'merge' | 'vote' | 'judge' | 'note' | 'writeup';

function phaseOf(prompt: string): Phase {
  if (prompt.includes('you are called in to talk with them')) return 'consult';
  if (prompt.includes('Since you finished, they said this to you')) return 'hear';
  if (prompt.includes('is finished. Judge them: rank every candidate')) return 'rank';
  if (prompt.includes('It is your turn to look at')) return 'watch';
  if (prompt.includes('looked at what you were doing and said this to you')) return 'peers';
  if (prompt.includes('Their answers are in.')) return 'followup';
  if (prompt.includes('the user has written to you while the run is going')) return 'steer';
  if (prompt.includes('while the run is going. Answer it now.')) return 'answer';
  if (prompt.includes('# After you finished')) return 'rework';
  if (prompt.startsWith('The user sent this while you were working')) return 'note';
  if (prompt.startsWith('A change to this project is finished')) return 'writeup';
  if (prompt.includes('The user has sent a follow-up')) return 'route';
  if (prompt.includes('Decide whether a common')) return 'plan';
  if (/decide whether the user must be asked anything|First understand what is being asked\. Then say how you read it|Before they start, say how you read it/.test(prompt)) return 'intake';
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
  // Each builds its own and they compare: the tests of working together say so themselves.
  style: 'compete',
  test: { command: 'node check.js' },
  limits: { retries: 0 },
  lead: 'best',
  writeup: false,
  discussion: 0,
  // The agents' ranking at the end has tests of its own.
  peerVote: false,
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
  assert.throws(() => resolveConfig({ subagents: 'some' }), /"subagents" must be true or false/);
  assert.equal(resolveConfig(undefined).subagents, true, 'an agent may start subagents, as it can when you run it yourself');
  assert.equal(resolveConfig(undefined).limits.agentTimeoutSec, 0, 'a turn has no time limit by default');
  assert.equal(resolveConfig(undefined).liveTalk, true);
  assert.throws(() => resolveConfig({ watch: 'judge' }), /"watch" must be "off" or "peers"/);
  assert.throws(() => resolveConfig({ watch: 'peers', watchEverySec: 0 }), /"watchEverySec" must be/);
  assert.deepEqual([resolveConfig(undefined).watch, resolveConfig(undefined).watchEverySec, resolveConfig(undefined).routing.watch], ['peers', 180, 'cheap']);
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

test('a message to the judge while it waits on its questions is the answer to them', async () => {
  const prompts: Record<string, string> = {};
  const seen: { id: string; phase: Phase; readOnly: boolean }[] = [];
  let arena!: Arena;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix it.', interactive: true,
    config: resolveConfig({ ...base, ask: 'start' }),
    agentFactory: factory({
      a: (phase, req) => {
        prompts['a:' + phase] = req.prompt;
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(json({ best: 'a', approve: true }));
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'mul');
        return ok(json({ best: 'a', approve: true }));
      },
      judge: (phase) => ok(json(phase === 'intake' ? { questions: [{ question: 'Who reviews it?' }, { question: 'Which files may change?' }] } : { winner: 'a' })),
    }, seen),
  });
  let said = false;
  arena.on('event', (e: ArenaEvent) => {
    if (e.type !== 'state' || !e.state.pending || said) return;
    said = true;
    setImmediate(() => arena.say('Only me for now. Change math.js only.'));
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(state.clarifications, [{ question: 'Who reviews it? / Which files may change?', answer: 'Only me for now. Change math.js only.', by: 'user' }]);
  const note = state.notes[0];
  assert.deepEqual([note.answered, note.waiting, state.notes.length], [true, undefined, 1], 'nobody owes a reply to an answer');
  assert.ok(!seen.some((s) => s.id === 'judge' && s.phase !== 'intake' && /Only me for now/.test(prompts['judge:' + s.phase] ?? '')));
  assert.match(prompts['a:propose'], /Who reviews it\? \/ Which files may change\?\n  The user: Only me for now/);
  assert.equal((prompts['a:propose'].match(/Only me for now/g) || []).length, 1, 'given as the answer, not again as an instruction');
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
  // As a Codex from before it had an app server: it does not know the command and ends.
  fs.writeFileSync(file, `#!/usr/bin/env node\nif (process.argv[2] === 'app-server') process.exit(2);\nprocess.stdin.resume();\nprocess.stdin.once('data', () => { process.stdout.write(${JSON.stringify(out + '\n')}); });\n`);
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
      { type: 'system', subtype: 'init', session_id: 's1', apiKeySource: 'none' },
      { type: 'assistant', session_id: 's1', message: { content: [{ type: 'thinking', thinking: 'Nine are left, so 27.', signature: 'x' }, { type: 'thinking', thinking: '' }] } },
      { type: 'assistant', session_id: 's1', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'assistant', session_id: 's1', message: { content: [{ type: 'text', text: '27' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '27', session_id: 's1', total_cost_usd: 0.01, usage: { input_tokens: 3, output_tokens: 2 } },
    ]),
  });
  assert.deepEqual([claude.result.ok, claude.result.text, claude.result.sessionId], [true, '27', 's1']);
  assert.deepEqual([claude.result.usage?.costUsd, claude.result.usage?.planUsd], [0.01, 0.01], 'on the login the figure is an estimate, not a charge');
  // The same turn on an API key, and on a login routed somewhere that is paid for: both are real charges.
  const paid = (source: string, env: Record<string, string | null>): Promise<{ result: TurnResult; items: string[] }> => turn({
    id: 'c', type: 'claude', env,
    command: fakeCli([
      { type: 'system', subtype: 'init', session_id: 's2', apiKeySource: source },
      { type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's2', total_cost_usd: 0.02, usage: { input_tokens: 1, output_tokens: 1 } },
    ]),
  });
  const keyed = await paid('ANTHROPIC_API_KEY', { ANTHROPIC_API_KEY: 'k' });
  assert.deepEqual([keyed.result.usage?.costUsd, keyed.result.usage?.planUsd], [0.02, 0]);
  const routed = await paid('none', { ANTHROPIC_API_KEY: null, CLAUDE_CODE_USE_BEDROCK: '1' });
  assert.deepEqual([routed.result.usage?.costUsd, routed.result.usage?.planUsd], [0.02, 0]);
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

test('a turn in a resumed session counts only what it used, not the session\'s earlier turns', async () => {
  const scratch = runsDir();
  const turn = (config: AgentConfig, before?: TurnRequest['before']): Promise<TurnResult> => createAgent(config).run({
    prompt: 'hello', cwd: scratch, readOnly: true, timeoutMs: 20000, signal: new AbortController().signal, workspace: scratch, scratchDir: scratch,
    onEvent: () => {}, resume: before ? 's' : undefined, before,
  });
  // Claude Code gives the session's cost so far: 0.50 after this turn, of which 0.40 was the turns before.
  const claudeCli = fakeCli([
    { type: 'system', subtype: 'init', session_id: 's', apiKeySource: 'none' },
    { type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's', total_cost_usd: 0.5, usage: { input_tokens: 7, output_tokens: 3 } },
  ]);
  const claude = await turn({ id: 'c', type: 'claude', env: { ANTHROPIC_API_KEY: null }, command: claudeCli }, { costUsd: 0.4 });
  assert.deepEqual([claude.usage?.costUsd?.toFixed(2), claude.usage?.planUsd?.toFixed(2), claude.usage?.inputTokens, claude.totals?.costUsd], ['0.10', '0.10', 7, 0.5]);
  const first = await turn({ id: 'c', type: 'claude', env: { ANTHROPIC_API_KEY: null }, command: claudeCli });
  assert.equal(first.usage?.costUsd, 0.5, 'a new session counts everything');
  // Codex gives the thread's tokens so far.
  const codexCli = fakeCli([
    { type: 'thread.started', thread_id: 's' },
    { type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'ok' } },
    { type: 'turn.completed', usage: { input_tokens: 61507, output_tokens: 386 } },
  ]);
  const codex = await turn({ id: 'x', type: 'codex', command: codexCli }, { inputTokens: 37421, outputTokens: 381 });
  assert.deepEqual([codex.usage?.inputTokens, codex.usage?.outputTokens, codex.totals], [24086, 5, { inputTokens: 61507, outputTokens: 386 }]);
});

test('each step is recorded with what it used, and a resumed session is told what it had reported before', async () => {
  const befores: string[] = [];
  let total = 0;
  const agentScript = (phase: Phase, req: TurnRequest): TurnResult => {
    befores.push(`${phase} ${req.before?.costUsd ?? '-'}`);
    if (phase === 'propose') fix(req.cwd, 'add', 'sub', 'mul');
    total += 1;
    const r = phase === 'review' ? ok(json({ best: 'a' })) : ok('done');
    return { ...r, usage: { costUsd: 1, inputTokens: 10, outputTokens: 1, turns: 1 }, totals: { costUsd: total } };
  };
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, agents: [base.agents[0]], judge: null }),
    agentFactory: factory({ a: (phase, req) => agentScript(phase, req) }),
  }).run();
  assert.equal(state.status, 'done');
  assert.deepEqual(befores, ['propose -'], 'a single agent has one turn');
  assert.deepEqual(state.steps?.map((s) => [s.agent, s.job, s.resumed, s.usage.costUsd]), [['a', 'propose', false, 1]]);
  assert.deepEqual(state.sessionTotals, { 'a-session': { costUsd: 1 } });
  await removeSandboxes(state.sandboxRoot);

  // Two agents: the review resumes the session the proposal started, and is told its total so far.
  befores.length = 0;
  total = 0;
  const two = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, maxRounds: 0, judge: null }),
    agentFactory: factory({ a: (phase, req) => agentScript(phase, req), b: (phase, req) => agentScript(phase, req) }),
  }).run();
  assert.equal(two.status, 'done');
  const a = two.steps!.filter((s) => s.agent === 'a');
  assert.deepEqual(a.map((s) => [s.job, s.resumed]), [['propose', false], ['review', true]]);
  assert.ok(befores.filter((b) => b.startsWith('review')).every((b) => b !== 'review -'), `each review gets its session's total: ${befores.join(', ')}`);
  await removeSandboxes(two.sandboxRoot);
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

test('the judge is not asked to plan when every review chose the same base and named ideas to add; it is asked otherwise', async () => {
  const run = async (best: string, prompt = 'Fix the calculator.') => {
    const asked: Phase[] = [];
    const state = await new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt, config: resolveConfig({ ...base, lead: 'auto' }),
      agentFactory: factory({
        a: (phase, req) => {
          if (phase === 'propose') fix(req.cwd, 'add', 'sub');
          if (phase === 'merge') fix(req.cwd, 'mul');
          return ok(phase === 'propose' || phase === 'merge' ? 'report a' : json({ best, adopt: ['the mul fix from b'], approve: true }));
        },
        b: (phase, req) => {
          if (phase === 'propose') fix(req.cwd, 'mul');
          if (phase === 'merge') fix(req.cwd, 'add', 'sub');
          return ok(phase === 'propose' || phase === 'merge' ? 'report b' : json({ best, adopt: [], approve: true }));
        },
        judge: (phase) => {
          asked.push(phase);
          return ok(json(phase === 'plan' ? { merge: true, lead: 'b', why: 'the judge chose' } : { winner: 'merged-r1', reasons: 'passes everything' }));
        },
      }),
    }).run();
    assert.equal(state.status, 'done', state.error);
    await removeSandboxes(state.sandboxRoot);
    return { state, asked };
  };

  const agreed = await run('a');
  assert.ok(!agreed.asked.includes('plan'), 'the judge is not asked what the reviews already settled');
  assert.deepEqual([agreed.state.plan?.merge, agreed.state.plan?.lead], [true, 'a']);
  const plan = agreed.state.phases.find((p) => p.name === 'plan');
  assert.equal(plan?.status, 'skipped');
  assert.match(plan?.note ?? '', /every review chose a/);
  assert.equal(agreed.state.candidates.find((c) => c.id === 'merged-r1')?.author, 'a');

  // Both chose b, which passes fewer tests than a: that is for the judge to weigh.
  const fewer = await run('b');
  assert.ok(fewer.asked.includes('plan'));
  assert.equal(fewer.state.plan?.lead, 'b');
});

test('with grace, a slow agent is stopped once another result passes every test and the time given is up; the run goes on without it', async () => {
  const floor = Arena.graceFloorMs;
  Arena.graceFloorMs = 300;
  try {
    let stopped = false;
    const asked: string[] = [];
    const started = Date.now();
    const state = await new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, grace: 1 }),
      agentFactory: factory({
        a: (phase, req) => {
          asked.push(`a ${phase}`);
          if (phase === 'propose') fix(req.cwd, 'add', 'sub', 'mul');
          return ok('report a');
        },
        b: (phase, req) => {
          asked.push(`b ${phase}`);
          // Still at work long after a is done: it ends only when it is stopped.
          return new Promise<TurnResult>((resolve) => {
            const t = setTimeout(() => resolve(ok('report b, much later')), 30_000);
            req.signal.addEventListener('abort', () => {
              clearTimeout(t);
              stopped = true;
              resolve({ ok: false, text: '', error: 'stopped' });
            }, { once: true });
          });
        },
        judge: () => ok(json({ winner: 'a', reasons: 'the only result' })),
      }),
    }).run();
    assert.equal(state.status, 'done', state.error);
    assert.ok(stopped, 'b was stopped');
    assert.ok(Date.now() - started < 10_000, 'nobody waited for b to finish');
    const b = state.candidates.find((c) => c.id === 'b')!;
    assert.equal(b.status, 'failed');
    assert.match(b.error ?? '', /^stopped: another result passed every test/);
    assert.notEqual(state.agents.find((x) => x.id === 'b')?.status, 'failed', 'b is not shown as broken: it was not waited for');
    assert.deepEqual(asked, ['a propose', 'b propose'], 'b reviews nothing and nobody reviews it');
    assert.equal(state.verdict?.winner, 'a');
    assert.equal(state.candidates.find((c) => c.id === 'a')?.test?.passed, 3);
    assert.match(state.phases.find((p) => p.name === 'propose')?.note ?? '', /not waited for: b/);
    assert.match(state.phases.find((p) => p.name === 'test')?.note ?? '', /a tested while the others were still working/);
    await removeSandboxes(state.sandboxRoot);

    // Without grace, or when the first result does not pass everything, every agent is waited for.
    for (const config of [resolveConfig(base), resolveConfig({ ...base, grace: 1 })]) {
      const full = config.grace === 0;
      const late = await new Arena({
        workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config,
        agentFactory: factory({
          a: (phase, req) => {
            if (phase === 'propose') fix(req.cwd, ...(full ? ['add', 'sub', 'mul'] as const : ['add'] as const));
            return ok(phase === 'propose' ? 'report a' : json({ best: 'b', approve: true }));
          },
          b: async (phase, req) => {
            if (phase === 'propose') {
              await new Promise((r) => setTimeout(r, 900));
              fix(req.cwd, 'add', 'sub', 'mul');
            }
            return ok(phase === 'propose' ? 'report b' : json({ best: 'b', approve: true }));
          },
          judge: () => ok(json({ winner: 'b', reasons: 'b is complete' })),
        }),
      }).run();
      assert.equal(late.status, 'done', late.error);
      assert.equal(late.candidates.find((c) => c.id === 'b')?.status, 'ready', `b is waited for (grace ${config.grace})`);
      assert.equal(late.verdict?.winner, 'b');
      await removeSandboxes(late.sandboxRoot);
    }
  } finally {
    Arena.graceFloorMs = floor;
  }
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
  const roster = autoRoster({ providers: [claudeTool], unsupported: [] });
  assert.equal(roster.agents[0].model, '', 'an agent runs as you run it yourself: on the model set in the tool');
  assert.equal(roster.judge?.model, 'auto', 'the judge picks a model for each of its steps');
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
    fs.writeFileSync(file, `#!/usr/bin/env node\nif (process.argv[2] === 'app-server') process.exit(2);\nprocess.stdin.resume();\nprocess.stdin.once('data', () => { process.stdout.write(${reply} + '\\n'); });\n`);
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

  // One agent per seat: the tools that start helpers are denied unless the seat may use them.
  // A read-only turn keeps the session's tools (taking some away would throw away its prompt cache).
  assert.match(await run(claude), /--disallowedTools Agent,Task,Workflow( |$)/);
  assert.doesNotMatch(await run({ ...claude, subagents: true }), /--disallowedTools/);
  // Restricted access only allows the reading tools, which keeps the tool list and the cache as they are.
  assert.match(await run({ ...claude, access: 'restricted' }), /--allowedTools Bash,Read,Glob,Grep,WebFetch,WebSearch --disallowedTools Agent,Task,Workflow( |$)/);

  const codex: AgentConfig = { id: 'x', type: 'codex', command: echo('codex'), model: 'auto' };
  assert.match(await run(codex), /-c features\.multi_agent=false/);
  assert.doesNotMatch(await run({ ...codex, subagents: true }), /multi_agent/);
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
      assert.equal(sh(req.cwd, 'git', 'count-objects', '-v').match(/^count: (\d+)/m)?.[1], '4', 'only the new commit, its tree, notes.txt and the commit the start branch holds are stored in the copy');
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

test('a follow-up the user sends to one agent, to everyone or to the judge goes there', async () => {
  const run = async (to: string) => {
    const seen: { id: string; phase: Phase; readOnly: boolean }[] = [];
    const prompts: string[] = [];
    const solve = (phase: Phase, req: TurnRequest) => {
      if (phase === 'propose') {
        fix(req.cwd, 'add', 'sub', 'mul');
        return ok('## Approach\nfixed');
      }
      return ok(json({ best: 'a', approve: true }));
    };
    const arena = new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Now fix mul too.', parent: 'earlier-run', context: EARLIER, to,
      config: resolveConfig({ ...base, maxRounds: 0 }),
      agentFactory: factory({
        a: solve, b: solve,
        judge: (phase, req) => {
          prompts.push(req.prompt);
          if (phase === 'route') return ok('It is in math.js.\n\n```json\n{"handle": "answer", "why": "a question"}\n```');
          return ok(json({ winner: 'b', confidence: 0.8, reasons: 'fine', risks: [], followups: [] }));
        },
      }, seen),
    });
    return { state: await arena.run(), seen, prompts };
  };

  const one = await run('b');
  assert.equal(one.state.status, 'done', one.state.error);
  assert.deepEqual(one.state.route, { handle: 'one', agent: 'b', why: '', by: 'user' });
  assert.deepEqual(one.seen.map((s) => `${s.id}:${s.phase}`), ['judge:route', 'b:propose', 'judge:judge'], 'the judge only says whether it is something to build or something to do');
  assert.deepEqual(fs.readdirSync(one.state.sandboxRoot).sort(), ['b', 'judge'], 'the agent left out got no copy');
  assert.deepEqual(one.state.agents.filter((a) => a.skipped).map((a) => a.id), ['a']);
  await removeSandboxes(one.state.sandboxRoot);

  const all = await run('all');
  assert.equal(all.state.status, 'done', all.state.error);
  assert.deepEqual(all.state.route, { handle: 'all', why: '', by: 'user' });
  assert.ok(!all.seen.some((s) => s.phase === 'route'));
  assert.deepEqual(all.seen.filter((s) => s.phase === 'propose').map((s) => s.id).sort(), ['a', 'b']);
  await removeSandboxes(all.state.sandboxRoot);

  const judge = await run('judge');
  assert.equal(judge.state.status, 'done', judge.state.error);
  assert.deepEqual(judge.seen.map((s) => `${s.id}:${s.phase}`), ['judge:route']);
  assert.match(judge.prompts[0], /The user sent this follow-up to you, the judge, by name/);
  assert.equal(judge.state.reply?.text, 'It is in math.js.');
  await removeSandboxes(judge.state.sandboxRoot);

  const unknown = await run('someone-gone');
  assert.equal(unknown.seen[0].phase, 'route', 'an id not in the run leaves it to the judge');
  assert.doesNotMatch(unknown.prompts[0], /by name/);
  await removeSandboxes(unknown.state.sandboxRoot);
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
  assert.ok(fs.existsSync(path.join(state.sandboxRoot, 'team')), 'with nothing to carry on in, they read in one copy of the project');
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
    config: resolveConfig({ style: 'compete', agents: [seat('a'), seat('b')], judge: null, test: { command: 'node check.js' }, limits: { retries: 0 }, lead: 'best', writeup: false, discussion: 0, maxRounds: 1 }),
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
          assert.match(req.prompt, /add `"only_talk": true` to the JSON block/);
          return ok('They are asked to talk.\n\n```json\n{"only_talk": true, "questions": [{"question": "Dropped, since questions are off?", "why": "x"}]}\n```');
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
process.stdin.once('data', () => {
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
      config: resolveConfig({ style: 'compete', mode: 'discuss', agents: [{ id: 'one', type: 'claude', command: tool }, { id: 'two', type: 'claude', command: tool }], judge: { id: 'judge', type: 'claude', command: tool }, limits: { retries: 0 }, discussion: 0, sandbox: { mode: 'copy' } }),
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

test('Claude takes a message while a turn is running: its input stays open until the reply is in', async () => {
  const scratch = runsDir();
  const tool = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-cli-')), 'tool');
  // A stand-in that starts a command on the prompt, and finishes once a second message has reached it.
  fs.writeFileSync(tool, `#!/usr/bin/env node
let n = 0, rest = '';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const text = (t) => out({ type: 'assistant', session_id: 's', message: { content: [{ type: 'text', text: t }] } });
process.stdin.on('data', (d) => {
  rest += d;
  for (let i; (i = rest.indexOf('\\n')) >= 0; ) {
    const said = JSON.parse(rest.slice(0, i)).message.content;
    rest = rest.slice(i + 1);
    if (++n === 1) {
      out({ type: 'system', subtype: 'init', session_id: 's', apiKeySource: 'none' });
      text('got: ' + said);
      out({ type: 'assistant', session_id: 's', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 60' } }] } });
    } else {
      text('@answer ' + /number (\\d+)/.exec(said)[1] + '\\nRead it: ' + said.split('\\n')[2]);
      text('All done.');
      out({ type: 'result', subtype: 'success', is_error: false, result: 'All done.', session_id: 's', total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`);
  fs.chmodSync(tool, 0o755);
  const items: string[] = [];
  let put!: (text: string) => boolean;
  let taken: boolean | undefined;
  const result = await createAgent({ id: 'c', type: 'claude', command: tool, env: { ANTHROPIC_API_KEY: null } }).run({
    prompt: 'hello', cwd: scratch, readOnly: false, timeoutMs: 20000, signal: new AbortController().signal, workspace: scratch, scratchDir: scratch,
    onEvent: (i) => void items.push(`${i.kind}:${i.text}`),
    live: (f) => {
      put = f;
      setTimeout(() => (taken = f('[A message for you while you work, number 7. From the user.]\n\nAlso fix sub.\n\nThis is part of your task.')), 40);
    },
  });
  assert.deepEqual([result.ok, result.text, result.sessionId, taken], [true, 'All done.', 's', true]);
  assert.deepEqual(items, ['text:got: hello', 'tool:Bash sleep 60', 'text:@answer 7\nRead it: Also fix sub.', 'text:All done.']);
  assert.equal(put('too late'), false, 'once the reply is in, nothing more is handed over');
});

test('an agent inside a step is handed a message there and answers before the step ends; the judge sees the answers and runs an exchange between the agents', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const order: string[] = [];
  let arena!: Arena;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const handed: string[] = [];
  const says = ['My view: 1000 ms, twice the slowest request.', 'Fine, 800 ms: b is right about the retries.', 'I will write 800.', 'Tabs it is.'];
  const reviews: string[] = [];
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig(base),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase === 'propose') {
          let open = true;
          // Its tool takes a message while it works: it answers in a message of its own and goes on.
          req.live!((text) => {
            if (!open) return false;
            handed.push(text);
            const id = /number (\d+)/.exec(text)![1];
            const mine = says[handed.length - 1];
            setTimeout(() => {
              order.push(`a answers inside its step: ${mine}`);
              req.onEvent({ t: Date.now(), kind: 'text', text: `@answer ${id}\n${mine}` });
            }, 5);
            return true;
          });
          await gate;
          open = false;
          fix(req.cwd, 'add');
          order.push('a ends its step');
          return ok('a first');
        }
        if (phase === 'review') reviews.push(req.prompt);
        assert.ok(phase !== 'answer' && phase !== 'note', `a was reached inside its step, so it gets no ${phase} turn afterwards`);
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add');
          return ok('b first');
        }
        if (phase === 'answer') {
          order.push('b answers');
          return ok('800 ms: retries double the wait.');
        }
        return ok(json({ best: 'a', approve: true }));
      },
      judge: (phase, req, call) => {
        const tell = (text: string, list: unknown[], followUp: boolean): TurnResult => ok(`${text}\n\n\`\`\`json\n${JSON.stringify({ tell: list, followUp, stop: false })}\n\`\`\``);
        if (phase === 'steer' && call === 1) {
          assert.match(req.prompt, /## a \(id `a`\): working, solving\s+A message reaches it inside the step it is on/, 'the judge is told who can be reached inside a step');
          order.push('judge answers');
          return tell('They have not talked yet. I asked each for its number.', [
            { to: 'a', kind: 'ask', message: 'Which timeout do you propose, and why?' },
            { to: 'b', kind: 'ask', message: 'Which timeout do you propose, and why?' },
          ], true);
        }
        if (phase === 'followup' && call === 1) {
          assert.equal(arena.state.agents.find((x) => x.id === 'a')!.activity, 'solving', 'the exchange goes on while a works');
          assert.match(req.prompt, /# What the user wrote to you\s+did they discuss/);
          assert.match(req.prompt, /# What you have told the user about it so far\s+They have not talked yet\./);
          assert.match(req.prompt, /You asked a: Which timeout[^\n]*\n  - a answered: My view: 1000 ms/);
          assert.match(req.prompt, /You asked b: Which timeout[^\n]*\n  - b answered: 800 ms: retries double the wait\./);
          order.push('judge reads the answers');
          return tell('They differ: a says 1000, b says 800. I gave a what b said.', [{ to: 'a', kind: 'ask', message: 'b proposes 800 ms because retries double the wait. Do you agree?' }], true);
        }
        if (phase === 'followup' && call === 2) {
          assert.match(req.prompt, /You asked a: b proposes 800 ms[^\n]*\n  - a answered: Fine, 800 ms/);
          assert.match(req.prompt, /They differ: a says 1000, b says 800\./, 'and what it told the user before');
          order.push('judge settles it');
          return tell('Settled: both take 800 ms.', [{ to: 'a', kind: 'do', message: 'Use 800 ms.' }], false);
        }
        if (phase === 'steer') return tell('Noted.', [], false);
        assert.ok(phase !== 'followup', 'no more rounds once the judge left followUp false');
        return ok(json({ winner: 'merged-r1', reasons: 'ok' }));
      },
    }, seen),
  });
  const running = arena.run();
  await until(() => arena.state.agents.find((x) => x.id === 'a')!.activity === 'solving' && arena.state.candidates.some((c) => c.id === 'b' && c.status === 'ready'));
  const note = arena.say('did they discuss? make them agree on one number', 'judge')!;
  // Three answers from the judge, and a's word on the instruction, all while a is still in its step.
  await until(() => (note.replies?.length ?? 0) === 3 && arena.state.notes.length === 5 && arena.state.notes[4].replies !== undefined);
  assert.equal(arena.state.agents.find((x) => x.id === 'a')!.activity, 'solving');
  assert.deepEqual(note.replies!.map((r) => [r.by, r.text]), [
    ['judge', 'They have not talked yet. I asked each for its number.'],
    ['judge', 'They differ: a says 1000, b says 800. I gave a what b said.'],
    ['judge', 'Settled: both take 800 ms.'],
  ]);
  assert.deepEqual(arena.state.notes.slice(1).map((n) => [n.to, n.about, n.ask === true, n.replies?.map((r) => r.text), n.waiting, n.handed]), [
    ['a', 1, true, ['My view: 1000 ms, twice the slowest request.'], undefined, undefined],
    ['b', 1, true, ['800 ms: retries double the wait.'], undefined, undefined],
    ['a', 1, true, ['Fine, 800 ms: b is right about the retries.'], undefined, undefined],
    ['a', 1, false, ['I will write 800.'], undefined, undefined],
  ]);
  assert.match(handed[0], /^\[A message for you while you work, number 2\. From judge, the judge of this run, on the user's behalf\.\]\s+Which timeout do you propose[\s\S]*This is a question\.[\s\S]*begins with the line `@answer 2`/);
  assert.match(handed[2], /number 5\.[\s\S]*Use 800 ms\.[\s\S]*This is part of your task from now on/);
  assert.ok(arena.state.notes[4].seenBy.includes('a'), 'an instruction it answered inside its step has been given');
  // What is said to everyone reaches it inside the step too; the judge answers, and its own word is shown as well.
  const all = arena.say('Use tabs.')!;
  await until(() => (all.replies?.length ?? 0) === 2);
  assert.deepEqual(all.replies!.map((r) => [r.by, r.text]).sort(), [['a', 'Tabs it is.'], ['judge', 'Noted.']]);
  assert.match(handed[3], /From the user\.\]\s+Use tabs\./);
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  // The two agents answer the first round in either order.
  assert.deepEqual([order[0], ...order.slice(1, 3).sort(), ...order.slice(3, 8)], [
    'judge answers', 'a answers inside its step: My view: 1000 ms, twice the slowest request.', 'b answers', 'judge reads the answers',
    'a answers inside its step: Fine, 800 ms: b is right about the retries.', 'judge settles it', 'a answers inside its step: I will write 800.', 'a answers inside its step: Tabs it is.',
  ]);
  assert.deepEqual(seen.filter((x) => x.id === 'a' && (x.phase === 'answer' || x.phase === 'note')), [], 'nothing is given to a a second time');
  assert.deepEqual(seen.filter((x) => x.id === 'judge').map((x) => x.phase).slice(0, 4), ['steer', 'followup', 'followup', 'steer']);
  assert.match(reviews[0], /# Messages from the user during this run[\s\S]*Use 800 ms\.[\s\S]*Use tabs\./, 'the instructions stay with a for the rest of the run');
  assert.doesNotMatch(reviews[0], /Which timeout do you propose/, 'a question does not');
  await removeSandboxes(state.sandboxRoot);
});

test('a message handed to an agent that does not answer it inside its step reaches it when the step ends, as before', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  let arena!: Arena;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let handed = 0;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase === 'propose') {
          // Its tool takes the message, and the agent is inside a long command until the step is over.
          req.live!(() => {
            handed++;
            return true;
          });
          await gate;
          fix(req.cwd, 'add');
          return ok('a first');
        }
        if (phase === 'note') {
          assert.match(req.prompt, /Also fix sub\./);
          fix(req.cwd, 'sub');
          return ok('a with sub');
        }
        if (phase === 'answer') return ok('Sub is fixed too.');
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(phase === 'propose' ? 'b first' : json({ best: 'a', approve: true }));
      },
    }, seen),
  });
  const running = arena.run();
  await until(() => arena.state.agents.find((x) => x.id === 'a')!.activity === 'solving');
  const note = arena.say('Also fix sub.', 'a')!;
  await until(() => handed === 1);
  assert.deepEqual([note.handed, note.waiting, note.seenBy], [['a'], ['a'], ['a']]);
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.equal(handed, 1, 'it is not handed over a second time once the end of the step has given it');
  assert.deepEqual(seen.filter((x) => x.id === 'a').map((x) => x.phase).slice(0, 3), ['propose', 'note', 'answer']);
  assert.deepEqual([note.handed, note.waiting, note.replies?.map((r) => r.text)], [undefined, undefined, ['Sub is fixed too.']]);
  assert.deepEqual(state.candidates.filter((c) => c.id === 'a').map((c) => [c.summary, c.test?.passed]), [['a with sub', 2]]);
  await removeSandboxes(state.sandboxRoot);
});

const watching = { ...base, judge: null, watch: 'peers', watchEverySec: 0.03 };
const nothingOff = (): TurnResult => ok('Looked at its last steps.\n\n' + json({ off: false, comment: '' }));

test('with watch on, an agent at work is looked at by another: a remark reaches it inside its step, it answers and goes on, and the one who looked keeps its own lane', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const looks: TurnRequest[] = [];
  const handed: string[] = [];
  const stream: { agentId: string; kind: string; text: string; from?: string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig(watching),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase === 'watch') return nothingOff();
        if (phase === 'propose') {
          let open = true;
          req.live!((text) => {
            if (!open) return false;
            handed.push(text);
            const id = /number (\d+)/.exec(text)![1];
            setTimeout(() => req.onEvent({ t: Date.now(), kind: 'text', text: `@peer ${id}\nRight: sub is not part of this. Back to add.` }), 5);
            return true;
          });
          req.onEvent({ t: Date.now(), kind: 'thinking', text: 'The task says add, but sub looks wrong too. I will rewrite sub first.' });
          req.onEvent({ t: Date.now(), kind: 'tool', text: 'Edit calc.js' });
          fix(req.cwd, 'sub');
          await gate;
          open = false;
          fix(req.cwd, 'add');
          return ok('a first');
        }
        assert.ok(phase !== 'peers', 'what it answered inside its step is not put to it again');
        return ok(json({ best: 'a', approve: true }));
      },
      b: async (phase, req) => {
        if (phase === 'watch') {
          looks.push(req);
          return looks.length === 1 ? ok('It is rewriting sub.\n\n' + json({ off: true, comment: 'a, the task is add. You are rewriting sub, which nobody asked for.' })) : nothingOff();
        }
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(phase === 'propose' ? 'b first' : json({ best: 'a', approve: true }));
      },
    }, seen),
  });
  arena.on('event', (e: ArenaEvent) => {
    if (e.type === 'stream') stream.push({ agentId: e.agentId, kind: e.item.kind, text: e.item.text, from: e.item.from });
  });
  const running = arena.run();
  // The remark, a's answer inside its step, and a second look that reads that answer: all while a is still solving.
  await until(() => looks.length >= 2);
  assert.equal(arena.state.agents.find((x) => x.id === 'a')!.activity, 'solving');
  assert.deepEqual(arena.state.watch!.map((r) => [r.from, r.to, r.text, r.status, r.reply]), [
    ['b', 'a', 'a, the task is add. You are rewriting sub, which nobody asked for.', 'answered', 'Right: sub is not part of this. Back to add.'],
  ]);
  const first = looks[0].prompt;
  assert.match(first, /^You are b\. You and a are each working on the task below, on your own\./);
  assert.match(first, /# The task\s+Fix add\./);
  assert.match(first, /- thought: The task says add, but sub looks wrong too\. I will rewrite sub first\.\n- ran: Edit calc\.js/, 'the one who looks is shown the other\'s thinking and commands');
  assert.match(first, /# Files a has changed so far[\s\S]*- `calc\.js` at `[^`]*[\\/]a[\\/]calc\.js`/, 'and where to read its files');
  assert.doesNotMatch(first, /What was said to it in earlier looks/);
  assert.match(looks[1].prompt, /# What was said to it in earlier looks\s+- b \(you\) said: a, the task is add\.[^\n]*\n  - a answered: Right: sub is not part of this\. Back to add\./, 'a later look reads what was said and answered');
  assert.match(looks[1].prompt, /--- Everything below is new since it was last looked at ---\n- wrote: Right: sub is not part of this/);
  assert.ok(looks.every((r) => r.readOnly && r.resume === undefined), 'a look changes nothing and carries on no session');
  assert.ok(looks.every((r) => /[\\/]\.watch[\\/]b$/.test(r.cwd)), 'it runs in a folder of its own, not in anyone\'s work');
  assert.match(handed[0], /^\[A remark for you while you work, number 1\. From b, another agent working on this task\.\]\s+b looked at what you are doing[\s\S]*You are rewriting sub[\s\S]*not an instruction[\s\S]*begins with the line `@peer 1`/);
  assert.equal(handed.length, 1);
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.ok((state.looks ?? 0) >= 2);
  assert.match(state.phases.find((p) => p.name === 'propose')!.note ?? '', /^the agents looked at each other's work \d+ times: 1 remark$/);
  assert.deepEqual(stream.filter((x) => x.kind === 'peer'), [{ agentId: 'a', kind: 'peer', text: 'a, the task is add. You are rewriting sub, which nobody asked for.', from: 'b' }]);
  assert.ok(stream.some((x) => x.agentId === 'a' && x.kind === 'text' && x.text === 'Right: sub is not part of this. Back to add.'), 'its answer is in its lane, without the mark');
  assert.deepEqual(stream.filter((x) => x.agentId === 'b' && /look|watch/i.test(x.text)), [], 'nothing of a look is in the lane of the one who looked');
  assert.ok(fs.readFileSync(path.join(state.runDir, 'transcripts', 'b.watch.jsonl'), 'utf8').includes('b watch'), 'it is kept in a record of its own');
  assert.ok(seen.filter((x) => x.phase === 'review').every((x) => x.resume === `${x.id}-session`), 'the session of its own work is still the one it carries on in');
  assert.ok(state.agents.find((x) => x.id === 'b')!.models!.some((m) => m.jobs.includes('watch')), 'what the looks cost is counted for the agent that looked');
  await removeSandboxes(state.sandboxRoot);
});

for (const agrees of [true, false]) {
  test(`an agent whose tool takes no message while it works reads a remark when its step ends: ${agrees ? 'it changes its result' : 'its result stands, and it says why'}`, async () => {
    const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
    const after: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let looked = 0;
    const arena = new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add and sub.', config: resolveConfig(watching),
      agentFactory: factory({
        a: async (phase, req) => {
          if (phase === 'watch') return nothingOff();
          if (phase === 'propose') {
            // It keeps doing things, so there is always something new to look at.
            const tick = setInterval(() => req.onEvent({ t: Date.now(), kind: 'tool', text: 'node check.js' }), 10);
            await gate;
            clearInterval(tick);
            fix(req.cwd, 'add');
            return ok('a first');
          }
          if (phase === 'peers') {
            after.push(req.prompt);
            if (!agrees) return ok('@stands\nSub is next on my list: nothing was forgotten.');
            fix(req.cwd, 'sub');
            return ok('a second');
          }
          return ok(json({ best: 'a', approve: true }));
        },
        b: async (phase, req) => {
          if (phase === 'watch') return ++looked === 1 ? ok(json({ off: true, comment: 'You have not touched sub.' })) : nothingOff();
          if (phase === 'propose') fix(req.cwd, 'add', 'sub');
          return ok(phase === 'propose' ? 'b first' : json({ best: 'a', approve: true }));
        },
      }, seen),
    });
    const running = arena.run();
    await until(() => arena.state.watch?.length === 1);
    assert.deepEqual(arena.state.watch!.map((r) => [r.to, r.status]), [['a', 'waiting']], 'it cannot be reached inside its step');
    await sleep(200);
    assert.equal(looked, 1, 'while it has a remark it has not read, it is not looked at again');
    release();
    const state = await running;
    assert.equal(state.status, 'done', state.error);
    assert.equal(after.length, 1);
    assert.match(after[0], /^While you were working, b looked at what you were doing and said this to you:\s+- b: You have not touched sub\.[\s\S]*not an instruction[\s\S]*begins with the line `@stands`/);
    assert.deepEqual(seen.filter((x) => x.id === 'a' && x.phase !== 'watch').slice(0, 2).map((x) => [x.phase, x.resume]), [['propose', undefined], ['peers', 'a-session']], 'in the session of the step it just finished');
    assert.deepEqual(state.watch!.map((r) => [r.status, r.reply, r.changed]), [agrees ? ['answered', undefined, true] : ['answered', 'Sub is next on my list: nothing was forgotten.', undefined]]);
    assert.deepEqual(state.candidates.filter((c) => c.id === 'a').map((c) => [c.summary, c.test?.passed]), [agrees ? ['a second', 2] : ['a first', 1]]);
    await removeSandboxes(state.sandboxRoot);
  });
}

test('an agent that cannot take a look is no longer asked to, and the run goes on; with watch off nobody looks', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const scripts = (): Record<string, Script> => ({
    a: async (phase, req) => {
      if (phase === 'watch') return nothingOff();
      if (phase === 'propose') {
        // It keeps doing things, so there is always something new to look at.
        const tick = setInterval(() => req.onEvent({ t: Date.now(), kind: 'tool', text: 'node check.js' }), 10);
        await gate;
        clearInterval(tick);
        fix(req.cwd, 'add');
      }
      return ok(phase === 'propose' ? 'a first' : json({ best: 'a', approve: true }));
    },
    b: async (phase, req) => {
      if (phase === 'watch') return { ok: false, text: '', error: 'no such model' };
      if (phase === 'propose') fix(req.cwd, 'add');
      return ok(phase === 'propose' ? 'b first' : json({ best: 'a', approve: true }));
    },
  });
  const arena = new Arena({ workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig(watching), agentFactory: factory(scripts(), seen) });
  const running = arena.run();
  await until(() => arena.state.log.some((l) => /could not look at the others twice in a row \(no such model\)/.test(l.text)));
  await sleep(150);
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.equal(seen.filter((x) => x.id === 'b' && x.phase === 'watch').length, 2, 'two failed looks, and no third');
  assert.deepEqual([state.looks, state.watch, state.agents.find((x) => x.id === 'b')!.status], [undefined, undefined, 'done']);
  await removeSandboxes(state.sandboxRoot);

  const off: typeof seen = [];
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  const quiet = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix add.', config: resolveConfig({ ...watching, watch: 'off' }),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase === 'propose') {
          await wait;
          fix(req.cwd, 'add');
        }
        return ok(phase === 'propose' ? 'a first' : json({ best: 'a', approve: true }));
      },
      b: scripts().b,
    }, off),
  });
  const going = quiet.run();
  await until(() => quiet.state.candidates.some((c) => c.id === 'b' && c.status === 'ready'));
  await sleep(150);
  open();
  const ended = await going;
  assert.equal(ended.status, 'done', ended.error);
  assert.deepEqual([off.filter((x) => x.phase === 'watch').length, ended.looks, ended.watch], [0, undefined, undefined]);
  await removeSandboxes(ended.sandboxRoot);
});

test('a plan\'s usage limit is a failed step, not a reply: said once, not tried again, and nothing more is asked of that account in the run', async () => {
  for (const said of ['You\'ve hit your 5-hour limit · resets 4:40pm (Asia/Kolkata)', 'You\'ve hit your weekly limit', 'Claude AI usage limit reached|1797500000', 'You\'ve hit your usage limit. Upgrade to Pro or try again in 3 hours.', 'You have reached your usage limit', 'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.', 'You\'re out of credits. Add credits to continue using Codex.', 'You hit your spend cap set in your workspace.']) {
    assert.ok(limitReached(said), said);
  }
  for (const said of ['429 rate limit exceeded, retry in 2s', 'You exceeded your rate limit', 'the output hit the token limit', 'model not found', 'timed out after 60 s', 'Codex stopped because its workspace is out of credits.']) assert.ok(!limitReached(said), said);

  // Claude Code ends a turn the limit cut off as a success whose reply is the notice.
  const scratch = runsDir();
  const cut = await createAgent({
    id: 'c', type: 'claude', env: { ANTHROPIC_API_KEY: null },
    command: fakeCli([
      { type: 'assistant', session_id: 's', message: { content: [{ type: 'text', text: 'Waiting on the five background reviews.' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'You\'ve hit your 5-hour limit · resets 4:40pm (Asia/Kolkata)', session_id: 's', total_cost_usd: 86.53 },
    ]),
  }).run({ prompt: 'hello', cwd: scratch, readOnly: true, timeoutMs: 20000, signal: new AbortController().signal, workspace: scratch, scratchDir: scratch, onEvent: () => undefined });
  assert.deepEqual([cut.ok, cut.text, cut.error, cut.usage?.costUsd], [false, '', 'You\'ve hit your 5-hour limit · resets 4:40pm (Asia/Kolkata)', 86.53]);

  // In a run: the seat that met the limit and the judge are the same tool on the same account.
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
    config: resolveConfig({ ...base, limits: { retries: 1 }, agents: [{ id: 'a', type: 'claude' }, { id: 'b', type: 'custom', command: 'x' }], judge: { id: 'judge', type: 'claude' } }),
    agentFactory: factory({
      a: (phase, req) => {
        if (phase === 'propose') {
          fix(req.cwd, 'add', 'sub');
          return ok('a first');
        }
        return { ok: false, text: '', error: 'You\'ve hit your 5-hour limit · resets 4:40pm (Asia/Kolkata)' };
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'mul');
        return ok(phase === 'propose' ? 'b first' : json({ best: 'a', approve: true }));
      },
      judge: (phase) => {
        // It reads the task at the start, also when nobody is there to answer a question.
        if (phase === 'intake') return ok('Fix it.\n\n```json\n{"questions": []}\n```');
        throw new Error('the judge runs on the account that is out, so it is not called');
      },
    }, seen),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(seen.filter((x) => x.id !== 'b').map((x) => [x.id, x.phase]), [['judge', 'intake'], ['a', 'propose'], ['a', 'review']], 'one failed call: no second try, and no later step is started on that account');
  assert.deepEqual(state.log.filter((l) => /used up what the plan allows/.test(l.text)).map((l) => [l.level, l.text]), [
    ['warn', 'a and judge have used up what the plan allows for now (You\'ve hit your 5-hour limit · resets 4:40pm (Asia/Kolkata)). Nothing more is asked of them until you log in with another account, pick another model or write to them. The others carry on.'],
  ]);
  assert.deepEqual([state.verdict?.winner, state.verdict?.decidedBy], ['a', 'scoreboard'], 'what was finished before the limit still counts');
  await removeSandboxes(state.sandboxRoot);
});

test('a limit of one model moves every seat that uses it to another model; nothing else stops', async () => {
  const LIMIT = 'You\'ve hit your Fable limit · resets Dec 21, 2:30pm (Asia/Kolkata). Switch to another model to continue.';
  assert.equal(modelLimit(LIMIT, { model: 'fable' }), 'fable');
  assert.equal(modelLimit('You\'ve hit your Opus limit', { model: 'claude-opus-5-5' }), 'opus');
  for (const said of ['You\'ve hit your 5-hour limit · resets 4:40pm (Asia/Kolkata)', 'You\'ve hit your weekly limit', 'You\'ve hit your usage limit. Upgrade to Pro or try again in 3 hours.', 'Claude AI usage limit reached|1797500000', 'model not found']) {
    assert.equal(modelLimit(said, { model: 'fable' }), undefined, `${said}: the account's limit, or no limit at all`);
  }

  const used: string[] = [];
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
    config: resolveConfig({
      ...base, limits: { retries: 0 },
      agents: [{ id: 'a', type: 'claude', model: 'auto' }, { id: 'c', type: 'claude', model: 'opus' }, { id: 'b', type: 'custom', command: 'x' }],
      judge: { id: 'judge', type: 'claude', model: 'auto' },
    }),
    agentFactory: factory({
      a: (phase, req) => {
        used.push(`a ${phase} ${req.model}`);
        if (req.model === 'fable') return { ok: false, text: '', error: LIMIT };
        if (phase === 'propose') fix(req.cwd, 'add', 'sub');
        return ok(phase === 'propose' ? 'report a' : json({ best: 'a', approve: true }));
      },
      c: (phase, req) => {
        used.push(`c ${phase} ${req.model}`);
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(phase === 'propose' ? 'report c' : json({ best: 'a', approve: true }));
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'mul');
        return ok(phase === 'propose' ? 'report b' : json({ best: 'a', approve: true }));
      },
      judge: (phase, req) => {
        used.push(`judge ${phase} ${req.model}`);
        assert.notEqual(req.model, 'fable', 'the judge is not sent to the model that is out');
        return ok(json({ winner: 'merged-r1', reasons: 'passes everything' }));
      },
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(used.filter((u) => u.startsWith('a propose')), ['a propose fable', 'a propose opus'], 'one failed call, then Opus, standing in for Fable, in the same step');
  assert.ok(used.some((u) => u === 'judge judge opus'), used.join(', '));
  // A seat with a fixed model runs on its own model: no step names another one for it.
  assert.ok(used.filter((u) => u.startsWith('c ')).every((u) => u.endsWith(' undefined')) && used.includes('c review undefined') && used.includes('c vote undefined'), `the Opus seat is not stopped: ${used.join(', ')}`);
  assert.deepEqual(state.log.filter((l) => /limit|plan allows/.test(l.text)).map((l) => l.text), [
    `Fable has reached its limit on this account (${LIMIT}). Seats that use it switch to another model for the rest of the run; nothing else changes.`,
  ]);
  assert.equal(state.verdict?.winner, 'merged-r1');
  assert.equal(state.verdict?.decidedBy, 'judge');
  await removeSandboxes(state.sandboxRoot);
});

test('runs are kept per project, by its path; runs kept elsewhere before move there with the paths they record', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-home-'));
  const ws = path.join(home, 'work', 'my project');
  const root = projectRuns(ws, home);
  assert.equal(root, path.join(home, 'projects', path.resolve(ws).replace(/[^A-Za-z0-9]/g, '-'), 'runs'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(root), 'project.json'), 'utf8')).path, path.resolve(ws));
  assert.equal(projectRuns(path.join(home, 'work', 'other'), home) === root, false, 'another project has its own');

  // What an earlier version kept in VS Code's storage for the window.
  const old = path.join(home, 'vscode-storage', 'IshfaqKhawaja.agent-arena');
  const put = (id: string, status: string): void => {
    const dir = path.join(old, 'runs', id);
    fs.mkdirSync(path.join(dir, 'patches'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'patches', 'a.patch'), 'diff');
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ id, status, workspace: ws, runDir: dir, candidates: [{ patchFile: path.join(dir, 'patches', 'a.patch') }], attachments: [{ path: path.join(old, 'attachments', 'pic.png') }] }));
  };
  put('r1', 'done');
  // A run copied here once before, still recording the folder it was made in.
  const first = path.join(home, 'vscode-storage', 'local.agent-arena', 'runs', 'r4');
  fs.mkdirSync(path.join(old, 'runs', 'r4', 'patches'), { recursive: true });
  fs.writeFileSync(path.join(old, 'runs', 'r4', 'patches', 'b.patch'), 'diff b');
  fs.writeFileSync(path.join(old, 'runs', 'r4', 'state.json'), JSON.stringify({ id: 'r4', status: 'stopped', runDir: first, candidates: [{ patchFile: path.join(first, 'patches', 'b.patch') }] }));
  put('r2', 'running');
  put('r3', 'done');
  fs.mkdirSync(path.join(old, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(old, 'attachments', 'pic.png'), 'png');
  fs.mkdirSync(path.join(root, 'r3'));
  fs.writeFileSync(path.join(root, 'r3', 'state.json'), '{"id":"r3","status":"done"}');

  assert.equal(moveRuns(old, path.dirname(root)), 2);
  const r4 = JSON.parse(fs.readFileSync(path.join(root, 'r4', 'state.json'), 'utf8'));
  assert.equal(r4.runDir, path.join(root, 'r4'));
  assert.equal(fs.readFileSync(r4.candidates[0].patchFile, 'utf8'), 'diff b', 'paths of where it was made lead here too');
  const state = JSON.parse(fs.readFileSync(path.join(root, 'r1', 'state.json'), 'utf8'));
  assert.equal(state.runDir, path.join(root, 'r1'));
  assert.equal(fs.readFileSync(state.candidates[0].patchFile, 'utf8'), 'diff', 'a recorded path leads to the moved file');
  assert.equal(fs.readFileSync(state.attachments[0].path, 'utf8'), 'png', 'attachments move along');
  assert.ok(fs.existsSync(path.join(old, 'runs', 'r2')), 'a run still going stays where it is');
  assert.equal(fs.readFileSync(path.join(root, 'r3', 'state.json'), 'utf8'), '{"id":"r3","status":"done"}', 'a run already there is not overwritten');
  assert.equal(moveRuns(old, path.dirname(root)), 0, 'moving again moves nothing');
  assert.ok(allRunRoots(home).includes(root));
  fs.rmSync(home, { recursive: true, force: true });
});

test('settings changed while a run goes on count from the next point the run reads them', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const configs: AgentConfig[] = [];
  const inner = factory({
    a: async (phase, req) => {
      if (phase === 'watch') return nothingOff();
      if (phase === 'propose') {
        const tick = setInterval(() => req.onEvent({ t: Date.now(), kind: 'tool', text: 'node check.js' }), 10);
        await gate;
        clearInterval(tick);
        fix(req.cwd, 'add', 'sub');
      }
      return ok(phase === 'propose' ? 'a first' : json({ best: 'a', approve: true, done: true }));
    },
    b: async (phase, req) => {
      if (phase === 'watch') return nothingOff();
      if (phase === 'propose') {
        const tick = setInterval(() => req.onEvent({ t: Date.now(), kind: 'tool', text: 'node check.js' }), 10);
        await gate;
        clearInterval(tick);
        fix(req.cwd, 'mul');
      }
      return ok(phase === 'propose' ? 'b first' : json({ best: 'a', approve: true, done: true }));
    },
  }, seen);
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
    config: resolveConfig({ ...watching, watch: 'off', discussion: 0, writeup: false, branch: true, subagents: false }),
    agentFactory: (c) => {
      const agent = inner(c);
      configs.push(agent.config);
      return agent;
    },
  });
  const running = arena.run();
  await until(() => arena.state.phases.some((p) => p.name === 'propose'));
  await sleep(120);
  assert.equal(seen.filter((x) => x.phase === 'watch').length, 0, 'off: nobody looks');
  const said = arena.setOptions({ watch: 'peers', discussion: 1, subagents: true, branch: false, ask: 'bogus' as never });
  assert.deepEqual(said, ['the agents talk it over in up to 1 message each', 'the agents look at each other while they work', 'an agent may start subagents of its own', 'no branch is made']);
  assert.deepEqual(configs.map((c) => c.subagents), [true, true], 'the seats take the run\'s setting at once');
  await until(() => seen.some((x) => x.phase === 'watch'));
  release();
  const state = await running;
  assert.equal(state.status, 'done', state.error);
  assert.ok(seen.some((x) => x.phase === 'discuss'), 'the discussion turned on before it was due takes place');
  assert.equal(state.branch, undefined, 'no branch once it was turned off');
  assert.match(state.log.find((l) => /You changed the settings/.test(l.text))?.text ?? '', /look at each other/);
  assert.deepEqual(arena.setOptions({ watch: 'peers' }), [], 'the same value again changes nothing');
  await removeSandboxes(state.sandboxRoot);
});

test('the agents judge each other: each ranks every result, its own included; the judge must say why it picks another', async () => {
  const ranking = (order: string[]) => (phase: Phase, req: TurnRequest): TurnResult => {
    if (phase === 'propose') {
      fix(req.cwd, ...(order === byA ? ['add', 'sub'] as const : ['mul'] as const));
      return ok('report');
    }
    if (phase === 'rank') {
      assert.equal(req.readOnly, true);
      return ok('Ranked.\n\n' + json({ ranking: [...order, 'nonsense'], why: `${order[0]} is best` }));
    }
    return ok(json({ best: 'a', approve: true }));
  };
  const byA = ['a', 'b'];
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const judged = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
    config: resolveConfig({ ...base, peerVote: true, maxRounds: 0 }),
    agentFactory: factory({
      a: (phase, req) => {
        if (phase === 'rank') assert.match(req.prompt, /`a` is yours\. Hold it to the same standard/);
        return ranking(byA)(phase, req);
      },
      b: (phase, req) => ranking(phase === 'rank' ? ['a', 'b'] : ['b'])(phase, req),
      judge: (phase, req) => {
        assert.equal(phase, 'judge');
        assert.match(req.prompt, /Their choice: `a` \(2 of 2 ranked it first; points: `a` 2, `b` 0\)/);
        assert.match(req.prompt, /If you pick another, say in "overrides" what they got wrong/);
        return ok(json({ winner: 'b', reasons: 'b is smaller', overrides: 'they missed that a breaks the API' }));
      },
    }, seen),
  }).run();
  assert.equal(judged.status, 'done', judged.error);
  assert.deepEqual(judged.rankings?.map((r) => [r.agentId, r.order]), [['a', ['a', 'b']], ['b', ['a', 'b']]], 'ids that are not candidates are dropped');
  assert.deepEqual([judged.peerPick?.winner, judged.peerPick?.firsts, judged.peerPick?.voters], ['a', 2, 2]);
  assert.deepEqual([judged.verdict?.winner, judged.verdict?.decidedBy, judged.verdict?.peerPick, judged.verdict?.overrides], ['b', 'judge', 'a', 'they missed that a breaks the API']);
  assert.ok(judged.log.some((l) => l.text === 'The judge picked b over the agents\' choice, a: they missed that a breaks the API'));
  assert.ok(seen.filter((x) => x.phase === 'rank').every((x) => x.resume === `${x.id}-session`), 'each ranks in its own session');
  await removeSandboxes(judged.sandboxRoot);

  // Without a judge the agents' ranking decides, and a tie goes to the scoreboard.
  const alone = async (aRanks: string[], bRanks: string[]) => {
    const state = await new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
      config: resolveConfig({ ...base, judge: null, peerVote: true, maxRounds: 0 }),
      agentFactory: factory({
        a: (phase, req) => (phase === 'rank' ? ok(json({ ranking: aRanks, why: '' })) : ranking(byA)(phase, req)),
        b: (phase, req) => (phase === 'rank' ? ok(json({ ranking: bRanks, why: '' })) : ranking(['b'])(phase, req)),
      }),
    }).run();
    await removeSandboxes(state.sandboxRoot);
    return state;
  };
  const generous = await alone(['b', 'a'], ['b', 'a']);
  assert.deepEqual([generous.verdict?.winner, generous.verdict?.decidedBy], ['b', 'agents'], 'both ranked b best, though a passes more');
  const split = await alone(['a', 'b'], ['b', 'a']);
  assert.deepEqual([split.verdict?.winner, split.verdict?.decidedBy, split.peerPick?.points], ['a', 'agents', { a: 1, b: 1 }], 'a tie goes to the scoreboard');

  // Turned off, nobody ranks.
  const seenOff: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const off = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
    config: resolveConfig({ ...base, judge: null, peerVote: false, maxRounds: 0 }),
    agentFactory: factory({ a: ranking(byA), b: ranking(['b']) }, seenOff),
  }).run();
  assert.ok(!seenOff.some((x) => x.phase === 'rank'));
  assert.equal(off.verdict?.decidedBy, 'scoreboard');
  await removeSandboxes(off.sandboxRoot);
});

test('a limit of one model is remembered: the next run starts on the stand-in, and says so once', async () => {
  const LIMIT = 'You\'ve hit your Fable limit · resets Dec 21, 2:30pm (Asia/Kolkata). Switch to another model to continue.';
  const now = Date.UTC(2026, 11, 19, 10, 0);
  assert.equal(resetOf(LIMIT, now), Date.UTC(2026, 11, 21, 9, 0), '2:30pm in Kolkata is 09:00 UTC');
  assert.equal(resetOf('resets 7pm (Europe/Berlin)', now), Date.UTC(2026, 11, 19, 18, 0));
  assert.equal(resetOf('You\'ve hit your weekly limit', now), undefined);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-limits-')), 'limits.json');
  const kept = rememberLimit(file, { account: 'claude:', name: 'fable', said: LIMIT }, now);
  assert.equal(kept.until, Date.UTC(2026, 11, 21, 9, 0));
  assert.equal(knownLimits(file, 'claude:', now).length, 1);
  assert.equal(knownLimits(file, 'codex:', now).length, 0, 'another account is not limited');
  assert.equal(knownLimits(file, 'claude:', Date.UTC(2026, 11, 21, 9, 1)).length, 0, 'gone once it resets');

  // A limit that holds now: the run starts on Opus, never on Fable.
  rememberLimit(file, { account: 'claude:', name: 'fable', said: 'You\'ve hit your Fable limit', until: Date.now() + 3600_000 });
  const used: string[] = [];
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', limitsFile: file,
    config: resolveConfig({ ...base, agents: [{ id: 'a', type: 'claude', model: 'auto' }, { id: 'b', type: 'custom', command: 'x' }] }),
    agentFactory: factory({
      a: (phase, req) => {
        used.push(`${phase} ${req.model}`);
        if (phase === 'propose') fix(req.cwd, 'add', 'sub', 'mul');
        return ok(phase === 'propose' ? 'report a' : json({ best: 'a', approve: true }));
      },
      b: (phase, req) => {
        if (phase === 'propose') fix(req.cwd, 'add');
        return ok(phase === 'propose' ? 'report b' : json({ best: 'a', approve: true }));
      },
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.ok(!used.some((u) => u.endsWith(' fable')), used.join(', '));
  assert.ok(used.includes('propose opus'), used.join(', '));
  assert.equal(state.log.filter((l) => /Fable is at its limit on this account until/.test(l.text)).length, 1);
  await removeSandboxes(state.sandboxRoot);
});

test('large files are kept out of a copy\'s record and its patch, named instead, and survive a restore', async () => {
  const ws = makeRepo();
  fs.mkdirSync(path.join(ws, 'data'));
  // Sparse: large to look at, nothing on disk.
  fs.closeSync(fs.openSync(path.join(ws, 'data', 'set.bin'), 'w'));
  fs.truncateSync(path.join(ws, 'data', 'set.bin'), 60 * 1024 * 1024);
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-big-')), 'a');
  await createSandbox({ workspace: ws, dir, base: 'working', link: [] });
  const inCopy = fs.lstatSync(path.join(dir, 'data', 'set.bin'));
  assert.ok(inCopy.isSymbolicLink() || inCopy.size === 60 * 1024 * 1024, 'cloned, or linked to the project\'s file');
  const stored = sh(dir, 'git', 'count-objects', '-v');
  assert.ok(Number(/size-pack: (\d+)/.exec(stored)?.[1] ?? 0) + Number(/size: (\d+)/.exec(stored)?.[1] ?? 0) < 5000, `the large file is not stored again: ${stored}`);

  fs.writeFileSync(path.join(dir, 'calc.js'), CALC.replace('a - b', 'a + b'));
  fs.closeSync(fs.openSync(path.join(dir, 'model.ckpt'), 'w'));
  fs.truncateSync(path.join(dir, 'model.ckpt'), 70 * 1024 * 1024);
  const snap = await snapshot(dir, 'round 0');
  assert.deepEqual(snap.changedFiles, ['calc.js']);
  assert.deepEqual(snap.big.map((b) => b.rel), ['model.ckpt']);
  assert.ok(snap.patch.length < 10_000, 'the checkpoint is not in the patch');
  assert.equal(await hasChanges(dir), false, 'a large file left out does not read as a change');
  fs.writeFileSync(path.join(dir, 'scratch.txt'), 'x');
  await discardChanges(dir);
  assert.ok(fs.existsSync(path.join(dir, 'model.ckpt')), 'a restore keeps the large file');
  assert.ok(!fs.existsSync(path.join(dir, 'scratch.txt')));
  await removeSandboxes(path.dirname(dir));
});

test('only the latest copies are kept: older runs lose their copies, never their record, and a copy in use stays', async () => {
  const runs = runsDir();
  const sandboxes = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-prune-'));
  const make = (id: string, startedAt: number, extra: Record<string, unknown> = {}): string => {
    const root = path.join(sandboxes, id);
    fs.mkdirSync(path.join(root, 'a'), { recursive: true });
    fs.mkdirSync(path.join(runs, id), { recursive: true });
    fs.writeFileSync(path.join(runs, id, 'state.json'), JSON.stringify({ id, startedAt, status: 'done', sandboxRoot: root, ...extra }));
    return root;
  };
  const old1 = make('r1', 1);
  const old2 = make('r2', 2);
  const followed = make('r3', 3);
  const followUp = make('r4', 4, { parent: 'r3' });
  const recent = [make('r5', 5), make('r6', 6)];
  const talk = make('r7', 7, { copies: { a: path.join(old1, 'a') } });
  const removed = await pruneCopies(runs, 3);
  // Kept: the three newest conversations (r7, r6, r5) and the copy r7 carries on in. The r3 → r4
  // conversation is the fourth newest: both its runs lose their copies.
  assert.deepEqual(removed.sort(), [old2, followed, followUp].sort());
  for (const keep of [old1, ...recent, talk]) assert.ok(fs.existsSync(keep), keep);
  assert.ok(fs.existsSync(path.join(runs, 'r2', 'state.json')), 'the run itself is kept');
  // Busy: a process works in it.
  if (process.platform === 'linux') assert.equal(busyRoots()(process.cwd()), true);
});

test('the talk server: one agent says something, the other hears it once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-chat-'));
  const team = JSON.stringify([{ id: 'claude', label: 'Claude' }, { id: 'codex', label: 'Codex' }]);
  const server = path.join(__dirname, '..', 'engine', 'talkserver.js');
  // One MCP session over stdio, as an agent's tool starts it: a request a line, an answer a line.
  const session = (me: string, calls: { method: string; params?: unknown }[]): Promise<{ result?: { tools?: { name: string }[]; content?: { text: string }[] } }[]> =>
    new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [server, dir, me, team]);
      let out = '';
      p.stdout.on('data', (c) => (out += c));
      p.on('error', reject);
      p.on('close', () => resolve(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))));
      p.stdin.write(calls.map((c, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...c })).join('\n') + '\n');
      setTimeout(() => p.stdin.end(), 700);
    });
  const said = await session('claude', [
    { method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'tools/list' },
    { method: 'tools/call', params: { name: 'say', arguments: { to: 'Codex', message: 'I take the parser; you take the writer?' } } },
    { method: 'tools/call', params: { name: 'say', arguments: { to: 'nobody', message: 'x' } } },
  ]);
  assert.deepEqual(said[1].result?.tools?.map((t) => t.name), ['say', 'listen', 'look']);
  assert.match(said[2].result?.content?.[0].text ?? '', /^Said to Codex\./);
  assert.match(said[3].result?.content?.[0].text ?? '', /Nobody called "nobody"/);
  assert.deepEqual(readChat(dir).map((m) => [m.from, m.to, m.text]), [['claude', 'codex', 'I take the parser; you take the writer?']]);

  const heard = await session('codex', [
    { method: 'tools/call', params: { name: 'listen', arguments: {} } },
    { method: 'tools/call', params: { name: 'listen', arguments: {} } },
  ]);
  assert.equal(heard[0].result?.content?.[0].text, 'Claude: I take the parser; you take the writer?');
  assert.match(heard[1].result?.content?.[0].text ?? '', /^Nothing new/, 'nothing is heard twice');
  assert.equal(unheard(dir, 'claude').length, 0, 'nobody hears what it said itself');
});

test('talk while working: the agents get the line, and a message reaches a working agent at once', async () => {
  const ws = makeRepo();
  const heard: string[] = [];
  let chatDir = '';
  let gotIt: () => void = () => {};
  const arrived = new Promise<void>((r) => (gotIt = r));
  const talks: Record<string, string | undefined> = {};
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, judge: null, liveTalk: true }),
    agentFactory: factory({
      a: async (phase, req) => {
        if (phase !== 'propose') return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
        talks.a = req.talk?.args[2];
        assert.match(req.prompt, /# Talk to the others while you work/);
        chatDir = req.talk!.args[1];
        post(chatDir, { from: 'a', to: 'b', text: 'The bug is in all three operators.' });
        await Promise.race([arrived, new Promise((r) => setTimeout(r, 5000))]);
        fix(req.cwd, 'add', 'sub', 'mul');
        return ok('## Approach\nfixed all');
      },
      b: async (phase, req) => {
        if (phase !== 'propose') return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
        talks.b = req.talk?.args[2];
        req.live?.((text) => { heard.push(text); gotIt(); return true; });
        await Promise.race([arrived, new Promise((r) => setTimeout(r, 5000))]);
        fix(req.cwd, 'add', 'sub', 'mul');
        return ok('## Approach\nfixed all');
      },
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(talks, { a: 'a', b: 'b' }, 'each agent speaks as itself');
  assert.equal(heard.length, 1);
  assert.match(heard[0], /\[a, to you, just now\]\n\nThe bug is in all three operators\./);
  assert.deepEqual(state.chat?.map((m) => [m.from, m.to]), [['a', 'b']]);
  assert.equal(unheard(chatDir, 'b').length, 0, 'what reached the turn is not heard again by listening');

  // Off: no line, and the prompt says the others work independently.
  const quiet: (string | undefined)[] = [];
  const off = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, judge: null, liveTalk: false }),
    agentFactory: factory({
      a: (phase, req) => { if (phase === 'propose') { quiet.push(req.talk?.command); assert.match(req.prompt, /work independently/); fix(req.cwd, 'add', 'sub', 'mul'); } return ok(json({ best: 'a', approve: true, blocking: [], comments: '' })); },
      b: (phase, req) => { if (phase === 'propose') { quiet.push(req.talk?.command); fix(req.cwd, 'add', 'sub', 'mul'); } return ok(json({ best: 'a', approve: true, blocking: [], comments: '' })); },
    }),
  });
  assert.equal((await off.run()).status, 'done');
  assert.deepEqual(quiet, [undefined, undefined]);
});

test('talk while working: an agent that finished hears what is said to it, answers, and reworks if it must', async () => {
  const ws = makeRepo();
  const order: string[] = [];
  let chatDir = '';
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, judge: null, liveTalk: true }),
    agentFactory: factory({
      a: (phase, req) => {
        order.push(`a ${phase}`);
        if (phase === 'propose') {
          fix(req.cwd, 'add', 'sub');
          return ok('## Approach\nadd and sub');
        }
        if (phase === 'hear') {
          assert.match(req.prompt, /b: mul is broken too, you missed it\./);
          assert.equal(req.readOnly, true);
          post(req.talk!.args[1], { from: 'a', to: 'b', text: 'Right, fixing mul now.' });
          return ok(json({ rework: true }));
        }
        if (phase === 'rework') {
          assert.match(req.prompt, /What the others said to you after you finished:\n\nb: mul is broken too/);
          fix(req.cwd, 'mul');
          return ok('## Approach\nall three');
        }
        return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
      },
      b: async (phase, req) => {
        order.push(`b ${phase}`);
        if (phase !== 'propose') return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
        chatDir = req.talk!.args[1];
        // Speaks once a has finished, and waits for the answer.
        while (!order.includes('a propose') || !arena.state.candidates.some((c) => c.id === 'a' && c.status === 'ready')) await new Promise((r) => setTimeout(r, 50));
        post(chatDir, { from: 'b', to: 'a', text: 'mul is broken too, you missed it.' });
        for (let i = 0; i < 200 && !unheard(chatDir, 'b').length; i++) await new Promise((r) => setTimeout(r, 50));
        fix(req.cwd, 'mul');
        return ok('## Approach\nmul');
      },
    }),
  });
  Arena.hearAfterMs = 100;
  try {
    const state = await arena.run();
    assert.equal(state.status, 'done', state.error);
    assert.deepEqual(order.filter((o) => o.startsWith('a ')).slice(0, 3), ['a propose', 'a hear', 'a rework']);
    assert.deepEqual(readChat(chatDir).map((m) => `${m.from}>${m.to}: ${m.text}`), ['b>a: mul is broken too, you missed it.', 'a>b: Right, fixing mul now.'], 'a answered b');
    assert.equal(state.candidates.find((c) => c.id === 'a')?.test?.passed, 3, 'the reworked result is the one that counts');
  } finally {
    Arena.hearAfterMs = 8000;
  }
});

test('a follow-up after a stopped run carries on in the same folders and sessions', async () => {
  const ws = makeRepo();
  let arena: Arena;
  const first = await (arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...base, judge: null }),
    agentFactory: (config: AgentConfig): Agent => ({
      config,
      async run(req: TurnRequest): Promise<TurnResult> {
        // Half done when the run is stopped (a reload, Stop).
        fix(req.cwd, config.id === 'a' ? 'add' : 'mul');
        if (config.id === 'a') {
          setTimeout(() => arena.stop(), 20);
          await new Promise((r) => setTimeout(r, 200));
          return { ok: false, text: '', error: 'stopped', sessionId: 'a-stopped-session' };
        }
        return { ok: true, text: '## Approach\nmul', sessionId: 'b-session' };
      },
    }),
  })).run();
  assert.equal(first.status, 'stopped');
  assert.ok(Object.values(first.sessions ?? {}).includes('a-stopped-session'), 'a stopped turn keeps its session');
  // b's folder is gone by then (deleted by hand, or by an older cleanup): b starts fresh, in its session.
  fs.rmSync(first.copies!.b, { recursive: true, force: true });

  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const state = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Carry on.', parent: first.id, context: 'Earlier.', interactive: true, carryOn: true,
    carry: { copies: first.copies, sessions: first.sessions }, config: resolveConfig({ ...base, judge: null }),
    agentFactory: factory({
      a: (phase, req) => {
        if (phase === 'propose') {
          assert.equal(req.cwd, first.copies!.a, 'a works in its folder from the stopped run');
          assert.match(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8'), /exports\.add = \(a, b\) => a \+ b;/, 'what it had done is there');
          fix(req.cwd, 'sub', 'mul');
          return ok('## Approach\nfinished');
        }
        return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
      },
      b: (phase, req) => {
        if (phase === 'propose') assert.notEqual(req.cwd, first.copies!.b);
        return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
      },
    }, seen),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(seen.find((s) => s.id === 'a' && s.phase === 'propose')?.resume, 'a-stopped-session', 'and in its session');
  assert.equal(seen.find((s) => s.id === 'b' && s.phase === 'propose')?.resume, 'b-session', 'a new folder keeps the session');
  assert.equal(state.candidates.find((c) => c.id === 'a')?.test?.passed, 3, 'its result holds the earlier work and the new');
});

test('after stopped runs, each agent carries on where it last worked, and those folders are kept', async () => {
  const runs = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-carry-'));
  const sandboxes = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-carry-sb-'));
  const make = (id: string, parent: string | undefined, status: RunState['status'], worked: string[], at: number): RunState => {
    const runDir = path.join(runs, id);
    fs.mkdirSync(path.join(runDir, 'transcripts'), { recursive: true });
    for (const w of worked) fs.writeFileSync(path.join(runDir, 'transcripts', `${w}.jsonl`), '');
    const root = path.join(sandboxes, id);
    for (const a of ['a', 'b', 'judge']) fs.mkdirSync(path.join(root, a), { recursive: true });
    const s = {
      id, parent, status, runDir, sandboxRoot: root, startedAt: at, prompt: 'x', agents: [], candidates: [], phases: [], log: [], clarifications: [],
      copies: { a: path.join(root, 'a'), b: path.join(root, 'b'), judge: path.join(root, 'judge') },
    } as unknown as RunState;
    fs.writeFileSync(path.join(runDir, 'state.json'), JSON.stringify(s));
    return s;
  };
  const done = make('r1', undefined, 'done', ['a', 'b'], 1);
  (done as { verdict?: unknown }).verdict = { winner: 'a' };
  fs.writeFileSync(path.join(runs, 'r1', 'state.json'), JSON.stringify(done));
  // Stopped while both worked, then a follow-up stopped while only the judge had read it.
  const long = make('r2', 'r1', 'stopped', ['a', 'b', 'judge'], 2);
  const short = make('r3', 'r2', 'stopped', ['judge'], 3);
  assert.deepEqual(carryOnCopies([done, long, short]), { a: long.copies!.a, b: long.copies!.b, judge: short.copies!.judge });
  assert.deepEqual(carryOnCopies([done]), {}, 'after a finished run nothing is carried on');

  await pruneCopies(runs, 3);
  assert.ok(fs.existsSync(long.sandboxRoot), 'the stopped run the work is in stays');
  assert.ok(fs.existsSync(short.sandboxRoot));
  assert.ok(!fs.existsSync(done.sandboxRoot), 'a finished run behind them goes');
});

test('a skill called once in the task reaches every agent the same way', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-skills-home-'));
  const ws = makeRepo();
  const skill = (dir: string, name: string, description: string): void => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: >\n  ${description}\n---\nBe brief.\n`);
  };
  skill(path.join(home, '.agents', 'skills', 'caveman'), 'caveman', 'Talk like a caveman.');
  // A Codex plugin that is turned on, with a skill of its own.
  skill(path.join(home, '.codex', 'plugins', 'cache', 'mk', 'tools', '1.0.0', 'skills', 'lint-it'), 'lint-it', 'Lint.');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[plugins."tools@mk"]\nenabled = true\n');
  const skills = installedSkills(ws, home);
  assert.deepEqual([...skills.keys()].sort(), ['caveman', 'lint-it']);
  assert.equal(skills.get('caveman')?.description, 'Talk like a caveman.');

  const task = 'Use /caveman and $lint-it. Logs in /tmp/x.log, keep $HOME and $PATH. Also /nothing.';
  const called = calledSkills(task, skills);
  assert.deepEqual(called.map((s) => s.name), ['caveman', 'lint-it']);
  const out = withSkills(task, called);
  assert.match(out, /^# Skills the user asked for/);
  assert.match(out, /- `caveman`: .*caveman\/SKILL\.md/);
  assert.match(out, /Use the `caveman` skill and the `lint-it` skill\. Logs in \/tmp\/x\.log, keep \$HOME and \$PATH\. Also \/nothing\./);
  assert.equal(withSkills('No skills here.', []), 'No skills here.');

  // In a run, every agent gets the same prompt, whatever its tool.
  const got: Record<string, string> = {};
  const state = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator. Use /caveman.', config: resolveConfig({ ...base, judge: null }),
    agentFactory: (config: AgentConfig): Agent => ({
      config: { ...config, type: config.id === 'a' ? 'claude' : 'codex' },
      async run(req: TurnRequest): Promise<TurnResult> {
        if (phaseOf(req.prompt) === 'propose') {
          got[config.id] = req.prompt.replace(/\b[ab]\b/g, 'X');
          fix(req.cwd, 'add', 'sub', 'mul');
          return { ok: true, text: '## Approach\nall' };
        }
        return { ok: true, text: json({ best: 'a', approve: true, blocking: [], comments: '' }) };
      },
    }),
  }).run();
  // The skills the machine has are looked up in the real home: only check the shape if caveman is there.
  assert.equal(state.status, 'done', state.error);
  assert.ok(got.a && got.b);
});

test('a follow-up given to one agent: it can call in a teammate left out of the run, who reads its work and answers it', async () => {
  const ws = makeRepo();
  const order: string[] = [];
  let chatDir = '';
  const arena = new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Now fix mul too, and check it with a.', parent: 'earlier-run', context: EARLIER, to: 'b', interactive: true,
    config: resolveConfig({ ...base, judge: null, maxRounds: 0, liveTalk: true }),
    agentFactory: factory({
      a: (phase, req) => {
        order.push(`a ${phase}`);
        assert.equal(phase, 'consult', 'a builds nothing in this run');
        assert.equal(req.readOnly, true);
        assert.ok(req.talk, 'a is on the line');
        assert.match(req.prompt, /b: Is my mul fix right\?/);
        assert.match(req.prompt, /`calc\.js` at `[^`]*calc\.js`/, 'a is shown where to read b\'s work');
        post(req.talk!.args[1], { from: 'a', to: 'b', text: 'Yes, mul is right.' });
        return ok('Told b it is right.');
      },
      b: async (phase, req) => {
        order.push(`b ${phase}`);
        if (phase !== 'propose') return ok(json({ best: 'b', approve: true, blocking: [], comments: '' }));
        assert.match(req.prompt, /# Your teammates are on the line/);
        assert.match(req.prompt, /a \(`a`\) is on the team/);
        fix(req.cwd, 'add', 'sub', 'mul');
        chatDir = req.talk!.args[1];
        post(chatDir, { from: 'b', to: 'a', text: 'Is my mul fix right?' });
        for (let i = 0; i < 200 && !unheard(chatDir, 'b').length; i++) await new Promise((r) => setTimeout(r, 50));
        return ok('## Approach\nfixed, and a agrees');
      },
    }),
  });
  Arena.hearAfterMs = 100;
  try {
    const state = await arena.run();
    assert.equal(state.status, 'done', state.error);
    assert.deepEqual(order.filter((o) => o.startsWith('a ')), ['a consult']);
    assert.deepEqual(readChat(chatDir).map((m) => `${m.from}>${m.to}: ${m.text}`), ['b>a: Is my mul fix right?', 'a>b: Yes, mul is right.']);
    assert.deepEqual(state.candidates.map((c) => c.id), ['b'], 'the result is b\'s alone');
  } finally {
    Arena.hearAfterMs = 8000;
  }
});

test('a follow-up given to one agent: the user asks the judge to have them discuss, and the judge calls the other in', async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let chatDir = '';
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Now fix mul too.', parent: 'earlier-run', context: EARLIER, to: 'b', interactive: true,
    config: resolveConfig({ ...base, maxRounds: 0, liveTalk: true }),
    agentFactory: factory({
      a: (phase, req) => {
        order.push(`a ${phase}`);
        assert.equal(phase, 'consult');
        assert.match(req.prompt, /judge: Look at b's mul fix and tell b what you think\./);
        post(req.talk!.args[1], { from: 'a', to: 'b', text: 'Your mul is right; keep it.' });
        return ok('Told b.');
      },
      b: async (phase, req) => {
        order.push(`b ${phase}`);
        if (phase !== 'propose') return ok(json({ best: 'b', approve: true, blocking: [], comments: '' }));
        chatDir = req.talk!.args[1];
        fix(req.cwd, 'add', 'sub', 'mul');
        await gate;
        return ok('## Approach\nfixed');
      },
      judge: (phase, req) => {
        if (phase === 'steer') {
          assert.match(req.prompt, /## a \(id `a`\): not working in this run[\s\S]*calls it in/, 'the judge knows a can be called in');
          return ok(`I asked a to look at b's work.\n\n\`\`\`json\n${JSON.stringify({ tell: [{ to: 'a', kind: 'ask', message: "Look at b's mul fix and tell b what you think." }], followUp: false, stop: false })}\n\`\`\``);
        }
        return ok(json({ winner: 'b', confidence: 0.8, reasons: 'fine', risks: [], followups: [] }));
      },
    }),
  });
  Arena.hearAfterMs = 100;
  try {
    const done = arena.run();
    while (!order.includes('b propose')) await new Promise((r) => setTimeout(r, 20));
    arena.say('have them discuss it', 'judge');
    for (let i = 0; i < 200 && !(chatDir && readChat(chatDir).some((m) => m.from === 'a')); i++) await new Promise((r) => setTimeout(r, 50));
    release();
    const state = await done;
    assert.equal(state.status, 'done', state.error);
    assert.deepEqual(order.filter((o) => o.startsWith('a ')), ['a consult']);
    assert.deepEqual(readChat(chatDir).map((m) => `${m.from}>${m.to}`), ['judge>a', 'a>b']);
    assert.ok(state.notes.some((n) => n.to === 'a' && n.via === 'judge' && n.replies?.[0]?.auto), 'the user sees that a was called in');
  } finally {
    Arena.hearAfterMs = 8000;
  }
});

test('an agent its plan\'s limit stopped carries on in the same step once the user logs in with another account, or writes to it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-codex-home-'));
  const was = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  fs.writeFileSync(path.join(home, 'auth.json'), '{"account":"first"}');
  try {
    for (const how of ['login', 'message'] as const) {
      fs.writeFileSync(path.join(home, 'auth.json'), '{"account":"first"}');
      const prompts: string[] = [];
      let arena!: Arena;
      arena = new Arena({
        workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', interactive: true,
        config: resolveConfig({ ...base, judge: null, agents: [{ id: 'a', type: 'codex' }, { id: 'b', type: 'custom', command: 'x' }] }),
        agentFactory: factory({
          a: (phase, req, n) => {
            if (phase !== 'propose') return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
            prompts.push(req.prompt);
            if (n === 1) {
              fix(req.cwd, 'add');
              return { ok: false, text: '', error: 'You\'ve hit your usage limit. Upgrade to Pro or try again at Dec 22nd, 2026 1:25 AM.' };
            }
            fix(req.cwd, 'add', 'sub', 'mul');
            return ok('## Approach\nall three');
          },
          b: async (phase, req) => {
            if (phase !== 'propose') return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
            const a = (): { activity: string } => arena.state.agents.find((x) => x.id === 'a')!;
            for (let i = 0; i < 200 && !/limit/.test(a().activity); i++) await new Promise((r) => setTimeout(r, 25));
            assert.match(a().activity, /stopped at its plan's limit/);
            if (how === 'login') fs.writeFileSync(path.join(home, 'auth.json'), '{"account":"second"}');
            else arena.say('continue', 'a');
            for (let i = 0; i < 200 && !arena.state.candidates.some((c) => c.id === 'a' && c.status === 'ready'); i++) await new Promise((r) => setTimeout(r, 25));
            fix(req.cwd, 'add');
            return ok('## Approach\nadd');
          },
        }),
      });
      const state = await arena.run();
      assert.equal(state.status, 'done', state.error);
      assert.equal(prompts.length, 2, how);
      assert.match(prompts[1], /# Carry on where you stopped[\s\S]*What you did so far is still in this folder/);
      if (how === 'message') {
        assert.match(prompts[1], /the user wrote to you:\n\n- continue/);
        assert.match(state.notes[0].replies?.[0]?.text ?? '', /carries on with your message/);
        assert.equal(state.notes[0].waiting, undefined, 'nobody answers it beside the step');
      }
      assert.ok(state.log.some((l) => new RegExp(how === 'login' ? 'asked again after the plan\'s limit, as its login changed' : 'asked again after the plan\'s limit, as you wrote to it').test(l.text)), how);
      assert.equal(state.candidates.find((c) => c.id === 'a')?.test?.passed, 3, `${how}: the carried-on result counts`);
    }
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = was;
  }
});

test('what the agents may use: no checks runs Claude with bypassPermissions, and falls back to auto mode where that is refused', async () => {
  const scratch = runsDir();
  const tool = (refuse: boolean): { command: string; args: string } => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-cli-'));
    const args = path.join(dir, 'args.jsonl');
    const ok = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 's' });
    fs.writeFileSync(path.join(dir, 'tool'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(args)}, JSON.stringify(a) + '\\n');
if (${refuse} && a.includes('bypassPermissions')) { process.stderr.write('Error: --permission-mode bypassPermissions is not available: disabled by your organization\\n'); process.exit(1); }
process.stdin.resume();
process.stdin.once('data', () => { process.stdout.write(${JSON.stringify(ok + '\n')}); });
`);
    fs.chmodSync(path.join(dir, 'tool'), 0o755);
    return { command: path.join(dir, 'tool'), args };
  };
  const run = async (access: AgentConfig['access'], refuse = false): Promise<{ result: TurnResult; args: string[][]; notes: string[] }> => {
    const t = tool(refuse);
    const notes: string[] = [];
    const result = await createAgent({ id: 'c', type: 'claude', env: { ANTHROPIC_API_KEY: null }, command: t.command, access }).run({
      prompt: 'hello', cwd: scratch, readOnly: false, timeoutMs: 20000, signal: new AbortController().signal, workspace: scratch, scratchDir: scratch,
      onEvent: () => undefined, onNotice: (n) => void notes.push(n),
    });
    return { result, args: fs.readFileSync(t.args, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]), notes };
  };
  const mode = (a: string[]): string | undefined => a[a.indexOf('--permission-mode') + 1];
  assert.equal(mode((await run('full')).args[0]), 'auto', 'full: everything, approved by the safety check');
  assert.equal(mode((await run(undefined)).args[0]), 'auto');
  assert.equal(mode((await run('restricted')).args[0]), 'acceptEdits');
  const free = await run('unchecked');
  assert.equal(free.result.ok, true, free.result.error);
  assert.deepEqual(free.args.map(mode), ['bypassPermissions'], 'no checks: nothing stands between it and a command');
  // Refused here (a policy): the turn runs anyway, in auto mode, and the run's notes say so once.
  const refused = await run('unchecked', true);
  assert.equal(refused.result.ok, true, refused.result.error);
  assert.deepEqual(refused.args.map(mode), ['bypassPermissions', 'auto']);
  assert.match(refused.notes.join('\n'), /no checks is not allowed here; it continues in auto mode/);
  assert.throws(() => resolveConfig({ ...base, agents: [{ id: 'a', type: 'claude', access: 'everything' }] }), /"access" must be "full", "unchecked" or "restricted"/);
});

test('another model for a seat while the run goes on: its next step uses it, in the same conversation', async () => {
  const seen: { id: string; phase: Phase; model?: string; effort?: string; resume?: string }[] = [];
  let arena!: Arena;
  const configs = new Map<string, AgentConfig>();
  const record = (id: string, phase: Phase, req: TurnRequest): void => {
    const c = configs.get(id)!;
    seen.push({ id, phase, model: req.model ?? c.model, effort: req.model !== undefined ? req.effort : c.effort, resume: req.resume });
  };
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.',
    config: resolveConfig({ ...base, judge: null, agents: [{ id: 'a', type: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' }, { id: 'b', type: 'custom', command: 'x' }] }),
    agentFactory: (config) => {
      configs.set(config.id, config);
      return factory({
        a: (phase, req) => {
          record('a', phase, req);
          if (phase === 'propose') {
            // Changed while its first step runs: that step keeps the model it started with.
            assert.equal(arena.setModel('a', 'claude-opus-5-5', 'high', 'Claude · Opus 5.5 · high'), undefined);
            fix(req.cwd, 'add', 'sub', 'mul');
            return ok('## Approach\nall three');
          }
          return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
        },
        b: (phase, req) => {
          if (phase === 'propose') {
            assert.match(arena.setModel('b', 'other', '') ?? '', /runs a command of its own/, 'a custom tool has its model in its command');
            assert.equal(arena.options().access, 'full');
            assert.deepEqual(arena.setOptions({ access: 'unchecked' }), ['the agents may use everything, with no checks on what they run']);
            assert.deepEqual([configs.get('a')!.access, configs.get('b')!.access], ['unchecked', undefined], 'a custom tool runs as its command says');
            assert.equal(arena.options().access, 'unchecked');
            fix(req.cwd, 'add');
            return ok('## Approach\nadd');
          }
          return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
        },
      })(config);
    },
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  const a = seen.filter((x) => x.id === 'a');
  assert.deepEqual([a[0].phase, a[0].model, a[0].effort], ['propose', 'claude-sonnet-5-5', 'medium']);
  assert.ok(a.length > 1);
  for (const later of a.slice(1)) assert.deepEqual([later.model, later.effort], ['claude-opus-5-5', 'high'], later.phase);
  assert.ok(a.slice(1).some((x) => x.resume === 'a-session'), 'it goes on in the session it had');
  const seat = state.agents.find((x) => x.id === 'a')!;
  assert.deepEqual([seat.label, seat.model, seat.effort], ['Claude · Opus 5.5 · high', 'claude-opus-5-5', 'high']);
  assert.ok(state.log.some((l) => /^You moved a to Claude · Opus 5\.5 · high\. The step it is on finishes on the model it started with/.test(l.text)));
});

test('another tool takes a seat over while the run goes on: same folder, its own session, and a handover of where the seat stood', async () => {
  const calls: { type: string; phase: Phase; resume?: string; prompt: string; cwd: string }[] = [];
  let arena!: Arena;
  let switched = false;
  const script: Script = (phase, req) => {
    if (phase === 'propose') {
      if (calls.filter((c) => c.phase === 'propose').length === 1 && calls[0].type === 'claude' && !switched) {
        switched = true;
        // Codex takes the seat while Claude's first step runs: that step ends with Claude.
        assert.equal(arena.setModel('a', 'gpt-x', 'high', 'Codex · GPT-X · high', { id: 'x', type: 'codex', provider: 'codex', model: 'gpt-x', effort: 'high', label: 'Codex' }), undefined);
      }
      fix(req.cwd, 'add', 'sub', 'mul');
      return ok('## Approach\nall three, in calc.js');
    }
    return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
  };
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', interactive: true,
    config: resolveConfig({ ...base, judge: null, agents: [{ id: 'a', type: 'claude' }, { id: 'b', type: 'custom', command: 'x' }] }),
    agentFactory: (config) => ({
      config,
      async run(req: TurnRequest): Promise<TurnResult> {
        const phase = phaseOf(req.prompt);
        if (config.id === 'a') calls.push({ type: config.type, phase, resume: req.resume, prompt: req.prompt, cwd: req.cwd });
        req.onEvent({ t: Date.now(), kind: 'text', text: `${config.id} ${phase}` });
        const r = config.id === 'a' ? await script(phase, req, 1) : await (async () => {
          if (phase === 'propose') { fix(req.cwd, 'add'); return ok('## Approach\nadd'); }
          return ok(json({ best: 'a', approve: true, blocking: [], comments: '' }));
        })();
        return { sessionId: `${config.type}-session`, ...r };
      },
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(calls[0].type, 'claude');
  const after = calls.slice(1);
  assert.ok(after.length && after.every((c) => c.type === 'codex'), 'every later step of the seat is Codex');
  assert.ok(after.every((c) => c.resume !== 'claude-session'), 'Codex never resumes Claude\'s session');
  assert.match(after[0].prompt, /^# You take over this seat\n\nUntil now a worked in this seat[\s\S]*transcripts\/a\.jsonl[\s\S]*Its last reply was:\n\n## Approach\nall three, in calc\.js\n\nCarry on from where it was/);
  assert.doesNotMatch(after[1]?.prompt ?? '', /# You take over this seat/, 'the handover is read once');
  const seat = state.agents.find((x) => x.id === 'a')!;
  assert.deepEqual([seat.label, seat.type, seat.provider, seat.model, seat.effort], ['Codex · GPT-X · high', 'codex', 'codex', 'gpt-x', 'high']);
  assert.ok(state.log.some((l) => /^You put Codex · GPT-X · high in place of a\. The step it is on finishes with the old tool/.test(l.text)));
});

test('a follow-up given to one agent: the user writes to the one left out, and that calls it in to talk', async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let chatDir = '';
  let arena!: Arena;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Now fix mul too.', parent: 'earlier-run', context: EARLIER, to: 'b', interactive: true,
    config: resolveConfig({ ...base, judge: null, maxRounds: 0, liveTalk: true }),
    agentFactory: factory({
      a: (phase, req) => {
        order.push(`a ${phase}`);
        assert.equal(phase, 'consult');
        assert.match(req.prompt, /The user: Discuss b's fix with b\./);
        post(req.talk!.args[1], { from: 'a', to: 'b', text: 'Looks right to me.' });
        return ok('Told b.');
      },
      b: async (phase, req) => {
        if (phase !== 'propose') return ok(json({ best: 'b', approve: true, blocking: [], comments: '' }));
        chatDir = req.talk!.args[1];
        fix(req.cwd, 'add', 'sub', 'mul');
        await gate;
        return ok('## Approach\nfixed');
      },
    }),
  });
  Arena.hearAfterMs = 100;
  try {
    const done = arena.run();
    while (!chatDir) await new Promise((r) => setTimeout(r, 20));
    const note = arena.say("Discuss b's fix with b.", 'a')!;
    for (let i = 0; i < 200 && !readChat(chatDir).some((m) => m.from === 'a'); i++) await new Promise((r) => setTimeout(r, 50));
    release();
    const state = await done;
    assert.equal(state.status, 'done', state.error);
    assert.deepEqual(order, ['a consult']);
    assert.deepEqual(readChat(chatDir).map((m) => `${m.from}>${m.to}`), ['user>a', 'a>b']);
    assert.match(note.replies?.[0]?.text ?? '', /was called in to talk/);
    assert.equal(note.waiting, undefined, 'it owes no answer beside the talk');
  } finally {
    Arena.hearAfterMs = 8000;
  }
});

// ------------------------------------------------------------- working together

const team = { ...base, style: 'together' };
const soon = async (what: () => boolean, ms = 8000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('waited in vain');
    await new Promise((r) => setTimeout(r, 20));
  }
};
const accept = (o: object = {}): TurnResult => ok(json({ accept: true, fix: [], reasons: 'The calculator adds, subtracts and multiplies correctly now.', risks: [], followups: [], ...o }));

test('working together: the agents make one result at the same time in one folder, and the judge accepts it', async () => {
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  const prompts: Record<string, string> = {};
  const folders = new Set<string>();
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig(team),
    agentFactory: factory({
      a: async (_p, req) => {
        prompts.a = req.prompt;
        folders.add(req.cwd);
        fix(req.cwd, 'add');
        fs.writeFileSync(path.join(req.cwd, 'from-a'), '');
        // Each waits for what the other does meanwhile: neither would end if they took turns.
        await soon(() => fs.existsSync(path.join(req.cwd, 'from-b')));
        fs.rmSync(path.join(req.cwd, 'from-b'));
        return ok('All three operators work now.');
      },
      b: async (_p, req) => {
        prompts.b = req.prompt;
        folders.add(req.cwd);
        await soon(() => fs.existsSync(path.join(req.cwd, 'from-a')));
        fs.rmSync(path.join(req.cwd, 'from-a'));
        fix(req.cwd, 'sub', 'mul');
        fs.writeFileSync(path.join(req.cwd, 'from-b'), '');
        return ok('sub and mul are done.');
      },
      judge: (_p, req) => {
        prompts.judge = req.prompt;
        assert.match(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8'), /exports\.mul = \(a, b\) => a \* b/, 'the judge checks the result where it was made');
        fs.writeFileSync(path.join(req.cwd, 'junk'), 'x');
        return accept({ after: 'Commit it.' });
      },
    }, seen),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(state.style, 'together');
  assert.equal(folders.size, 1, 'one folder for both');
  assert.deepEqual(seen.map((s) => `${s.id}:${s.phase}`).sort(), ['a:propose', 'b:propose', 'judge:judge'], 'nobody builds a second version, reviews or merges');
  assert.deepEqual(state.candidates.map((c) => [c.id, c.author, c.by, c.status]), [['team', 'a', ['a', 'b'], 'ready']]);
  const [c] = state.candidates;
  assert.equal(c.summary, 'All three operators work now.', 'the one who opened writes the report');
  assert.deepEqual([c.test?.passed, c.test?.total], [3, 3]);
  assert.deepEqual(c.changedFiles, ['calc.js']);
  assert.ok(!fs.existsSync(path.join(c.sandbox, 'junk')), 'what the judge wrote is put back');
  assert.deepEqual([state.verdict?.winner, state.verdict?.decidedBy], ['team', 'judge']);
  assert.equal(state.after, 'Commit it.');
  assert.match(prompts.a, /You and b \(`b`\) are doing this together/);
  assert.match(prompts.a, /You open:/);
  assert.match(prompts.b, /a opens with how to split the work/);
  assert.doesNotMatch(prompts.a, /each on their own|Your result is still your own/);
});

test('working together: what the tests or the judge find goes back to the same agents', async () => {
  const again: string[] = [];
  let looks = 0;
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...team, maxRounds: 2 }),
    agentFactory: factory({
      a: (_p, req, n) => {
        if (n > 1) again.push(req.prompt);
        fix(req.cwd, ...(n === 1 ? ['add'] : ['sub', 'mul']));
        if (n === 3) fs.writeFileSync(path.join(req.cwd, 'README.md'), 'How to use it.');
        return ok(`Report ${n}.`);
      },
      b: () => ok('Looked at it.'),
      judge: () => (++looks === 1 ? ok(json({ accept: false, fix: ['There is no README, which was asked for.'], reasons: 'Not complete.' })) : accept()),
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(again.length, 2);
  assert.match(again[0], /The tests do not all pass\.[\s\S]*passes 1 of 3\. Failing: sub, mul/);
  assert.match(again[1], /is not content yet\.[\s\S]*- There is no README/);
  assert.equal(looks, 2, 'the judge is not asked about a result whose tests fail while it can still go back');
  assert.deepEqual(state.checks?.map((c) => [c.by, c.accept]), [['tests', false], ['judge', false], ['judge', true]]);
  assert.equal(state.candidates.length, 1);
  assert.equal(state.candidates[0].summary, 'Report 3.');
  assert.deepEqual(state.candidates[0].changedFiles.sort(), ['README.md', 'calc.js']);
});

test('working together: an agent that had finished is called back when a teammate speaks to it', async () => {
  let woken = '';
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig(team),
    agentFactory: factory({
      a: (_p, req, n) => {
        if (n === 1) {
          fix(req.cwd, 'add');
          return ok('add works.');
        }
        woken = req.prompt;
        fix(req.cwd, 'mul');
        return ok('All of it works.');
      },
      b: async (_p, req) => {
        fix(req.cwd, 'sub');
        await new Promise((r) => setTimeout(r, 300));
        post(req.talk!.args[1], { from: 'b', to: 'a', text: 'mul is still wrong, can you take it?' });
        return ok('sub works.');
      },
      judge: () => accept(),
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.match(woken, /You had finished for the moment\.[\s\S]*b: mul is still wrong, can you take it\?/);
  assert.equal(state.candidates[0].test?.passed, 3);
  assert.equal(state.candidates[0].summary, 'All of it works.');
});

test('working together: a teammate left out of a small follow-up is brought in and builds in the same folder', async () => {
  let joined = '';
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the rest.', parent: 'earlier-run', context: EARLIER, config: resolveConfig(team),
    agentFactory: factory({
      a: async (_p, req) => {
        assert.match(req.prompt, /b \(`b`\) is free\./);
        fix(req.cwd, 'add', 'sub');
        post(req.talk!.args[1], { from: 'a', to: 'b', text: 'Take mul, please.' });
        await soon(() => fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8').includes('a * b'));
        return ok('Done, both of us.');
      },
      b: (_p, req) => {
        joined = req.prompt;
        fix(req.cwd, 'mul');
        return ok('mul is done.');
      },
      judge: (phase) => (phase === 'route' ? ok(json({ handle: 'one', agent: 'a', why: 'small' })) : accept()),
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.match(joined, /You are joining in the middle[\s\S]*a: Take mul, please\.[\s\S]*`calc\.js`/);
  assert.deepEqual(state.candidates.map((c) => [c.id, c.by]), [['team', ['a', 'b']]]);
  assert.equal(state.candidates[0].test?.passed, 3);
});

test('working together: when one agent cannot go on, the other hears it and finishes, with the report', async () => {
  let told = '';
  const state = await new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig(team),
    agentFactory: factory({
      a: () => ({ ok: false, text: '', error: 'crashed' }),
      b: (_p, req, n) => {
        if (n === 1) {
          fix(req.cwd, 'sub', 'mul');
          return ok('My part is done.');
        }
        told = req.prompt;
        fix(req.cwd, 'add');
        return ok('All three work.');
      },
      judge: () => accept(),
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.match(told, /had to stop: crashed\.[\s\S]*Take over what it was on\. You write the report/);
  assert.deepEqual([state.candidates[0].author, state.candidates[0].summary, state.candidates[0].test?.passed], ['b', 'All three work.', 3]);
});

test('working together: an agent that stopped is back at work at once when it gets another model, a message, or is told to try again', async () => {
  await Promise.all(([
    ['Your workspace is out of credits. Ask your workspace owner to refill in order to continue.', 'model'], ['Your workspace is out of credits. Add credits to continue.', 'tool'],
    ['Your workspace is out of credits. Add credits to continue.', 'retry'], ['crashed', 'model'], ['crashed', 'tool'], ['crashed', 'message'], ['crashed', 'retry'],
  ] as const).map(async ([why, how]) => {
    const credits = why !== 'crashed', name = `${why.slice(0, 26)} / ${how}`;
    const prompts: string[] = [];
    let arena!: Arena;
    const a = (): RunState['agents'][number] => arena.state.agents.find((x) => x.id === 'a')!;
    const works = (req: TurnRequest): TurnResult => {
      prompts.push(req.prompt);
      if (prompts.length === 1) return { ok: false, text: '', error: why };
      fix(req.cwd, 'mul');
      return ok('mul is done.');
    };
    arena = new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', interactive: true,
      config: resolveConfig({ ...team, agents: [{ id: 'a', type: 'codex', model: 'gpt-old' }, { id: 'b', type: 'custom', command: 'x' }] }),
      agentFactory: factory({
        a: (_p, req) => works(req),
        b: async (_p, req, n) => {
          if (n > 1) return ok('@stands');
          fix(req.cwd, 'add', 'sub');
          await soon(() => a().stopped !== undefined);
          assert.deepEqual([a().stopped, a().status], [why, credits ? 'idle' : 'failed'], name);
          if (how === 'model') assert.equal(arena.setModel('a', 'gpt-new', '', 'Codex new'), undefined);
          else if (how === 'tool') assert.equal(arena.setModel('a', 'opus', '', 'Claude opus', { id: 'x', type: 'claude', provider: 'claude', model: 'opus', label: 'Claude' } as AgentConfig), undefined);
          else if (how === 'message') arena.say('Take mul.', 'a');
          else assert.ok(arena.retry('a'));
          assert.ok(!/credits|crashed/.test(a().activity), `${name}: what the old model ran into is gone`);
          await soon(() => fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8').includes('a * b'));
          return ok('Done, both of us.');
        },
        judge: () => accept(),
      }),
    });
    const state = await arena.run();
    assert.equal(state.status, 'done', `${name}: ${state.error}`);
    assert.equal(prompts.length, 2, name);
    assert.match(prompts[1], credits ? /# Carry on where you stopped/ : /You were at work here before and had to stop\./, name);
    if (how === 'message') {
      assert.match(prompts[1], /Take mul\./);
      assert.match(state.notes[0].replies?.[0]?.text ?? '', /back at work/);
      assert.equal(state.notes[0].waiting, undefined);
    }
    if (how === 'tool') assert.match(prompts[1], /# You take over this seat/);
    assert.equal(a().stopped, undefined, name);
    assert.equal(state.candidates[0].test?.passed, 3, name);
    assert.equal(arena.retry('a'), false, 'nothing to try again once the run is over');
  }));
});

test('a follow-up that asks for something to be done is carried out in the real project, and nothing there is put back', async () => {
  for (const style of ['together', 'compete']) {
    const ws = makeRepo();
    const where: string[] = [];
    const patch = path.join(runsDir(), 'last.patch');
    fs.writeFileSync(patch, 'x');
    const state = await new Arena({
      workspace: ws, runDir: runsDir(), prompt: 'Commit it.', parent: 'earlier-run', context: EARLIER, config: resolveConfig({ ...team, style }), pending: patch,
      agentFactory: factory({
        a: () => assert.fail('only one agent does it'),
        b: (_p, req) => {
          where.push(req.cwd);
          assert.equal(req.readOnly, false);
          assert.match(req.prompt, /in their real project/);
          assert.match(req.prompt, /is your permission to do it/);
          assert.ok(req.prompt.includes(`git apply --3way ${patch}`));
          fs.writeFileSync(path.join(req.cwd, 'done.txt'), 'yes');
          return ok('Committed as abc123.\n\n```json\n{"applied": true}\n```');
        },
        judge: (phase) => (phase === 'route' ? ok(json({ handle: 'do', agent: 'b', why: 'a commit' })) : assert.fail('nothing to judge')),
      }),
    }).run();
    assert.equal(state.status, 'done', state.error);
    assert.deepEqual(where, [ws]);
    assert.equal(fs.readFileSync(path.join(ws, 'done.txt'), 'utf8'), 'yes');
    assert.equal(fs.readFileSync(path.join(ws, 'notes.txt'), 'utf8'), 'untracked but not ignored\n');
    assert.deepEqual([state.route?.handle, state.reply?.by, state.reply?.text, state.broughtIn, state.candidates.length], ['do', 'b', 'Committed as abc123.', true, 0]);
  }
  // What was asked for with the task before it: done at once, without asking anyone how.
  const ws = makeRepo();
  const seen: { id: string; phase: Phase; readOnly: boolean; resume?: string }[] = [];
  await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Push it.', parent: 'earlier-run', context: EARLIER, config: resolveConfig(team), act: true, to: 'b',
    agentFactory: factory({ a: () => ok(''), b: () => ok('Pushed.'), judge: () => ok('') }, seen),
  }).run();
  assert.deepEqual(seen.map((s) => s.id), ['b']);
});

test('a folder that is not a sandbox is never put back', async () => {
  const ws = makeRepo();
  await assert.rejects(discardChanges(ws), /is not a sandbox of Agent Arena/);
  assert.ok(fs.existsSync(path.join(ws, 'notes.txt')));
});

test('several agents share one live view of the project, and the project itself stays as it is', async (t) => {
  const root = runsDir();
  if (!(await sharedViewWorks(root))) return t.skip('this system cannot share a view');
  const ws = makeRepo();
  const dir = path.join(root, 'team');
  await createSandbox({ workspace: ws, dir, base: 'working', link: [], shared: true });
  await openTogether(dir);
  try {
    const one = runIn(dir, 'sh', ['-c', 'echo one > one.txt; for i in $(seq 50); do [ -e two.txt ] && break; sleep 0.1; done; cat two.txt; pwd'], { keepJobs: true });
    const two = runIn(dir, 'sh', ['-c', 'for i in $(seq 50); do [ -e one.txt ] && break; sleep 0.1; done; cat one.txt; echo two > two.txt; rm notes.txt'], { keepJobs: true });
    const [a, b] = await Promise.all([one, two]);
    assert.deepEqual([a.stdout, b.stdout], [`two\n${fs.realpathSync(ws)}\n`, 'one\n']);
    assert.match((await runIn(dir, 'no-such-command', [])).error ?? '', /no-such-command/);
  } finally {
    await closeTogether(dir);
  }
  const s = await snapshot(dir, 'x');
  assert.deepEqual(s.changedFiles.sort(), ['notes.txt', 'one.txt', 'two.txt']);
  assert.ok(!fs.existsSync(path.join(ws, 'one.txt')) && fs.existsSync(path.join(ws, 'notes.txt')));
});

test('a command Claude\'s safety check refuses is shown to the user, who can let it run in the same step', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-refused-'));
  const tool = path.join(dir, 'claude');
  const denied = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks, continue.';
  fs.writeFileSync(tool, `#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'args'))}, process.argv.slice(2).join(' '));
let mode = 'auto', rest = '';
process.stdin.on('data', (d) => { rest += d; let at; while ((at = rest.indexOf('\\n')) >= 0) { const m = JSON.parse(rest.slice(0, at)); rest = rest.slice(at + 1);
  if (m.type === 'control_request') { mode = m.request.mode; continue; }
  if (/I allow this/.test(m.message.content)) { out({ type: 'result', subtype: 'success', result: 'ran in ' + mode, session_id: 's' }); continue; }
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'gh repo edit --enable-pages' } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: ${JSON.stringify(denied)} }] } });
} });
process.stdin.on('end', () => process.exit(0));
`);
  fs.chmodSync(tool, 0o755);
  const arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Publish it.', interactive: false,
    config: resolveConfig({ agents: [{ id: 'c', type: 'claude', command: tool }], judge: null, limits: { retries: 0 }, writeup: false, branch: false, sandbox: { mode: 'copy' } }),
  });
  const run = arena.run();
  await soon(() => (arena.state.refusals?.length ?? 0) > 0);
  assert.deepEqual(arena.state.refusals!.map((r) => [r.agentId, r.what, r.why, r.status]), [['c', 'gh repo edit --enable-pages', 'Claude\'s safety check stopped it: destructive or unwanted actions.', 'open']]);
  assert.equal(arena.options().access, 'full', 'nothing changes until the user says so');
  assert.ok(arena.allow(1, true));
  const state = await run;
  assert.equal(state.candidates[0].summary, 'ran in bypassPermissions');
  assert.equal(state.refusals![0].status, 'allowed');
  assert.equal(arena.options().access, 'unchecked');
  assert.match(fs.readFileSync(path.join(dir, 'args'), 'utf8'), /--permission-mode auto/);
  assert.equal(refusal('ENOENT: no such file, permission denied'), undefined);
});

test('what the user has let run is never asked again: not while the judge reads, not when the tool still refuses it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-once-'));
  const tool = path.join(dir, 'claude');
  // Refuses two commands in one step. `stuck`: will not take the checks off in a step, and has a rule against the second one.
  fs.writeFileSync(tool, `#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 's', ...o }) + '\\n');
const args = process.argv.slice(2), stuck = args.includes('stuck');
let mode = args[args.indexOf('--permission-mode') + 1], n = 0;
const refuse = (command) => { const id = 't' + ++n;
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: "Claude requested permissions to use Bash, but you haven't granted it yet." }] } }); };
const work = () => { if (mode !== 'bypassPermissions') refuse('one'); if (stuck || mode !== 'bypassPermissions') refuse('two'); };
require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
  if (m.type === 'control_request') {
    if (stuck) return out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Cannot set permission mode' } });
    mode = m.request.mode; return; }
  require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'heard'))}, JSON.stringify([mode, m.message.content]) + '\\n');
  work();
  if (/I allow this|bypass/.test(m.message.content + mode)) out({ type: 'result', subtype: 'success', result: 'ended in ' + mode });
}).on('close', () => process.exit(0));
`);
  fs.chmodSync(tool, 0o755);
  const was = Arena.settleMs;
  Arena.settleMs = 0;
  const go = async (args: string[], eyes = false): Promise<{ state: RunState; heard: [string, string][] }> => {
    fs.rmSync(path.join(dir, 'heard'), { force: true });
    const arena = new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Look it up.', interactive: false,
      config: resolveConfig({ agents: [{ id: 'c', type: 'claude', command: tool, args }], judge: null, limits: { retries: 0 }, writeup: false, branch: false, sandbox: { mode: 'copy' } }),
    });
    if (eyes) {
      const step = (arena as unknown as { turn: (...a: unknown[]) => Promise<TurnResult> }).turn('c', 'ask', 'reading the task', 'I allow this', arena.state.workspace, 'eyes');
      assert.equal((await step).text, 'ended in default');
      return { state: arena.state, heard: [] };
    }
    const run = arena.run();
    await soon(() => arena.state.refusals?.length === 2);
    assert.deepEqual(arena.state.refusals!.map((r) => r.status), ['open', 'open']);
    assert.ok(arena.allow(2, true));
    const asked = new Set<number>();
    const watch = setInterval(() => { for (const r of arena.state.refusals!) if (r.status === 'open') asked.add(r.id); }, 5);
    const state = await run;
    clearInterval(watch);
    assert.deepEqual([[...asked], state.refusals!.length], [[], 2], 'asked once');
    return { state, heard: fs.readFileSync(path.join(dir, 'heard'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as [string, string]) };
  };
  try {
    const plain = await go([]);
    assert.deepEqual(plain.state.refusals!.map((r) => r.status), ['allowed', 'allowed']);
    assert.match(plain.heard[1][1], /I allow this[^]*- one\n- two/, 'one press covers all that was refused');
    assert.equal(plain.state.candidates[0].summary, 'ended in bypassPermissions');

    // The step cannot take the checks off: what was refused runs in the next one, and what is refused there too is over.
    const stuck = await go(['stuck']);
    assert.deepEqual(stuck.state.refusals!.map((r) => [r.what, r.status]), [['one', 'allowed'], ['two', 'blocked']]);
    assert.equal(stuck.heard[stuck.heard.length - 1][0], 'bypassPermissions');
    assert.equal(stuck.state.candidates[0].summary, 'ended in bypassPermissions');
    assert.equal(stuck.state.log.filter((l) => /still refuses this: two/.test(l.text)).length, 1);

    // A step that only reads the user's project: nobody could give it more, so nobody is asked.
    assert.equal((await go([], true)).state.refusals, undefined);
  } finally {
    Arena.settleMs = was;
  }
});

test('Codex runs through its app server, and a message reaches it while it works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-codex-'));
  const tool = path.join(dir, 'codex');
  fs.writeFileSync(tool, `#!/usr/bin/env node
if (process.argv[2] !== 'app-server') process.exit(9);
const log = (m) => require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'log'))}, JSON.stringify(m) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let rest = '', turns = 0;
const end = (text) => { out({ method: 'item/completed', params: { threadId: 'th', item: { type: 'agentMessage', text } } });
  out({ method: 'thread/tokenUsage/updated', params: { threadId: 'th', tokenUsage: { total: { inputTokens: 70, outputTokens: 7 } } } });
  out({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu' + turns, status: 'completed' } } }); };
process.stdin.on('data', (d) => { rest += d; let at; while ((at = rest.indexOf('\\n')) >= 0) { const m = JSON.parse(rest.slice(0, at)); rest = rest.slice(at + 1); log(m);
  if (m.method === 'initialize') out({ id: m.id, result: {} });
  else if (m.method === 'thread/start' || m.method === 'thread/resume') out({ id: m.id, result: { thread: { id: 'th' } } });
  else if (m.method === 'turn/start') { turns++; out({ id: m.id, result: { turn: { id: 'tu' + turns } } });
    if (turns > 1) end('took it in'); else out({ method: 'item/started', params: { threadId: 'th', item: { type: 'commandExecution', command: "/bin/bash -lc 'npm test'" } } });
    out({ id: 77, method: 'item/tool/requestUserInput', params: {} }); }
  else if (m.method === 'turn/steer') { const text = m.params.input[0].text;
    if (text === 'too late') { out({ id: m.id, error: { message: 'no active turn' } }); end('the reply'); }
    else out({ id: m.id, result: { turnId: 'tu1' } }); }
} });
process.stdin.on('end', () => process.exit(0));
`);
  fs.chmodSync(tool, 0o755);
  const events: string[] = [];
  let put: ((t: string) => boolean) | undefined;
  const agent = createAgent({ id: 'x', type: 'codex', command: tool, effort: 'high' });
  const r = await agent.run({
    prompt: 'Go.', cwd: dir, readOnly: false, resume: 'th', before: { inputTokens: 50, outputTokens: 5 }, model: 'gpt-x', effort: 'low', timeoutMs: 10_000, signal: new AbortController().signal, workspace: dir, scratchDir: dir,
    onEvent: (e) => events.push(`${e.kind} ${e.text}`),
    live: (p) => {
      put = p;
      assert.equal(p('hello'), true);
      assert.equal(p('too late'), true);
    },
  });
  assert.deepEqual([r.ok, r.text, r.sessionId, r.usage?.inputTokens, r.totals?.outputTokens], [true, 'the reply', 'th', 20, 7]);
  assert.equal(put!('after the end'), false);
  assert.ok(events.includes('tool npm test'), events.join('\n'));
  const log = fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.filter((m) => m.method === 'turn/steer').map((m) => [m.params.expectedTurnId, m.params.input[0].text]), [['tu1', 'hello'], ['tu1', 'too late']]);
  const starts = log.filter((m) => m.method === 'turn/start');
  assert.deepEqual(starts.map((m) => [m.params.input[0].text, m.params.effort]), [['Go.', 'low'], ['too late', 'low']], 'a message the turn did not take is not lost');
  const open = log.find((m) => m.method === 'thread/resume');
  assert.deepEqual([open.params.threadId, open.params.model, open.params.sandbox, open.params.approvalPolicy], ['th', 'gpt-x', 'danger-full-access', 'never']);
  assert.ok(log.some((m) => m.id === 77 && m.error), 'a question to the editor is answered, so Codex does not wait for ever');
});

test('Claude\'s models are read from Claude Code itself: names, efforts, and older ones apart', () => {
  const was = { ...CLAUDE_NAMES };
  const list = readClaudeOffers([
    { value: 'default', displayName: 'Default (recommended)', description: 'Opus 9.1 · For complex work' },
    { value: 'opus', displayName: 'Opus', description: 'Opus 9.1 · For complex work', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
    { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', description: 'Fastest for quick answers', overflow: true, supportsEffort: false },
  ], 'opus');
  assert.deepEqual(list, [
    { id: '', label: 'Default', note: 'your Claude Code setting, Opus 9.1', efforts: undefined },
    { id: 'opus', label: 'Opus 9.1', note: 'for complex work', efforts: ['low', 'high'], older: undefined },
    { id: 'claude-haiku-4-5', label: 'Haiku 4.5', note: undefined, efforts: [], older: true },
  ]);
  assert.equal(CLAUDE_NAMES.opus, 'Opus 9.1');
  Object.assign(CLAUDE_NAMES, was);
});

test('a glance at a teammate shows the last things it did', () => {
  const run = runsDir();
  fs.mkdirSync(path.join(run, 'transcripts'));
  const line = (kind: string, text: string): string => JSON.stringify({ t: Date.now() - 5000, kind, text }) + '\n';
  fs.writeFileSync(path.join(run, 'transcripts', 'b.jsonl'), line('info', 'skip') + line('tool', 'npm test') + line('result', 'exit 1:  two\nfailed') + '{"cut');
  assert.deepEqual(glance(path.join(run, 'chat'), 'b'), ['5 s ago, ran: npm test', '5 s ago, got: exit 1: two failed']);
  assert.deepEqual(glance(path.join(run, 'chat'), 'nobody'), []);
});

// ------------------------------------------------------------- understood first, and the board

/** A judge that is not a command of the user's own can be held to reading, so it reads the request first. */
const reader = { ...team, judge: { id: 'judge', type: 'claude' } };
const branches = (ws: string): string[] => sh(ws, 'git', 'for-each-ref', '--format=%(refname:short)', 'refs/heads/arena').trim().split('\n').filter(Boolean);

test('the request is read first, in the project itself, before anything is set up: a quick question makes no copy and no branch', async () => {
  const ws = makeRepo();
  const looked: string[] = [];
  const state = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'What is a closure?', interactive: true, config: resolveConfig(reader),
    agentFactory: factory({
      judge: (phase, req) => {
        assert.equal(phase, 'intake');
        looked.push(req.cwd);
        assert.equal(req.eyesOnly, true, 'it can read there and nothing else');
        assert.match(req.prompt, /the user's real project/);
        return ok('A function that keeps the variables around it.\n\n```json\n{"name": "What a closure is", "answer_now": true, "project": false, "questions": []}\n```');
      },
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual(looked, [ws]);
  assert.deepEqual([state.reply?.by, state.reply?.text, state.title], ['judge', 'A function that keeps the variables around it.', 'What a closure is']);
  assert.ok(!fs.existsSync(state.sandboxRoot), 'nothing was copied');
  assert.deepEqual(branches(ws), []);
  assert.equal(state.start, undefined);
});

test('a request that has nothing to do with the project gets an empty folder, and the project is left alone', async () => {
  const ws = makeRepo();
  const made: string[] = [];
  const state = await new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Write a haiku generator.', interactive: true, config: resolveConfig(reader),
    agentFactory: factory({
      a: (_p, req) => {
        made.push(...fs.readdirSync(req.cwd).filter((f) => !f.startsWith('.')));
        assert.match(req.prompt, /has nothing to do with the project the user has open/);
        fs.writeFileSync(path.join(req.cwd, 'haiku.js'), 'console.log("five seven five")\n');
        return ok('It writes haiku.');
      },
      b: () => ok('Looks right.'),
      judge: (phase) => (phase === 'intake' ? ok('You want a small script that writes haiku.\n\n```json\n{"name": "Haiku generator", "project": false, "questions": []}\n```') : accept()),
    }),
  }).run();
  assert.equal(state.status, 'done', state.error);
  assert.deepEqual([state.away, state.brief, state.title], [true, 'You want a small script that writes haiku.', 'Haiku generator']);
  assert.deepEqual(made, [], 'none of the project is in there');
  assert.deepEqual(state.candidates[0].changedFiles, ['haiku.js']);
  assert.equal(state.candidates[0].test, undefined, 'the project\'s tests say nothing about it');
  assert.deepEqual(branches(ws), []);
});

test('work on the project starts from a branch with its state as it is now, and the result goes on that branch', async () => {
  const ws = makeRepo();
  const mine = '// half-done\n' + CALC;
  fs.writeFileSync(path.join(ws, 'calc.js'), mine);
  let during = '';
  const run = (last: () => TurnResult): Promise<RunState> => new Arena({
    workspace: ws, runDir: runsDir(), prompt: 'Fix the calculator, please, all of it.', interactive: true, config: resolveConfig(reader),
    agentFactory: factory({
      a: (_p, req) => {
        during = branches(ws).map((b) => sh(ws, 'git', 'show', `${b}:calc.js`)).join('');
        assert.equal(fs.readFileSync(path.join(req.cwd, 'calc.js'), 'utf8'), mine);
        const r = last();
        if (r.ok) fix(req.cwd, 'add', 'sub', 'mul');
        return r;
      },
      b: last,
      judge: (phase) => (phase === 'intake' ? ok('The operators are mixed up.\n\n```json\n{"name": "Fix the operators", "questions": []}\n```') : accept()),
    }),
  }).run();
  const state = await run(() => ok('Done.'));
  assert.equal(state.status, 'done', state.error);
  assert.equal(during, mine, 'the branch holds what was not committed, before anyone changed anything');
  assert.deepEqual([state.start?.name, state.start?.withUncommitted, state.branch?.name], ['arena/fix-the-operators', true, 'arena/fix-the-operators']);
  assert.deepEqual(branches(ws), ['arena/fix-the-operators'], 'one branch, not two');
  assert.match(sh(ws, 'git', 'show', 'arena/fix-the-operators:calc.js'), /half-done\n.*a \+ b;/);
  assert.equal(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8'), mine, 'the user\'s own files stay');
  assert.deepEqual(fs.readdirSync(state.sandboxRoot).filter((f) => !f.startsWith('.')), ['team'], 'one folder for everyone, the judge too');

  const lost = await run(() => ({ ok: false, text: '', error: 'no' }));
  assert.equal(lost.status, 'failed');
  assert.equal(lost.start?.gone, true);
  assert.deepEqual(branches(ws), ['arena/fix-the-operators'], 'nothing came of it, so its branch is gone again');
});

/** One agent's session with the talk server: calls one after another, as an agent makes them. */
function desk(dir: string, me: string, labels: Record<string, string>) {
  const server = path.join(__dirname, '..', 'engine', 'talkserver.js');
  const p = spawn(process.execPath, [server, dir, me, JSON.stringify(Object.entries(labels).map(([id, label]) => ({ id, label }))), 'board']);
  const waiting = new Map<number, (text: string) => void>();
  let rest = '', n = 0;
  p.stdout.on('data', (c) => {
    rest += c;
    for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) {
      const m = JSON.parse(rest.slice(0, at)) as { id: number; result?: { content: { text: string }[] } };
      rest = rest.slice(at + 1);
      waiting.get(m.id)?.(m.result?.content[0].text ?? '');
    }
  });
  return {
    use: (name: string, args: object = {}): Promise<string> => new Promise((r) => {
      waiting.set(++n, r);
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    }),
    leave: (): void => void p.stdin.end(),
  };
}

test('waiting for an answer ends the moment something is said, also when it was put in front of the agent directly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-listen-'));
  const a = desk(dir, 'a', { a: 'Claude', b: 'Codex' });
  const timed = async (args: object): Promise<[string, number]> => {
    const t = Date.now();
    return [await a.use('listen', args), Date.now() - t];
  };
  try {
    // The engine hands a message over in the turn itself and notes it as heard: `listen` must not sit the wait out.
    setTimeout(() => {
      const m = post(dir, { from: 'b', to: 'a', text: 'Ready for review.' });
      markSeen(dir, 'a', [m.id]);
      nudge(dir, 'a');
    }, 600);
    const [said, took] = await timed({ wait_seconds: 20 });
    assert.match(said, /^Something was just said to you/);
    assert.ok(took < 4000, `it waited ${took} ms`);
    // Once: the next wait is a wait again. A message from long before is not news either.
    fs.writeFileSync(path.join(dir, 'nudge-a'), String(Date.now() - 60_000));
    const [none, waited] = await timed({ wait_seconds: 1 });
    assert.match(none, /^Nobody said anything/);
    assert.ok(waited >= 900);
    // Handed over while the call was on its way.
    nudge(dir, 'a');
    assert.ok((await timed({ wait_seconds: 20 }))[1] < 2000);
  } finally {
    a.leave();
  }
});

test('the board: cards are put up, weighed, picked by one and closed, and the others hear it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-board-'));
  const labels = { a: 'Claude', b: 'Codex' };
  const [a, b] = [desk(dir, 'a', labels), desk(dir, 'b', labels)];
  try {
    assert.match(await a.use('suggest', { title: 'Cache the config', why: 'It is parsed on every call.' }), /^Card 1 is up\.\n\nThe board:\n {2}1\. \[open, from you\] Cache the config/);
    assert.match(await b.use('suggest', { title: 'cache the config' }), /^That card is up already: number 1/);
    assert.match(await b.use('weigh', { card: 1, view: 'against', why: 'The file changes while it runs; see watch.ts.' }), /Meanwhile they said:\n\nClaude \(to everyone\): \(puts up card 1\) Cache the config: It is parsed on every call\./);
    assert.match(await a.use('listen'), /^Codex \(to everyone\): \(is against card 1, "Cache the config"\) The file changes/);
    // Both reach for it: one has it, the other is told so.
    const picked = await Promise.all([a.use('pick', { card: 1 }), b.use('pick', { card: 1 })]);
    assert.equal(picked.filter((x) => x.startsWith('You are on card 1')).length, 1);
    assert.equal(picked.filter((x) => / is on card 1 already/.test(x)).length, 1);
    const [on, off] = picked[0].startsWith('You are') ? [a, b] : [b, a];
    if (on === a) assert.match(picked[0], /Not everyone agrees[^]*Codex: The file changes/, 'a doubt is put in front of whoever takes it');
    assert.match(await on.use('close', { card: 1, result: 'Cached by modification time: 40 ms down to 2.' }), /^Card 1 is closed/);
    assert.match(await off.use('listen'), /\(closes card 1, "Cache the config"\) Cached by modification time/);
    assert.match(await off.use('pick', { card: 1 }), /closed already/);
    assert.match(await off.use('pick', { card: 7 }), /There is no card 7/);
    const cards = cardsOf(readChat(dir));
    assert.deepEqual(cards.map((c) => [c.n, c.by, c.status, c.views.map((v) => `${v.by} ${v.stance}`), c.result]), [[1, 'a', 'done', ['b against'], 'Cached by modification time: 40 ms down to 2.']]);
    // One steps into what the other is thinking.
    assert.match(await b.use('guide', { to: 'Claude', thought: 'The race must be in the parser.', advice: 'It is in the writer: line 40 flushes before the lock.' }), /^Claude has it in front of them/);
    assert.match(await a.use('listen'), /Codex: \(on what you were thinking, "The race must be in the parser\."\) It is in the writer/);
  } finally {
    a.leave();
    b.leave();
  }
});

test('what the judge sends back goes up as cards, the user can put one up too, and whoever leaves frees theirs', async () => {
  let chat = '';
  let arena!: Arena;
  arena = new Arena({
    workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig(team),
    agentFactory: factory({
      a: async (_p, req, n) => {
        chat = req.talk!.args[1];
        assert.equal(req.talk!.args[4], 'board');
        if (n === 1) {
          fix(req.cwd, 'add', 'sub');
          assert.ok(arena.putCard('Say what changed in the README'));
          await soon(() => (arena.state.cards?.length ?? 0) === 1);
          post(chat, { from: 'a', to: 'all', text: '', card: { op: 'take', n: 1 } });
          post(chat, { from: 'a', to: 'all', text: 'It says so now.', card: { op: 'done', n: 1 } });
          return ok('Two of three work.');
        }
        assert.match(req.prompt, /Each point is a new card on the board/);
        fix(req.cwd, 'mul');
        const card = arena.state.cards!.find((c) => c.status === 'open')!;
        post(chat, { from: 'a', to: 'all', text: '', card: { op: 'take', n: card.n } });
        post(chat, { from: 'a', to: 'all', text: 'mul multiplies.', card: { op: 'done', n: card.n } });
        return ok('All three work.');
      },
      b: () => ok('Checked.'),
      judge: (_p, _req, n) => (n === 1 ? ok(json({ accept: false, fix: ['Multiplication still adds: mul(2, 3) gives 5, and it should give 6.'], reasons: 'Not yet.', risks: [], followups: [] })) : accept()),
    }),
  });
  const state = await arena.run();
  assert.equal(state.status, 'done', state.error);
  assert.equal(arena.putCard('Too late'), false);
  const cards = state.cards!;
  assert.deepEqual(cards[0] && [cards[0].by, cards[0].title, cards[0].who, cards[0].status], ['user', 'Say what changed in the README', 'a', 'done']);
  assert.ok(cards.some((c) => (c.by === 'judge' || c.by === 'tests') && c.status === 'done' && /mul/i.test(`${c.title} ${c.why}`)), JSON.stringify(cards));
});

test('while they work, each hears what goes through the other\'s mind, once, and only in the middle of its own step', async () => {
  const was = Arena.mindEveryMs;
  Arena.mindEveryMs = 100;
  try {
    const got: string[] = [];
    const thinks = (minds: boolean): Promise<RunState> => new Arena({
      workspace: makeRepo(), runDir: runsDir(), prompt: 'Fix the calculator.', config: resolveConfig({ ...team, minds }),
      agentFactory: factory({
        a: async (_p, req) => {
          req.onEvent({ t: Date.now(), kind: 'thinking', text: 'The operators look swapped; I bet the tests were written against the wrong file.' });
          await new Promise((r) => setTimeout(r, 900));
          fix(req.cwd, 'add', 'sub', 'mul');
          return ok('Done.');
        },
        b: async (_p, req) => {
          req.live?.((text) => { got.push(text); return true; });
          await new Promise((r) => setTimeout(r, 800));
          return ok('Fine.');
        },
        judge: () => accept(),
      }),
    }).run();
    const state = await thinks(true);
    assert.equal(state.status, 'done', state.error);
    assert.equal(got.length, 1, 'the same thought is passed on once');
    assert.match(got[0], /^\[What a is thinking right now\]\n\nThe operators look swapped[^]*needs no reply[^]*`guide`/);
    got.length = 0;
    assert.equal((await thinks(false)).status, 'done');
    assert.deepEqual(got, []);
  } finally {
    Arena.mindEveryMs = was;
  }
});

test('reading in the user\'s own project: Claude gets only tools that read, Codex a read-only sandbox', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-eyes-'));
  const claude = path.join(dir, 'claude');
  fs.writeFileSync(claude, `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'args'))}, JSON.stringify(process.argv.slice(2)));
process.stdin.on('data', () => {}); process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'read', session_id: 's' }) + '\\n');
process.stdin.on('end', () => process.exit(0));
`);
  fs.chmodSync(claude, 0o755);
  const req = { prompt: 'Read.', cwd: dir, readOnly: true, eyesOnly: true, timeoutMs: 10_000, signal: new AbortController().signal, workspace: dir, scratchDir: dir, onEvent: () => {}, talk: { command: 'node', args: ['x'] } };
  const r = await createAgent({ id: 'c', type: 'claude', command: claude, access: 'unchecked' } as AgentConfig).run(req as unknown as TurnRequest);
  assert.equal(r.text, 'read', r.error);
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args'), 'utf8')) as string[];
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default', 'also when the agents run without checks');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read,Glob,Grep,WebFetch,WebSearch', 'the web is for reading too: nobody is asked for it');
  assert.match(args[args.indexOf('--disallowedTools') + 1], /Bash/);
  assert.ok(args.includes('--strict-mcp-config') && !args.includes('--mcp-config'));
});

test('a long command does not keep Claude from hearing the others, and its turn stays open until the command is through', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-long-'));
  const claude = path.join(dir, 'claude');
  // Ends its turn while the command it was moved off is still running, then goes on with what came of it.
  fs.writeFileSync(claude, `#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 's', ...o }) + '\\n');
const quick = process.argv.includes('quick');
let said = 0;
require('readline').createInterface({ input: process.stdin }).on('line', () => {
  if (said++) return out({ type: 'assistant', message: { content: [{ type: 'text', text: 'heard it' }] } });
  out({ type: 'system', subtype: 'task_started', task_id: 't1' });
  out({ type: 'system', subtype: 'task_updated', task_id: 't1', patch: quick ? { status: 'completed' } : { is_backgrounded: true } });
  out({ type: 'result', subtype: 'success', result: quick ? 'limit ' + process.env.BASH_MAX_TIMEOUT_MS : 'The sweep is still running.', usage: { output_tokens: 5 } });
  if (quick) return;
  setTimeout(() => {
    out({ type: 'system', subtype: 'task_updated', task_id: 't1', patch: { status: 'completed' } });
    out({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed' });
    out({ type: 'result', subtype: 'success', result: 'The best of the sweep is 12 units.', usage: { output_tokens: 7 } });
  }, 300);
}).on('close', () => process.exit(0));
`);
  fs.chmodSync(claude, 0o755);
  const turn = (args: string[], talk: boolean, heard: string[] = []): Promise<TurnResult> => createAgent({ id: 'c', type: 'claude', command: claude, args } as AgentConfig).run({
    prompt: 'Go.', cwd: dir, readOnly: false, timeoutMs: 10_000, signal: new AbortController().signal, workspace: dir, scratchDir: dir,
    onEvent: (e: { text: string }) => heard.push(e.text), ...(talk ? { talk: { command: 'node', args: ['x'] } } : {}),
    live: (say: (text: string) => boolean) => { setTimeout(() => say('Are you there?'), 100); },
  } as unknown as TurnRequest);
  const heard: string[] = [];
  const r = await turn([], true, heard);
  assert.equal(r.text, 'The best of the sweep is 12 units.', r.error);
  assert.equal(r.usage?.outputTokens, 12, 'both parts of the turn are counted');
  assert.ok(heard.includes('heard it'), 'it can be spoken to while it waits');
  assert.match((await turn(['quick'], true)).text, /^limit \d+$/);
  assert.equal((await turn(['quick'], false)).text, 'limit ' + process.env.BASH_MAX_TIMEOUT_MS, 'on its own, commands take as long as they take');
});

test('a new Claude model or family is used by itself: Auto takes its strengths from what Claude Code offers now', () => {
  const offer = (value: string, description: string, overflow = false): Record<string, unknown> => ({ value, displayName: value, description, overflow, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] });
  const names = { ...CLAUDE_NAMES };
  try {
    // A newer model of a family: the family name stays, what it is called follows.
    const next = readClaudeOffers([offer('default', 'Opus 6 · For complex work'), offer('opus', 'Opus 6 · For complex work'), offer('fable', 'Fable 5.2 · For your toughest challenges'), offer('sonnet', 'Sonnet 5.6 · Most efficient'), offer('haiku', 'Haiku 5.5 · Fastest')]);
    assert.equal(next.find((m) => m.id === 'opus')?.label, 'Opus 6');
    assert.deepEqual(tiersFor('claude', '', [], undefined, next)?.strong, { model: 'fable', effort: 'high', label: 'Fable 5.2' });
    // A family nobody had heard of, for the hardest work.
    const saga = readClaudeOffers([offer('opus', 'Opus 6 · For complex work'), offer('saga', 'Saga 1 · For your toughest challenges'), offer('fable', 'Fable 5.2 · For long work'), offer('sonnet', 'Sonnet 5.6 · Most efficient'), offer('haiku', 'Haiku 5.5 · Fastest')]);
    const tiers = tiersFor('claude', '', [], undefined, saga)!;
    assert.deepEqual(tiers.strong, { model: 'saga', effort: 'high', label: 'Saga 1' });
    const seat = { id: 'c', type: 'claude', model: 'auto', tiers } as AgentConfig;
    assert.equal(chooseFor(seat, 'propose', DEFAULT_ROUTING)?.choice.model, 'saga');
    assert.equal(chooseFor(seat, 'propose', DEFAULT_ROUTING, [tiers.strong!])?.choice.model, 'opus', 'at its limit, Opus stands in');
    // An account without Fable or Haiku: the next model has the place from the start.
    const few = tiersFor('claude', '', [], undefined, readClaudeOffers([offer('opus', 'Opus 6 · For complex work'), offer('sonnet', 'Sonnet 5.6 · Most efficient'), offer('claude-fable-5', 'Fable 5', true)]))!;
    assert.deepEqual([few.strong?.model, few.balanced?.model, few.cheap?.model], ['opus', 'sonnet', 'sonnet']);
    assert.equal(tiersFor('claude')?.strong?.model, 'fable', 'as long as Claude Code has not answered');
  } finally {
    Object.assign(CLAUDE_NAMES, names);
  }
});

test('a commit message and PR text carry no line about the tool that wrote them', () => {
  assert.equal(withoutCredit('Fix the median\n\nEven lists took the upper one.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\nCo-Authored-By: Claude <noreply@anthropic.com>'), 'Fix the median\n\nEven lists took the upper one.');
  const kept = 'Add the Claude adapter\n\nThe table is generated by codex-models.ts.\n\nCo-authored-by: Dana <dana@example.com>';
  assert.equal(withoutCredit(kept), kept, 'a person, and a change that is about such a tool, stay');
});
