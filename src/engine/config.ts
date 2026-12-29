import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEFAULT_ROUTING, JOBS, TIERS, tiersFor } from './routing';
import type { AgentConfig, ArenaConfig, Job, Tier } from './types';

export const CONFIG_FILE = '.arena.json';

export const DEFAULT_CONFIG: ArenaConfig = {
  agents: [],
  judge: undefined,
  ask: 'always',
  mode: 'solve',
  style: 'together',
  maxRounds: 2,
  discussion: 'unlimited',
  talkLimit: 0,
  watch: 'peers',
  watchEverySec: 180,
  grace: 0,
  peerVote: true,
  liveTalk: true,
  minds: true,
  subagents: true,
  lead: 'auto',
  routing: { ...DEFAULT_ROUTING },
  writeup: true,
  branch: true,
  apply: 'approve',
  test: { command: '', timeoutSec: 1800, passScore: 0.5, parallel: false },
  sandbox: { mode: 'auto', base: 'working', link: ['node_modules', '.venv', 'venv'], setupTimeoutSec: 900 },
  limits: { agentTimeoutSec: 0, retries: 1, diffChars: 40000 },
};

/** What `Agent Arena: Create Config` writes. Every key is optional in a real file. */
export const SAMPLE_CONFIG = {
  '//': 'Every key is optional. Leave "agents" out to use every agent tool found on this machine; the panel lets you pick models per run.',
  ask: 'always',
  mode: 'solve',
  '// style': 'together (default): the agents work on one result at the same time, in one folder, sharing the work and talking as they go; the judge checks it. compete: each builds its own, they review each other, and the best wins or is combined. discussion, watch, grace, peerVote and lead matter only when they compete.',
  style: 'together',
  maxRounds: 2,
  '// discussion': 'After the reviews the agents talk to each other, one at a time. "unlimited": for as long as they have something to settle. A number: at most that many messages each. 0 turns it off.',
  discussion: 'unlimited',
  '// talkLimit': 'Stops a conversation that has no limit of its own after this many messages. 0: no stop (the agents, the judge or you end it).',
  talkLimit: 0,
  '// watch': 'While the agents work, each on its own: "peers" (default) has them look at each other every watchEverySec seconds and say so when one is going off course. "off": nobody sees another\'s work before the reviews.',
  watch: 'peers',
  watchEverySec: 180,
  '// grace': 'Once one result passes every test, how long the others still get, as a multiple of the time that result took (at least a minute). Whoever has not finished by then is stopped and the run goes on without it. 0: wait for every agent.',
  grace: 0,
  '// liveTalk': 'While they work at the same time, the agents can talk to each other directly (say and listen tools), as colleagues in one room would: to split the work, ask, warn, agree. A message reaches a Claude agent inside its step at once.',
  '// peerVote': 'At the end each agent ranks every finished result, its own included. Without a judge their ranking picks the winner; with one, the judge must say why if it picks another.',
  peerVote: true,
  liveTalk: true,
  '// minds': 'Working together, each agent hears what goes through its teammates\' minds while they think, about once a minute, and can step in and guide them. A few lines each time.',
  minds: true,
  '// subagents': 'true (default): an agent may start subagents of its own, as it can when you run it yourself; several at once can use up a plan\'s limit in minutes. false: each seat is one agent.',
  subagents: true,
  '// lead': 'Who writes the common solution: auto (the judge decides whether and who), best, judge, or an agent id.',
  lead: 'auto',
  '// routing': 'For seats whose model is "auto": how strong a model each step gets (strong, balanced, cheap).',
  routing: { ...DEFAULT_ROUTING },
  writeup: true,
  '// branch': 'Put the winning result on a new branch (arena/...) when the run ends. Your files and your current branch are not touched.',
  branch: true,
  '// apply': 'Once a result is picked: approve (you are asked before it goes into your project), auto (it is applied by itself), manual (nobody picks; you choose among the results).',
  apply: 'approve',
  test: { command: '', timeoutSec: 1800, report: '', junit: '', passScore: 0.5, parallel: false },
  '// sandbox': 'mode: auto (the agents share the project folder, each with its own layer of changes, where the system can do that; else a copy each), shared, or copy.',
  sandbox: { mode: 'auto', base: 'working', link: ['node_modules', '.venv', 'venv'], setup: '', setupTimeoutSec: 900 },
  limits: { agentTimeoutSec: 0, retries: 1, diffChars: 40000 },
};

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkAgent(raw: unknown, where: string): AgentConfig {
  if (!isObject(raw)) throw new Error(`${where}: must be an object`);
  const id = raw.id;
  if (typeof id !== 'string' || !ID.test(id)) {
    throw new Error(`${where}: "id" must be letters, digits, "-" or "_" (at most 32)`);
  }
  const type = raw.type;
  if (type !== 'claude' && type !== 'codex' && type !== 'custom') {
    throw new Error(`${where} (${id}): "type" must be "claude", "codex" or "custom"`);
  }
  if (type === 'custom' && (typeof raw.command !== 'string' || !raw.command)) {
    throw new Error(`${where} (${id}): a custom agent needs "command"`);
  }
  if (raw.args !== undefined && !(Array.isArray(raw.args) && raw.args.every((a) => typeof a === 'string'))) {
    throw new Error(`${where} (${id}): "args" must be a list of strings`);
  }
  if (raw.env !== undefined && !isObject(raw.env)) throw new Error(`${where} (${id}): "env" must be an object`);
  if (raw.access !== undefined && raw.access !== 'full' && raw.access !== 'unchecked' && raw.access !== 'restricted') {
    throw new Error(`${where} (${id}): "access" must be "full", "unchecked" or "restricted"`);
  }
  if (raw.subagents !== undefined && typeof raw.subagents !== 'boolean') throw new Error(`${where} (${id}): "subagents" must be true or false`);
  const agent = { ...(raw as unknown as AgentConfig) };
  if (raw.tiers !== undefined) {
    if (!isObject(raw.tiers)) throw new Error(`${where} (${id}): "tiers" must be an object`);
    for (const [k, v] of Object.entries(raw.tiers)) {
      if (!TIERS.includes(k as Tier)) throw new Error(`${where} (${id}): "tiers" may hold strong, balanced and cheap, not "${k}"`);
      if (!isObject(v) || typeof v.model !== 'string') throw new Error(`${where} (${id}): tiers.${k} needs a "model"`);
    }
  }
  if (agent.model === 'auto' && !agent.tiers) {
    agent.tiers = tiersFor(type);
    if (!agent.tiers) throw new Error(`${where} (${id}): "model": "auto" needs "tiers" (a model for strong, balanced and cheap) for this kind of agent`);
  }
  return agent;
}

/** Fill a partial config with defaults and reject what cannot run. */
export function resolveConfig(raw: unknown): ArenaConfig {
  if (raw !== undefined && !isObject(raw)) throw new Error('The config must be a JSON object');
  const r = (raw ?? {}) as Record<string, unknown>;
  const d = DEFAULT_CONFIG;

  const agents = r.agents === undefined ? d.agents : r.agents;
  if (!Array.isArray(agents)) throw new Error('"agents" must be a list (leave it out to use every agent tool found)');
  const checked = agents.map((a, i) => checkAgent(a, `agents[${i}]`));
  const judge =
    r.judge === undefined ? d.judge : r.judge === null || r.judge === false ? null : checkAgent(r.judge, 'judge');
  const ask = r.ask ?? d.ask;
  if (ask !== 'never' && ask !== 'start' && ask !== 'always') throw new Error('"ask" must be "never", "start" or "always"');
  const ids = new Set<string>();
  for (const a of [...checked, ...(judge ? [judge] : [])]) {
    if (ids.has(a.id)) throw new Error(`Agent id "${a.id}" is used twice`);
    ids.add(a.id);
  }

  const mode = r.mode ?? d.mode;
  if (mode !== 'solve' && mode !== 'discuss') throw new Error('"mode" must be "solve" or "discuss"');
  const style = r.style ?? d.style;
  if (style !== 'together' && style !== 'compete') throw new Error('"style" must be "together" or "compete"');
  const maxRounds = r.maxRounds ?? d.maxRounds;
  if (typeof maxRounds !== 'number' || !Number.isInteger(maxRounds) || maxRounds < 0 || maxRounds > 10) {
    throw new Error('"maxRounds" must be a whole number from 0 to 10');
  }
  const discussion = r.discussion ?? d.discussion;
  if (discussion !== 'unlimited' && (typeof discussion !== 'number' || !Number.isInteger(discussion) || discussion < 0 || discussion > 100)) {
    throw new Error('"discussion" must be "unlimited" or a whole number from 0 to 100');
  }
  const lead = r.lead ?? d.lead;
  if (typeof lead !== 'string') throw new Error('"lead" must be "auto", "best", "judge" or an agent id');
  if (!['auto', 'best', 'judge'].includes(lead) && checked.length > 0 && !checked.some((a) => a.id === lead)) {
    throw new Error(`"lead" names "${lead}", which is not one of the agents`);
  }

  const routing: Record<Job, Tier> = { ...d.routing };
  if (r.routing !== undefined) {
    if (!isObject(r.routing)) throw new Error('"routing" must be an object');
    for (const [k, v] of Object.entries(r.routing)) {
      if (!JOBS.includes(k as Job)) throw new Error(`"routing" has no step "${k}" (steps: ${JOBS.join(', ')})`);
      if (!TIERS.includes(v as Tier)) throw new Error(`"routing.${k}" must be strong, balanced or cheap`);
      routing[k as Job] = v as Tier;
    }
  }
  const writeup = r.writeup ?? d.writeup;
  if (typeof writeup !== 'boolean') throw new Error('"writeup" must be true or false');
  const branch = r.branch ?? d.branch;
  if (typeof branch !== 'boolean') throw new Error('"branch" must be true or false');
  const apply = r.apply ?? d.apply;
  if (apply !== 'auto' && apply !== 'approve' && apply !== 'manual') throw new Error('"apply" must be auto, approve or manual');

  const section = <T extends object>(key: string, def: T): T => {
    const v = r[key];
    if (v === undefined) return { ...def };
    if (!isObject(v)) throw new Error(`"${key}" must be an object`);
    const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x !== null));
    return { ...def, ...clean } as T;
  };
  const test = section('test', d.test);
  test.command = typeof test.command === 'string' ? test.command.trim() : '';
  const sandbox = section('sandbox', d.sandbox);
  if (!Array.isArray(sandbox.link)) throw new Error('"sandbox.link" must be a list of paths');
  if (sandbox.mode !== 'auto' && sandbox.mode !== 'shared' && sandbox.mode !== 'copy') throw new Error('"sandbox.mode" must be auto, shared or copy');
  const limits = section('limits', d.limits);
  for (const [name, v] of [
    ['test.timeoutSec', test.timeoutSec],
    ['sandbox.setupTimeoutSec', sandbox.setupTimeoutSec],
    ['limits.diffChars', limits.diffChars],
  ] as const) {
    if (typeof v !== 'number' || !(v > 0)) throw new Error(`"${name}" must be a positive number`);
  }
  // 0: an agent's turn has no time limit, as when you run the agent yourself.
  if (typeof limits.agentTimeoutSec !== 'number' || !(limits.agentTimeoutSec >= 0)) throw new Error('"limits.agentTimeoutSec" must be 0 (no limit) or a number of seconds');
  if (typeof limits.retries !== 'number' || limits.retries < 0) throw new Error('"limits.retries" must be 0 or more');

  const talkLimit = r.talkLimit ?? d.talkLimit;
  if (typeof talkLimit !== 'number' || !Number.isInteger(talkLimit) || talkLimit < 0 || talkLimit === 1 || talkLimit > 10000) {
    throw new Error('"talkLimit" must be 0 (no stop) or a whole number from 2 to 10000');
  }
  const watch = r.watch ?? d.watch;
  if (watch !== 'off' && watch !== 'peers') throw new Error('"watch" must be "off" or "peers"');
  const watchEverySec = r.watchEverySec ?? d.watchEverySec;
  if (typeof watchEverySec !== 'number' || !(watchEverySec > 0) || watchEverySec > 86400) throw new Error('"watchEverySec" must be a number of seconds above 0');
  const peerVote = r.peerVote ?? d.peerVote;
  if (typeof peerVote !== 'boolean') throw new Error('"peerVote" must be true or false');
  const minds = r.minds ?? d.minds;
  if (typeof minds !== 'boolean') throw new Error('"minds" must be true or false');
  const liveTalk = r.liveTalk ?? d.liveTalk;
  if (typeof liveTalk !== 'boolean') throw new Error('"liveTalk" must be true or false');
  const grace = r.grace ?? d.grace;
  if (typeof grace !== 'number' || !(grace >= 0) || grace > 100) throw new Error('"grace" must be 0 (wait for every agent) or a number up to 100: how many times as long as the first passing result took');
  const subagents = r.subagents ?? d.subagents;
  if (typeof subagents !== 'boolean') throw new Error('"subagents" must be true or false');
  return { agents: checked, judge, ask, mode, style, maxRounds, discussion, talkLimit, watch, watchEverySec, grace, peerVote, liveTalk, minds, subagents, lead, routing, writeup, branch, apply, test, sandbox, limits };
}

/** Read `<workspace>/.arena.json`; a missing file means defaults. */
export function loadConfig(workspace: string, file?: string): ArenaConfig {
  const p = file ?? path.join(workspace, CONFIG_FILE);
  if (!fs.existsSync(p)) {
    if (file) throw new Error(`Config file not found: ${file}`);
    return resolveConfig(undefined);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`${p} is not valid JSON: ${(e as Error).message}`);
  }
  return resolveConfig(raw);
}

export function agentLabel(a: AgentConfig): string {
  return a.label || a.id;
}
