import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { createAgent } from './agents';
import { agentLabel } from './config';
import { asBool, asStringList, extractJson, withoutJson } from './json';
import { knownLimits, rememberLimit, type KnownLimit } from './limits';
import { cardsOf, markSeen, nudge, post, readChat, spoken, unheard, type ChatMessage, type Mate } from './talkserver';
import { calledSkills, installedSkills, withSkills, type Skill } from './skills';
import { tail } from './proc';
import {
  acceptPrompt, actPrompt, afterLimitPrompt, againPrompt, answerPrompt, consultPrompt, handPrompt, hearPrompt, intakePrompt, joinPrompt, judgePrompt, rankPrompt, mergePrompt, mindPrompt, moderatePrompt, outcomePrompt, parseQuestions, peerAfterPrompt, peerPrompt, planPrompt, proposePrompt, reviewPrompt, reworkPrompt, routePrompt, steerPrompt, talkPrompt, togetherPrompt, triagePrompt, votePrompt, wakePrompt, watchPrompt, writeupPrompt,
  type AgentPicture, type PromptContext, type SteerInputs,
} from './prompts';
import { JOB_LABEL, TIERS, chooseFor, describeChoice, fallbackFor, isAuto, limitNames, limitReached, modelLimit, modelRefused, sameChoice } from './routing';
import {
  branchSlug, closeTogether, createSandbox, dropBranch, defaultSandboxRoot, discardChanges as dropNow, folderOf, hasChanges as dirtyNow, isShared, markBase, openTogether, pathIn, peek, resultBranch, runIn, startBranch,
  sandboxExists, shareable, sharedViewWorks, snapshot as recordNow,
} from './sandbox';
import { compareCandidates, lostCases, peerPick, rank } from './score';
import { runTests as testNow } from './tests';
import { UNWATCHED_TALK_LIMIT } from './types';
import type {
  Attached,
  Attachment,
  Agent, AgentConfig, LiveOptions, Ranking, AgentFactory, AgentState, ArenaConfig, ArenaEvent, Candidate, Job, ModelChoice, PhaseName, PhaseState,
  NoteReply, PeerRemark, RunState, SessionTotals, StepUsage, StreamItem, TalkMessage, TurnControl, TurnRequest, TurnResult, Usage, UserNote, UserQuestion, Verdict, Vote, Refusal,
} from './types';

export interface ArenaOptions {
  workspace: string;
  /** Where the run's record goes: state, transcripts, patches, test logs. */
  runDir: string;
  config: ArenaConfig;
  prompt: string;
  runId?: string;
  /** Replaces the real agent CLIs (tests). */
  agentFactory?: AgentFactory;
  /**
   * Where limits of one model are remembered between runs (`defaultLimitsFile()`), so a run does not
   * start on a model an earlier run found at its limit. Left out: nothing is remembered.
   */
  limitsFile?: string;
  /** What came before in the same conversation; given to every agent along with the prompt. */
  context?: string;
  /** Id of the run this one follows up on. */
  parent?: string;
  /** Files, folders and text the user attached. Every agent finds them in its copy. */
  attachments?: Attachment[];
  /**
   * Someone is there to answer: the judge may put questions to the user, and the run waits on
   * `answer()`. false: the judge is never asked for questions.
   */
  interactive?: boolean;
  /**
   * The user wants the agents to discuss the prompt among themselves: they talk to each other, one
   * at a time, the judge sums it up, and nothing is built. Needs at least two agents.
   */
  talk?: boolean;
  /**
   * The run before this one was stopped (or failed) before it had a result: each agent carries on in
   * the folder it worked in then, and in its session, instead of starting again from the project.
   */
  carryOn?: boolean;
  /**
   * Who a follow-up is for, when the user named someone: an agent's id (it alone works on it), the
   * judge's id (the judge answers it itself unless files must change), or `all` (every agent works
   * on it). Unset, or an id not in the run: the judge decides, as it always has.
   */
  to?: string;
  /**
   * Copies and sessions left by earlier runs of this conversation, by agent id and by session key.
   * A discussion carries on in them, so each agent still has what it built and what it said.
   */
  carry?: { copies?: Record<string, string>; sessions?: Record<string, string>; sessionTotals?: Record<string, SessionTotals> };
  /** Something to do in the real project rather than to build (commit it, start it): one agent does it, nobody is asked how to handle it. */
  act?: boolean;
  /** The patch of the last result of this conversation, when it is not in the project yet. */
  pending?: string;
}

/** The folder of a team whose question has nothing to do with the open project. */
const ASIDE = 'aside';

/**
 * What happens in one sandbox happens one thing at a time: a turn, a test run, a record of its
 * changes. An answer to the user is a turn beside the run's own steps, so it waits here for the
 * step that is using the same folder, and no step starts in the middle of it.
 */
const lanes = new Map<string, Promise<void>>();
function alone<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const mine = (lanes.get(dir) ?? Promise.resolve()).then(fn, fn);
  const after = mine.then(() => undefined, () => undefined);
  lanes.set(dir, after);
  void after.then(() => {
    if (lanes.get(dir) === after) lanes.delete(dir);
  });
  return mine;
}
/** A span of time the way a person says it: "40 s", "3 min", "1 h 5 min". */
function minutes(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 90) return `${sec} s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}
const snapshot = (dir: string, label: string): ReturnType<typeof recordNow> => alone(dir, () => recordNow(dir, label));
const hasChanges = (dir: string): Promise<boolean> => alone(dir, () => dirtyNow(dir));
/** Put a folder back as it was before a turn that was not to change it. */
const discardChanges = (dir: string): Promise<boolean> => alone(dir, () => dropNow(dir));
const runTests = (o: Parameters<typeof testNow>[0]): ReturnType<typeof testNow> => alone(o.sandbox, () => testNow(o));

/** The steps of a run, as the judge is told where the run is. */
const STEP_WORDS: Record<PhaseName, string> = {
  setup: 'getting the project ready for the agents',
  ask: 'questions to the user',
  propose: 'each agent works on its own result',
  test: 'the test command runs on each result',
  review: 'the agents review each other',
  discuss: 'the agents talk to each other',
  summary: 'the discussion is summed up',
  plan: 'deciding whether the results are combined',
  merge: 'one agent writes the common result',
  vote: 'the agents vote on the common result',
  rank: 'the agents rank every result',
  judge: 'the result is named',
  writeup: 'the commit message is written',
  act: 'an agent does what the user asked in the real project',
};

/** What an agent does in a step, as far as another agent looking at it is concerned. */
const ACTS = new Set<StreamItem['kind']>(['text', 'thinking', 'tool', 'result']);
/** A look at another agent is a short turn: it does not get the time a step of the run gets. */
const LOOK_TIMEOUT_SEC = 300;

/** A commit message or PR text is the user's own: the line some tools sign it with is taken off. */
export function withoutCredit(text: string): string {
  return text.split('\n').filter((l) => !/^\W*(?:generated|created|written|made) (?:with|by|using) \W*(?:claude|codex|chatgpt|gemini|copilot|cursor|openai|anthropic|an? ai\b)/i.test(l.trim()) && !/^co-authored-by:.*(?:claude|codex|anthropic|openai|gemini|copilot|cursor|noreply@)/i.test(l.trim())).join('\n').trim();
}
/** The key under which a free-text message answers all of the judge's questions at once. */
const ANSWER_TEXT = '\u0000message';

/** Seats that draw on one account's allowance: the same tool run the same way. A custom agent stands for itself. */
const accountOf = (a: AgentConfig): string => (a.type === 'custom' ? `custom:${a.id}` : `${a.type}:${a.command ?? ''}`);

/**
 * Which login an agent's tool uses now: a fingerprint of the file it keeps it in. It changes when the
 * user logs in with another account. undefined for a tool whose login is not known here.
 */
function loginOf(a: AgentConfig): string | undefined {
  const file = a.type === 'codex'
    ? path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')
    : a.type === 'claude'
      ? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json')
      : undefined;
  if (!file) return undefined;
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return 'none';
  }
}

class Stopped extends Error {
  constructor() {
    super('stopped');
  }
}

/** An attachment larger than this is not copied into every agent's folder. */
const ATTACH_LIMIT = 200 * 1024 * 1024;
const SKIP_IN_ATTACHED = new Set(['.git', 'node_modules', '__pycache__', '.venv']);

/** Bytes under a path, counted only as far as `limit` needs. */
async function sizeOf(p: string, limit: number): Promise<number> {
  const st = await fs.promises.lstat(p);
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const name of await fs.promises.readdir(p)) {
    if (SKIP_IN_ATTACHED.has(name)) continue;
    total += await sizeOf(path.join(p, name), limit - total);
    if (total > limit) break;
  }
  return total;
}

export function newRunId(now = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, costUsd: 0, planUsd: 0, turns: 0 });

/**
 * One run: every agent proposes in its own copy, the harness scores each proposal, the agents
 * review each other, one of them writes the common solution, the others vote on it, and a judge
 * (or the scoreboard) names the winner. Nothing touches the workspace; the caller applies a patch
 * when the user says so.
 *
 * Emits `event` with an ArenaEvent.
 */
export class Arena extends EventEmitter {
  readonly state: RunState;
  private readonly config: ArenaConfig;
  /** Who works on the task. A follow-up the judge gives to one agent leaves only that one. */
  private contestants: AgentConfig[];
  /** Who the user sent a follow-up to: see `ArenaOptions.to`. */
  private readonly to: string | undefined;
  /** The attachments are in the copies made so far, and named in the task. */
  private attached = false;
  private readonly agents = new Map<string, Agent>();
  private readonly sandboxes = new Map<string, string>();
  private readonly sessions = new Map<string, string>();
  /** By session id: what its tool had reported for the whole session by the end of its last turn. */
  private readonly totals = new Map<string, SessionTotals>();
  /** The least time a slow agent is still given once another's result passes every test (see `grace`). */
  static graceFloorMs = 60_000;
  /** Messages often come several in a row: a finished agent hears them together, once the newest is this old. */
  static hearAfterMs = 8_000;
  /** The same for agents who work together: a colleague turns round at once. */
  /** How often, at most, an agent hears what goes through its teammates' minds. */
  static mindEveryMs = 60_000;
  /** A command refused this soon after the checks came off was on its way before that. */
  static settleMs = 1500;
  static wakeAfterMs = 1_500;
  /** How often an agent is called back within one round of joint work: a conversation that goes in circles ends here. */
  static wakeLimit = 25;
  /** How long an agent working alone waits, once its plan's limit stopped it, for another login or a message. */
  static limitWaitMs = 15 * 60_000;
  private readonly aborter = new AbortController();
  /** Agents still on their first result, each with what stops it when the others are done waiting for it (see `grace`). */
  private readonly cuts = new Map<string, AbortController>();
  /** Seats that say for themselves whether they may start subagents: the run's setting does not change them. */
  private readonly ownSubagents = new Set<string>();
  /** How the agents are made: also for a seat that another tool takes over during the run. */
  private readonly factory: AgentFactory;
  /** For a seat another tool took over: who had it. Its first step there opens with a handover, since the conversation stays with the old tool. */
  private readonly handoff = new Map<string, string>();
  /** Each seat's last reply: what is handed over when another tool takes the seat. */
  private readonly lastReply = new Map<string, string>();
  /** Per account: the models that reached a limit of their own in this run (lower-case names). */
  private readonly limited = new Map<string, string[]>();
  private readonly limitsFile: string | undefined;
  /** Where the agents' line to each other keeps what was said (`talkserver`). */
  private readonly chatDir: string;
  /** Messages of that line already taken into the run. */
  private readonly chatSeen = new Set<string>();
  private chatTimer: NodeJS.Timeout | undefined;
  /** Proposals tested while the others still worked, and not changed since: the test step does not run them again. */
  private readonly early = new Set<Candidate>();
  /** How many questions were settled before the reviews: what is settled after them may bear on the merge. */
  private settledBeforeReview = 0;
  /** Agents still taking part: their copy exists and their proposal turn succeeded. */
  private readonly alive = new Set<string>();
  private readonly ctx: PromptContext;
  private turnNo = 0;
  private consensus: string | undefined;
  private readonly judge: AgentConfig | null;
  private readonly interactive: boolean;
  private resolveAnswer: ((answers: Record<string, string> | null) => void) | undefined;
  /** Models an account turned down during this run, by agent: a seat on auto stops asking for them. */
  private readonly refused = new Map<string, ModelChoice[]>();
  /** Seats with a fixed model that the account refused: they run on a stand-in for the rest of the run. */
  private readonly fellBack = new Set<string>();
  private readonly attachments: Attachment[];
  /** Names already used under `.arena/attachments/`, so two attachments never share one. */
  private readonly attachedNames = new Set<string>();
  /** Questions the agents raised for the user in review, waiting for the judge to sort them. */
  private readonly raised: { agentId: string; question: string }[] = [];
  /** This run is a discussion the user asked for (from the start, or because the judge read the follow-up that way). */
  private talking: boolean;
  private readonly carryOn: boolean;
  /**
   * Every agent of the team, also those a follow-up was not given to. They stay on the line: a message
   * to one that is not working brings it in to talk (it gives its view; it builds nothing).
   */
  private readonly team: AgentConfig[];
  /** Agents brought in to talk while they were not working: each one's loop of turns. */
  private readonly called = new Map<string, Promise<void>>();
  /** Skills the user called for in the task (`/caveman`, `$caveman`): every agent gets them, each in its own way. */
  private readonly skills: Skill[];
  /** Turns whose agent is running now. A stopped run waits a little for them, to keep their sessions. */
  private readonly inflight = new Set<Promise<TurnResult>>();
  private readonly carry: { copies: Record<string, string>; sessions: Record<string, string> };
  /** Agents working in a copy an earlier run left: it is restored only if it was clean before the turn. */
  private readonly borrowed = new Set<string>();
  /** Whether this run's agents share the project folder; decided when the first sandbox is made. */
  private sharing?: Promise<boolean>;
  /** Set while the agents are talking to each other: who takes part. What the user says then is a turn of the conversation. */
  private speakers: string[] | undefined;
  /** The last things each agent did, for the judge to look at when the user asks what is going on. */
  private readonly recent = new Map<string, StreamItem[]>();
  /** The kind of step each agent last did in a folder: its answer to the user carries on in that session. */
  private readonly lastJob = new Map<string, Job>();
  /** Answers to the user that are still being written. The run does not close before they are in. */
  private readonly answering = new Set<Promise<void>>();
  /** The run's own work is over: no new message is taken. */
  private closing = false;
  /**
   * Agents whose own result is finished while others still build theirs, with the messages each
   * said its result has to change for. An instruction that reaches one of them reworks its result.
   */
  private readonly standby = new Map<string, UserNote[]>();
  /** Agents inside a step whose tool takes a message while it works: how to hand it one. */
  private readonly live = new Map<string, (text: string, quietly?: boolean) => boolean>();
  /** What an agent was handed inside its step and has not answered yet, by the message's number. */
  private readonly handed = new Map<string, Map<number, { note: UserNote; marked: boolean; done: (answer: string | undefined) => void }>>();
  /** The user asked for the conversation to be closed. */
  private wrap = false;
  /** Agents inside the step that makes their own result, and when each began it. Only these are looked at by the others. */
  private readonly building = new Map<string, number>();
  /** When each agent was last looked at by another. */
  private readonly looked = new Map<string, number>();
  /** Remarks handed to an agent inside its step and not answered yet, by agent. */
  private readonly offered = new Map<string, Set<number>>();
  /** Accounts that have used up what their plan allows, with what the tool said. Their seats are not called again in this run. */
  private readonly spent = new Map<string, string>();
  /** The login each spent account had when it reached its limit: another login is another account. */
  private readonly spentLogin = new Map<string, string | undefined>();
  /** Agents whose step a usage limit cut off, waiting to carry on; what the user wrote to them meanwhile. */
  private readonly paused = new Map<string, UserNote[]>();
  /** How many looks in a row each agent could not take. */
  private readonly lookFails = new Map<string, number>();
  /** The agents work on one result together (see `ArenaConfig.style`). */
  private readonly together: boolean;
  /** With `together`: the folder they all work in, once it is made. */
  private common: string | undefined;
  private making: Promise<string> | undefined;
  /** With `together`: who is at work on the result now. */
  private crew: { ids: string[]; lead: string; result: Candidate; reports: Map<string, string>; busy: Set<string>; out: Set<string>; tasks: Promise<void>[]; open: boolean; round: number; error?: unknown } | undefined;
  /** Messages that were given to the agents another way: they are shown, not handed over again. */
  private readonly quiet = new Set<string>();
  /** An agent working in the real project (`do`): nothing there is ever recorded or put back. */
  private acting: string | undefined;
  private readonly act: boolean;
  private readonly pending: string | undefined;
  /** For an agent inside a step: how to change what it may use without waiting for its next one. */
  private readonly controls = new Map<string, TurnControl>();
  /** When the checks came off in the middle of this run. */
  private freedAt = 0;
  /** Refused commands that wait for their agent's next step, by the refusal's id. */
  private readonly nextStep = new Set<number>();

  constructor(opts: ArenaOptions) {
    super();
    this.config = opts.config;
    this.contestants = this.config.agents.filter((a) => a.enabled !== false);
    this.team = [...this.contestants];
    this.together = this.config.style === 'together' && this.team.length > 1;
    // Working together is talking to each other: there is no such thing without the line.
    if (this.together) this.config.liveTalk = true;
    this.act = opts.act === true;
    this.pending = opts.pending;
    this.judge = this.config.judge ?? null;
    this.interactive = opts.interactive === true;
    this.attachments = opts.attachments ?? [];
    this.talking = opts.talk === true;
    this.carryOn = opts.carryOn === true && !this.talking;
    this.skills = calledSkills(`${opts.prompt}\n${opts.context ?? ''}`, installedSkills(opts.workspace));
    this.to = opts.to;
    this.limitsFile = opts.limitsFile;
    this.carry = { copies: opts.carry?.copies ?? {}, sessions: opts.carry?.sessions ?? {} };
    for (const [key, session] of Object.entries(this.carry.sessions)) this.sessions.set(key, session);
    for (const [session, t] of Object.entries(opts.carry?.sessionTotals ?? {})) this.totals.set(session, t);
    if (!this.contestants.length) throw new Error('No agent is enabled for this run');
    if (this.talking && this.contestants.length < 2) throw new Error('A discussion needs at least two agents');
    const ids = [...this.contestants, ...(this.judge ? [this.judge] : [])].map((a) => a.id);
    const twice = ids.find((id, i) => ids.indexOf(id) !== i);
    if (twice) throw new Error(`Agent id "${twice}" is used twice`);
    if (!opts.prompt.trim()) throw new Error('The prompt is empty');
    const factory = (this.factory = opts.agentFactory ?? createAgent);
    const all = [...this.contestants, ...(this.judge ? [this.judge] : [])];
    // A seat that does not say whether it may start subagents goes by the run's setting.
    for (const a of all) {
      if (a.subagents !== undefined) this.ownSubagents.add(a.id);
      this.agents.set(a.id, factory({ ...a, subagents: a.subagents ?? (this.config.subagents || undefined) }));
    }

    const id = opts.runId ?? newRunId();
    const testCommand = this.config.mode === 'solve' ? this.config.test.command : '';
    const agentState = (a: AgentConfig, role: AgentState['role']): AgentState => ({
      id: a.id, label: agentLabel(a), type: a.type, role, provider: a.provider ?? a.type, model: a.model ?? '', effort: a.effort ?? '',
      status: 'idle', activity: '', usage: emptyUsage(), auto: isAuto(a), models: [],
    });
    this.state = {
      id,
      parent: opts.parent,
      kind: this.talking ? 'talk' : undefined,
      style: this.together ? 'together' : 'compete',
      prompt: opts.prompt,
      mode: this.config.mode,
      workspace: path.resolve(opts.workspace),
      runDir: path.resolve(opts.runDir),
      sandboxRoot: path.resolve(this.config.sandbox.root ? path.join(this.config.sandbox.root, id) : defaultSandboxRoot(id)),
      testCommand,
      startedAt: Date.now(),
      status: 'running',
      phases: [],
      agents: [
        ...this.contestants.map((a) => agentState(a, 'contestant')),
        ...(this.judge ? [agentState(this.judge, 'judge')] : []),
      ],
      candidates: [],
      reviews: [],
      votes: [],
      talk: [],
      routing: this.config.routing,
      clarifications: [],
      notes: [],
      log: [],
    };
    this.ctx = {
      task: opts.context ? `${opts.prompt.trim()}\n\n${opts.context.trim()}` : opts.prompt,
      mode: this.config.mode,
      workspace: this.state.workspace,
      testCommand,
      diffChars: this.config.limits.diffChars,
      labels: Object.fromEntries(all.map((a) => [a.id, agentLabel(a)])),
      clarifications: this.state.clarifications,
      talk: this.state.talk!,
      liveTalk: this.config.liveTalk && this.team.length > 1,
      team: this.team.map((a) => a.id),
      together: this.together,
    };
    this.chatDir = path.join(this.state.runDir, 'chat');
    for (const dir of ['transcripts', 'patches', 'tests', 'turns', 'scratch']) {
      fs.mkdirSync(path.join(this.state.runDir, dir), { recursive: true });
    }
  }

  stop(): void {
    this.aborter.abort();
  }

  /**
   * Close the conversation the agents are having: whoever is speaking finishes, then the run goes
   * on to what comes next. false when nobody is talking.
   */
  wrapUp(): boolean {
    if (!this.speakers || this.state.status !== 'running') return false;
    this.wrap = true;
    return true;
  }

  /** The user's reply to `state.pending`: answers by question id, or null to let the agents decide. */
  answer(answers: Record<string, string> | null): void {
    const resolve = this.resolveAnswer;
    this.resolveAnswer = undefined;
    resolve?.(answers);
  }

  /**
   * Something the user says while the run is going. An agent that is working gets it as soon as its
   * current turn ends, in the same session, and redoes its reply; every later turn carries it too.
   * While the agents are talking to each other it is a turn of their conversation instead: nobody
   * redoes anything, the next speaker reads it, and an agent it is put to answers next.
   * `to`: one agent's id, or `all`. Returns undefined when the run is over or the text is empty.
   */
  say(text: string, to = 'all', attachments: Attachment[] = []): UserNote | undefined {
    const body = text.trim() || (attachments.length ? 'See what I attached.' : '');
    if (!body || this.state.status !== 'running' || this.closing || this.aborter.signal.aborted) return undefined;
    const target = this.state.agents.some((a) => a.id === to) ? to : 'all';
    // Written straight to an agent that reached its plan's limit: the user may have made room for it, so it is asked again.
    const seat = this.agents.get(target);
    if (seat && this.spent.has(accountOf(seat.config))) this.usableAgain(accountOf(seat.config), 'you wrote to it');
    const note: UserNote = { id: 0, t: Date.now(), text: body, to: target, seenBy: [] };
    const deliver = (): void => {
      if (this.state.status !== 'running' || this.aborter.signal.aborted) return;
      note.id = this.state.notes.length + 1;
      this.state.notes.push(note);
      const shown = note.attached?.length ? `${body}\n(attached: ${note.attached.map((x) => x.name).join(', ')})` : body;
      // Not working in this run: what the user writes to it calls it in, to talk with those who are.
      if (this.leftOut().includes(target)) {
        note.seenBy.push(target);
        note.replies = [{ t: Date.now(), by: target, text: 'was called in to talk with the agents working on this; what they say is under "The agents are talking while they work".', auto: true }];
        this.stream(target, 'user', shown);
        post(this.chatDir, { from: 'user', to: target, text: note.attachedText ? `${body}\n\n${note.attachedText}` : body });
        this.readChat();
        this.changed();
        return;
      }
      // The run is waiting on the judge's questions: what the user writes to the judge, or to
      // everyone, is the answer. It is settled for the task, and nobody owes a reply to it.
      if (this.resolveAnswer && this.state.pending && this.judge && (target === 'all' || target === this.judge.id)) {
        note.answered = true;
        note.seenBy.push(this.judge.id);
        this.stream(this.judge.id, 'user', shown);
        this.answer({ [ANSWER_TEXT]: note.attachedText ? `${body}\n${note.attachedText}` : body });
        this.changed();
        return;
      }
      const speakers = this.speakers;
      if (speakers && (target === 'all' || speakers.includes(target))) {
        note.inTalk = true;
        // The speakers read it in the conversation, so none of them redoes a reply for it.
        for (const id of speakers) if (target === 'all' || target === id) note.seenBy.push(id);
        const talk = this.state.talk!;
        const spoken = talk.filter((m) => m.from !== 'user').length;
        talk.push({ id: talk.length + 1, t: note.t, round: Math.floor(spoken / speakers.length) + 1, from: 'user', to: target, text: shown, extra: note.attachedText, done: false });
      }
      for (const a of this.state.agents) {
        if (target === 'all' || target === a.id) this.stream(a.id, 'user', shown);
      }
      if (!note.inTalk) {
        // Whoever it is for answers it. What is said to everyone is answered by the judge, who can
        // see all of them; without a judge, by each agent.
        const judge = this.judge?.id;
        const who = target === 'all' ? (judge ? [judge] : this.taking()) : [target];
        // A judge with nothing to do answers at once and has then read it. One in the middle of a
        // step takes it into that step first, as any agent does.
        if (judge && who.includes(judge) && this.agentState(judge).status !== 'working') note.seenBy.push(judge);
        this.expect(note, who);
        // The judge answers what is said to everyone. An agent that can be reached inside its step
        // still gets it now, and not only when that step ends.
        if (target === 'all' && judge) for (const id of this.taking()) this.slip(note, id);
      }
      this.changed();
    };
    if (!attachments.length) {
      deliver();
      return note;
    }
    // The files are copied first: an agent must never be told of an attachment it cannot open yet.
    this.place(attachments).then(
      ({ placed, files, texts }) => {
        if (placed.length) {
          note.attached = placed;
          const parts: string[] = [];
          if (files.length) parts.push('Attached with this message (paths are relative to your working folder unless they start at the root):', ...files);
          for (const x of texts) parts.push(x);
          note.attachedText = parts.join('\n');
        }
        deliver();
      },
      (e: Error) => {
        this.log('warn', `The attachments of a message could not be placed: ${e.message}`);
        deliver();
      },
    );
    return note;
  }
  /** What was said to this agent and bears on its work. A plain question does not: it is answered, and that is all. */
  private notesFor(agentId: string, onlyNew: boolean): UserNote[] {
    return this.state.notes.filter((n) => (n.to === 'all' || n.to === agentId) && !n.ask && !n.answered && n.via !== agentId && !(onlyNew && n.seenBy.includes(agentId)));
  }

  private static noteLines(notes: UserNote[]): string {
    return notes
      .map((n) => `- ${n.via ? 'Put by the judge, on the user\'s behalf: ' : ''}${(n.attachedText ? `${n.text}\n${n.attachedText}` : n.text).replace(/\n/g, '\n  ')}`)
      .join('\n');
  }

  /** Agents of the team this run was not given to (a follow-up for one of them), that can still be called in to talk. */
  private leftOut(): string[] {
    if (!this.config.liveTalk || this.team.length < 2) return [];
    return this.team.map((a) => a.id).filter((id) => !this.contestants.some((c) => c.id === id) && this.agentState(id).status !== 'failed');
  }

  /**
   * Bring an agent that is not working in this run in to talk: what is said to it reaches it in turns
   * of its own, read-only, for as long as the run goes on. It reads what the working agents have done,
   * gives its view with \`say\`, and talks with them; it builds nothing, so the run's result is theirs.
   */
  private callIn(id: string): void {
    if (this.called.has(id) || this.closing || this.state.status !== 'running') return;
    const seat = this.team.find((a) => a.id === id);
    if (this.crew?.open && this.common && seat && !this.crew.ids.includes(id)) {
      // Working together: whoever is brought in sits down at the same desk, and builds as the others do.
      this.agentState(id).skipped = false;
      this.contestants.push(seat);
      this.sandboxes.set(id, this.common);
      this.crew.ids.push(id);
      this.crew.result.by = [...this.crew.ids];
      this.log('info', `${this.ctx.labels[id] ?? id} joins in, in the same folder.`);
      this.crew.tasks.push(this.member(seat, () => this.joining(id)));
      this.changed();
      return;
    }
    const loop = (async (): Promise<void> => {
      const st = this.agentState(id);
      st.skipped = false;
      if (!this.sandboxes.has(id)) {
        const dir = path.join(this.state.sandboxRoot, id);
        this.setAgent(id, 'working', 'joining to talk: opening the project');
        const shared = await (this.sharing ??= this.decideSharing());
        await this.makeFolder(dir, shared);
        this.sandboxes.set(id, dir);
      }
      this.setAgent(id, 'idle', '');
      this.stream(id, 'info', 'Called in to talk: this run was given to the others, and someone wants its view.');
      let quiet = Date.now();
      while (!this.closing && !this.aborter.signal.aborted && this.state.status === 'running') {
        const heard = this.unheardBy(id);
        if (!heard.length) {
          // Nothing said to it for a long while: it leaves the line; a new message calls it in again.
          if (Date.now() - quiet > 20 * 60_000) break;
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        const name = (m: string): string => (m === 'user' ? 'The user' : (this.ctx.labels[m] ?? m));
        const said = heard.map((m) => `${name(m.from)}${m.to === 'all' ? ' (to everyone)' : ''}: ${m.text}`).join('\n\n');
        const workers = await Promise.all(this.taking().map(async (w) => {
          const dir = this.sandboxes.get(w);
          return { id: w, files: dir ? (await peek(dir).catch(() => ({ files: [], more: 0 }))).files : [] };
        }));
        const turn = this.turn(id, 'propose', 'talking with the others', consultPrompt(this.ctx, id, said, workers, this.solving), this.sandboxes.get(id)!, true).then(() => undefined);
        this.answering.add(turn);
        try {
          await turn;
        } finally {
          this.answering.delete(turn);
        }
        this.setAgent(id, 'idle', '');
        quiet = Date.now();
      }
    })()
      .catch((e: Error) => this.stream(id, 'error', `Could not join the conversation: ${e.message}`))
      .finally(() => this.called.delete(id));
    this.called.set(id, loop);
  }

  /**
   * An agent whose step its plan's limit cut off waits, while the others still work (or, working alone,
   * for a while), until its account can be used again: the user logs in with another account, or
   * writes to it. Then what the user wrote meanwhile; undefined when the step closes without it.
   */
  private async untilUsable(a: AgentConfig, busy: Set<string>): Promise<UserNote[] | undefined> {
    // Read each time: the user may put another tool in the seat while it waits.
    const now = (): AgentConfig => this.agents.get(a.id)?.config ?? a;
    const why = this.spent.get(accountOf(now()));
    if (why === undefined) return undefined;
    const notes: UserNote[] = [];
    this.paused.set(a.id, notes);
    const alone = !this.contestants.some((o) => o.id !== a.id && this.sandboxes.has(o.id));
    const until = alone && this.interactive ? Date.now() + Arena.limitWaitMs : 0;
    const name = this.ctx.labels[a.id] ?? a.id;
    this.agentState(a.id).stopped = why.trim();
    this.setAgent(a.id, 'idle', 'stopped at its plan\'s limit');
    this.stream(a.id, 'info', `Stopped at its plan's limit. Log in with another account, pick another model for it, or write to ${name}, and it carries on from here${until ? ` (the run waits ${minutes(Arena.limitWaitMs)} for that)` : ' while the others still work'}.`);
    try {
      for (;;) {
        if (this.aborter.signal.aborted || this.closing) return undefined;
        if (!this.stillOut(now())) return notes;
        const others = [...busy].some((id) => id !== a.id);
        if (!others && Date.now() >= until) return undefined;
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      this.paused.delete(a.id);
      delete this.agentState(a.id).stopped;
    }
  }

  /**
   * An agent that stopped is asked again: it waits at its plan's limit, or had left the others. Where
   * they are still at work it sits down with them at once; between two rounds it is in the next one.
   * `how`: what the user did, for the notes. Returns false when it is not one that stopped.
   */
  private comeBack(id: string, how: string): boolean {
    const seat = this.agents.get(id)?.config;
    if (!seat || this.closing || this.state.status !== 'running') return false;
    this.usableAgain(accountOf(seat), how);
    if (this.paused.has(id)) return true;
    const crew = this.crew;
    if (!crew?.out.delete(id)) return false;
    delete this.agentState(id).stopped;
    this.setAgent(id, 'idle', '');
    if (!crew.open || !this.common) return true;
    const name = this.ctx.labels[id] ?? id;
    this.log('info', `${name} is back at work with the others, as ${how}.`);
    for (const to of crew.ids) if (to !== id && !crew.out.has(to)) post(this.chatDir, { from: id, to, text: `(${name} is back at work here. Tell it where things stand and what it could take over.)` });
    this.readChat();
    crew.tasks.push(this.member(this.contestants.find((a) => a.id === id) ?? seat, () => this.joining(id, true)));
    return true;
  }

  /** The user wants a stopped agent to try again. */
  retry(id: string): boolean {
    return this.comeBack(id, 'you asked for it');
  }

  /** A session to resume: kept last in the map, so the newest key of a seat's folder is its latest conversation. */
  private keepSession(key: string, session: string, by?: Agent): void {
    // A step that ended after another tool took the seat over: its session is the old tool's.
    if (by && this.agents.get(key.split('\n')[0]) !== by) return;
    this.sessions.delete(key);
    this.sessions.set(key, session);
  }

  /**
   * The user picked another model for a seat while the run goes on. Its next step uses it, in the
   * same conversation: the session it had last in each folder is resumed on the new model. A step
   * already running finishes on the model it started with. Returns why it cannot be done, if so.
   */
  setModel(agentId: string, model: string, effort = '', label?: string, tool?: AgentConfig): string | undefined {
    const agent = this.agents.get(agentId);
    if (!agent || this.state.status !== 'running' || this.closing) return 'That agent is not in a run that is going.';
    if (tool && (tool.provider ?? tool.type) !== (agent.config.provider ?? agent.config.type)) return this.takeOver(agentId, tool, label);
    const cfg = agent.config;
    if (cfg.type === 'custom') return `${this.ctx.labels[agentId] ?? agentId} runs a command of its own, with its model in it: pick another model for the next message, under the box.`;
    if (model === 'auto' && !cfg.tiers) return 'This tool cannot pick a model for each step.';
    const st = this.agentState(agentId);
    const was = st.label;
    cfg.model = model || undefined;
    cfg.effort = model === 'auto' ? undefined : effort || undefined;
    this.fellBack.delete(agentId);
    this.refused.delete(agentId);
    st.model = model;
    st.effort = model === 'auto' ? '' : effort;
    st.auto = isAuto(cfg);
    st.using = undefined;
    if (label) {
      st.label = label;
      this.ctx.labels[agentId] = label;
    }
    // The conversation goes on: the latest session of each folder is resumed under the key the new model uses.
    const latest = new Map<string, string>();
    for (const [key, session] of this.sessions) {
      const [id, cwd] = key.split('\n');
      if (id === agentId) latest.set(cwd, session);
    }
    const models = model === 'auto' ? TIERS.map((t) => cfg.tiers?.[t]?.model).filter((m): m is string => m !== undefined) : [''];
    for (const [cwd, session] of latest) for (const m of models) this.keepSession(`${agentId}\n${cwd}\n${m}`, session);
    const now = label ?? describeChoice({ model: model === 'auto' ? 'Auto' : model, effort: st.effort });
    this.log('info', `You moved ${was} to ${now}. ${st.status === 'working' ? 'The step it is on finishes on the model it started with; from its next step it' : 'From its next step it'} uses the new one, in the same conversation.`);
    this.stream(agentId, 'info', `Model changed by you: ${now}, from its next step.`);
    this.afterSwitch(agentId);
    return undefined;
  }

  /**
   * Another tool takes over a seat while the run goes on (Codex for Claude, say). It works in the same
   * folder, from the seat's next step. The conversation cannot move between tools, so it starts a
   * session of its own, and its first step there opens with a handover: who had the seat, its last
   * reply, and where its whole transcript is.
   */
  private takeOver(agentId: string, tool: AgentConfig, label?: string): string | undefined {
    const old = this.agents.get(agentId)!.config;
    const st = this.agentState(agentId);
    const was = st.label;
    const next: AgentConfig = { ...tool, id: agentId, access: old.access ?? tool.access, subagents: old.subagents, label: label ?? tool.label };
    this.agents.set(agentId, this.factory(next));
    st.type = next.type;
    st.provider = next.provider ?? next.type;
    st.model = next.model ?? '';
    st.effort = next.model === 'auto' ? '' : next.effort ?? '';
    st.auto = isAuto(next);
    st.using = undefined;
    const now = label ?? agentLabel(next);
    st.label = now;
    this.ctx.labels[agentId] = now;
    // Its sessions are the old tool's: the new one cannot resume them.
    for (const key of [...this.sessions.keys()]) if (key.startsWith(`${agentId}\n`)) this.sessions.delete(key);
    this.fellBack.delete(agentId);
    this.refused.delete(agentId);
    this.handoff.set(agentId, was);
    const busy = st.status === 'working';
    this.log('info', `You put ${now} in place of ${was}. ${busy ? 'The step it is on finishes with the old tool; from the next step' : 'From its next step'} the new one works in the same folder, with a handover of where it stood.`);
    this.stream(agentId, 'info', `Taken over by ${now}, from its next step.`);
    this.afterSwitch(agentId);
    return undefined;
  }

  /** What stopped the seat, or went wrong in it, was the model or tool it had: the new one starts clean, and at once where it can. */
  private afterSwitch(id: string): void {
    const st = this.agentState(id);
    if (!this.comeBack(id, `you gave it another model`) && st.status === 'failed') this.setAgent(id, 'idle', '');
    this.changed();
  }

  /** What a tool that took a seat over reads first: who had it, its last reply, and where its whole transcript is. */
  private handover(agentId: string, was: string): string {
    const transcript = path.join(this.state.runDir, 'transcripts', `${agentId}.jsonl`);
    const last = this.lastReply.get(agentId);
    return `# You take over this seat

Until now ${was} worked in this seat of the run; the user has put you in its place. Its conversation stays with its own tool, so you start without it, but its work does not: whatever it did is in the folder you work in. Its whole transcript (what it thought, ran and said, one JSON object per line) is at \`${transcript}\`; read the end of it if you need to know where it stood${last ? '. Its last reply was:' : ', for it had not finished a step yet.'}
${last ? `\n${last.length > 6000 ? `…${last.slice(-6000)}` : last}\n` : ''}
Carry on from where it was. Do not start over, and do not undo its work unless it is wrong. Below is what this step asks of you.`;
  }

  /** The agents working in this run. */
  private taking(): string[] {
    return this.contestants.map((a) => a.id).filter((id) => {
      const a = this.agentState(id);
      return a.status !== 'failed' && !a.skipped;
    });
  }

  /** These agents owe the user an answer to `note`. */
  private expect(note: UserNote, ids: string[]): void {
    // An agent whose step a limit cut off carries on with the message, instead of answering it beside the step.
    for (const id of ids.filter((x) => this.paused.has(x))) {
      this.paused.get(id)!.push(note);
      if (!note.seenBy.includes(id)) note.seenBy.push(id);
      (note.replies ??= []).push({ t: Date.now(), by: id, text: 'its step had stopped at its plan\'s limit: it is tried again, and carries on with your message.', auto: true });
    }
    ids = ids.filter((x) => !this.paused.has(x));
    // One that had left the others is back at work with the message, instead of only answering it.
    if (!note.via && !note.ask) {
      for (const id of ids.filter((x) => this.crew?.open && this.crew.out.has(x))) {
        if (!this.comeBack(id, 'you wrote to it')) continue;
        (note.replies ??= []).push({ t: Date.now(), by: id, text: 'had stopped: it is back at work with the others, and starts with your message.', auto: true });
        ids = ids.filter((x) => x !== id);
      }
    }
    if (!ids.length) return this.changed();
    note.waiting = [...ids];
    for (const id of ids) {
      const p: Promise<void> = this.reply(note, id).finally(() => this.answering.delete(p));
      this.answering.add(p);
    }
  }

  /**
   * Hand a message to an agent that is inside a step, where its tool can take one. It reads it as
   * soon as the command it is running ends, and answers in a message of its own before it goes on.
   * undefined when it could not be handed over, or the step ended before the agent answered: the
   * message then reaches it as it always did, when the step ends.
   */
  private hand(note: UserNote, agentId: string): Promise<string | undefined> {
    const put = this.live.get(agentId);
    if (!put) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const mine = this.handed.get(agentId) ?? new Map<number, { note: UserNote; marked: boolean; done: (answer: string | undefined) => void }>();
      this.handed.set(agentId, mine);
      // An instruction that was handed over has been given: the end of the step must not give it again.
      const marked = !note.ask && !note.seenBy.includes(agentId);
      const body = note.attachedText ? `${note.text}\n\n${note.attachedText}` : note.text;
      mine.set(note.id, { note, marked, done: resolve });
      if (!put(handPrompt(this.ctx, { id: note.id, from: note.via, message: body, ask: note.ask === true }))) {
        mine.delete(note.id);
        resolve(undefined);
        return;
      }
      if (marked) note.seenBy.push(agentId);
      if (!(note.handed ??= []).includes(agentId)) note.handed.push(agentId);
      this.changed();
    });
  }

  /** No longer waiting for the agent's answer to a message it was handed. */
  private static unmark(note: UserNote, agentId: string): void {
    note.handed = (note.handed ?? []).filter((x) => x !== agentId);
    if (!note.handed.length) delete note.handed;
  }

  /** The agent's step is over: what it was handed and did not answer goes to it the usual way. */
  private unhand(agentId: string): void {
    const mine = this.handed.get(agentId);
    if (!mine) return;
    this.handed.delete(agentId);
    for (const h of mine.values()) {
      if (h.marked) h.note.seenBy = h.note.seenBy.filter((x) => x !== agentId);
      Arena.unmark(h.note, agentId);
      h.done(undefined);
    }
    this.changed();
  }

  /** Hand over what was said to everyone, with nobody waiting for the answer. What the agent says back is shown under the message. */
  private slip(note: UserNote, agentId: string): void {
    if (!this.live.has(agentId) || note.seenBy.includes(agentId)) return;
    const p: Promise<void> = this.hand(note, agentId)
      .then((text) => {
        if (!text) return;
        (note.replies ??= []).push({ t: Date.now(), by: agentId, text });
        this.changed();
      })
      .finally(() => this.answering.delete(p));
    this.answering.add(p);
  }

  /** The agent's folder, once it has one. undefined when it will not get one in this run. */
  private async placeOf(id: string): Promise<string | undefined> {
    for (;;) {
      if (this.acting === id) return this.state.workspace;
      const dir = this.sandboxes.get(id);
      if (dir) return dir;
      const a = this.agentState(id);
      if (this.aborter.signal.aborted || this.closing || a.status === 'failed' || a.skipped) return undefined;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /**
   * One agent's answer to something said during the run. The judge, who has nothing to do while
   * the agents work, answers at once, in a turn of its own beside the run's steps. An agent in the
   * middle of a step answers inside that step where its tool can take a message while it works;
   * otherwise in a turn of its own when the step ends. Nothing such a turn writes is kept.
   * `again`: the judge asked to see the agents' answers to what it put to them, and they are in.
   */
  private async reply(note: UserNote, agentId: string, again = false): Promise<void> {
    const judge = this.judge?.id === agentId;
    const settle = (text: string, failed = false): void => {
      note.waiting = (note.waiting ?? []).filter((x) => x !== agentId);
      if (!note.waiting.length) delete note.waiting;
      const r: NoteReply = { t: Date.now(), by: agentId, text };
      if (failed) r.failed = true;
      (note.replies ??= []).push(r);
      this.changed();
    };
    const stopped = 'The run was stopped before it answered.';
    /** The agent's result is finished and this is new to it: its answer says whether the result has to change. */
    let decides = false;
    try {
      const dir = await this.placeOf(agentId);
      if (!dir) {
        const off = this.agentState(agentId).skipped && !this.config.liveTalk;
        return settle(this.aborter.signal.aborted ? stopped : off ? 'It is not working in this run. With ⚙ Options → Talk while working on, a message to it calls it in to talk with the others.' : 'It is not taking part in this run, so it did not answer.', true);
      }
      // While this waits for the agent's step to end, the agent may become reachable inside the step.
      let inside: string | undefined;
      let turned = false;
      /** Settles only when the agent answered inside its step. */
      const answered = new Promise<undefined>((resolve) => {
        if (judge) return;
        void (async (): Promise<void> => {
          while (!turned && !this.aborter.signal.aborted) {
            // An instruction the agent has been given already (at the end of a step) is not handed to it again.
            if (this.live.has(agentId) && !(!note.ask && note.seenBy.includes(agentId))) {
              const said = await this.hand(note, agentId);
              if (said !== undefined) {
                inside = said;
                resolve(undefined);
                return;
              }
            }
            await new Promise((r) => setTimeout(r, 150));
          }
        })();
      });
      const turn = alone(this.laneOf(dir, agentId), async () => {
        if (inside !== undefined) return undefined;
        turned = true;
        this.check();
        // Unsaved work in the folder is the agent's own; only a folder that was clean is put back. A folder
        // others work in too, and the real project, are never put back.
        const clean = dir !== this.common && dir !== this.state.workspace && !(await dirtyNow(dir));
        const job = this.lastJob.get(`${agentId}\n${dir}`) ?? (judge ? 'ask' : 'review');
        const text = note.attachedText ? `${note.text}\n\n${note.attachedText}` : note.text;
        decides = !judge && !note.ask && this.standby.has(agentId) && !note.seenBy.includes(agentId);
        const prompt = judge
          ? steerPrompt(this.ctx, await this.picture(note, text, again))
          : answerPrompt(this.ctx, {
            self: agentId, from: note.via, message: text, ask: note.ask === true, taken: note.seenBy.includes(agentId), mayRework: decides,
            result: [...this.state.candidates].reverse().find((c) => (c.author === agentId || c.by?.includes(agentId)) && c.status === 'ready')?.summary ?? this.crew?.reports.get(agentId),
          });
        const what = again ? 'reading what the agents answered' : note.via ? 'answering what the judge put to it' : 'answering your message';
        const r = await this.turnNow(agentId, job, what, prompt, dir, true, true);
        if (clean) await dropNow(dir).catch(() => false);
        return r;
      });
      // Whichever comes first: its answer from inside the step, or its turn once the step is over.
      const result = await Promise.race([turn, answered]);
      if (!result) {
        // The turn that was waiting for the folder finds the answer in and does nothing.
        void turn.catch(() => undefined);
        return settle((inside ?? '').trim() || '(It sent an empty answer.)');
      }
      if (!result.ok) {
        // It could not say whether its finished result has to change, so it takes the message into it.
        if (decides) {
          note.seenBy.push(agentId);
          this.standby.get(agentId)?.push(note);
        }
        return settle(`It could not answer: ${result.error ?? 'no reply'}`, true);
      }
      if (decides) {
        note.seenBy.push(agentId);
        // Unless it says its result stands, it reworks it: the step it finished is still open for that.
        if (asBool(extractJson(result.text)?.rework) !== false) this.standby.get(agentId)?.push(note);
        return settle(withoutJson(result.text).trim() || '(It sent an empty answer.)');
      }
      if (!judge) return settle(result.text.trim() || '(It sent an empty answer.)');
      const j = extractJson(result.text) ?? {};
      const tell: { to: string; text: string; ask: boolean }[] = [];
      // As the run ends nothing more is put to the agents: the verdict is next.
      for (const t of Array.isArray(j.tell) && !this.closing ? j.tell : []) {
        if (!t || typeof t !== 'object') continue;
        const { to, message, kind } = t as Record<string, unknown>;
        const target = to === 'all' ? 'all' : this.taking().find((id) => id === to) ?? this.leftOut().find((id) => id === to);
        if (!target || typeof message !== 'string' || !message.trim()) continue;
        tell.push({ to: target, text: message.trim(), ask: kind === 'ask' });
      }
      if (asBool(j.wrap) === true && this.wrapUp()) (note.did ??= {}).wrapped = true;
      const stop = asBool(j.stop) === true;
      if (stop) (note.did ??= {}).stopped = true;
      // Its answer first, then what it puts to the agents: that is the order the user reads them in.
      settle(withoutJson(result.text).trim() || (typeof j.reply === 'string' ? j.reply.trim() : '') || (tell.length ? 'I have put it to the agents.' : '(The judge sent an empty answer.)'));
      for (const t of tell) {
        if (this.leftOut().includes(t.to)) this.askIn(note, t.to, t.text);
        else this.relay(note, t.to, t.text, t.ask);
      }
      if (stop) this.stop();
      else if (tell.length && asBool(j.followUp) === true) this.backTo(note);
    } catch (e) {
      settle(e instanceof Stopped || this.aborter.signal.aborted ? stopped : `It could not answer: ${(e as Error).message}`, true);
    }
  }

  /**
   * The judge asked to see what the agents answer to what it put to them. When all of it is in, it
   * gets another turn on the user's message: it tells the user what came of it, and may put the next
   * thing to the agents. That is how the agents exchange views while each goes on with its work.
   */
  private backTo(note: UserNote): void {
    const judge = this.judge!.id;
    const owed = (): boolean => this.state.notes.some((n) => n.about === note.id && n.waiting?.length);
    const p: Promise<void> = (async (): Promise<void> => {
      while (owed()) {
        if (this.aborter.signal.aborted || this.state.status !== 'running') return;
        await new Promise((r) => setTimeout(r, 200));
      }
      if (this.aborter.signal.aborted || this.state.status !== 'running') return;
      note.waiting = [...(note.waiting ?? []), judge];
      this.changed();
      await this.reply(note, judge, true);
    })()
      .catch(() => undefined)
      .finally(() => this.answering.delete(p));
    this.answering.add(p);
  }

  /**
   * What the judge puts to an agent that is not working in this run: it goes on the agents' line, which
   * calls that agent in to talk. Its answer is said to the agents, where the user sees it.
   */
  private askIn(about: UserNote, to: string, text: string): void {
    const judge = this.judge!.id;
    post(this.chatDir, { from: judge, to, text: `${text}\n\n(For the user. Answer with \`say\`, to the agent it concerns or to \`all\`.)` });
    const note: UserNote = { id: this.state.notes.length + 1, t: Date.now(), text, to, seenBy: [judge], via: judge, about: about.id, ask: true };
    note.replies = [{ t: Date.now(), by: to, text: 'was called in to talk with the others; what they say is under "The agents are talking while they work".', auto: true }];
    this.state.notes.push(note);
    this.readChat();
  }

  /** What the judge puts to an agent after the user wrote to the judge. The agent answers the user itself. */
  private relay(about: UserNote, to: string, text: string, ask: boolean): void {
    const judge = this.judge!.id;
    const note: UserNote = { id: this.state.notes.length + 1, t: Date.now(), text, to, seenBy: [judge], via: judge, about: about.id };
    if (ask) note.ask = true;
    this.state.notes.push(note);
    const ids = to === 'all' ? this.taking() : [to];
    for (const id of ids) this.stream(id, 'judge', text);
    const speakers = this.speakers;
    if (speakers && ids.some((id) => speakers.includes(id))) {
      // While the agents talk, what the judge puts to them is a turn of their conversation: whoever it is for answers there.
      note.inTalk = true;
      for (const id of speakers) if (to === 'all' || to === id) note.seenBy.push(id);
      const talk = this.state.talk!;
      const spoken = talk.filter((m) => m.from !== 'user').length;
      talk.push({ id: talk.length + 1, t: note.t, round: Math.floor(spoken / speakers.length) + 1, from: judge, to, text, done: false });
    } else {
      this.expect(note, ids);
    }
    this.changed();
  }

  /** The run as it stands, for the judge to look at before it answers the user. */
  private async picture(note: UserNote, message: string, again = false): Promise<SteerInputs> {
    const one = (text: string, n: number): string => {
      const flat = text.replace(/\s+/g, ' ').trim();
      return flat.length > n ? `${flat.slice(0, n)}…` : flat;
    };
    const running = [...this.state.phases].reverse().find((p) => p.status === 'running');
    const words = (n: PhaseName): string => (!this.together ? STEP_WORDS[n] : n === 'propose' ? 'the agents work on one result together, in one folder' : n === 'judge' ? 'you check the result' : STEP_WORDS[n]);
    const done = [...new Set(this.state.phases.filter((p) => p.status === 'done').map((p) => words(p.name)))];
    const step = `${running ? `The step now: ${words(running.name)}${running.round > 1 ? ` (round ${running.round})` : ''}.` : 'Between two steps.'}${done.length ? ` Done so far: ${done.join('; ')}.` : ''}`;
    const agents: AgentPicture[] = [];
    for (const id of this.leftOut().filter((x) => !this.called.has(x))) {
      agents.push({ id, status: 'not working in this run', activity: '', recent: [], files: [], moreFiles: 0, leftOut: true });
    }
    for (const a of this.state.agents) {
      if (a.role === 'judge' || a.skipped) continue;
      const dir = this.sandboxes.get(a.id);
      const seen = dir ? await peek(dir).catch(() => ({ files: [], more: 0 })) : { files: [], more: 0 };
      const c = [...this.state.candidates].reverse().find((x) => (x.author === a.id || x.by?.includes(a.id)) && x.status === 'ready');
      agents.push({
        id: a.id,
        status: a.status === 'working' ? 'working' : a.status === 'failed' ? 'failed' : 'not working right now',
        activity: a.activity,
        reads: a.status !== 'working' ? undefined : this.live.has(a.id) ? 'inside' : 'after',
        recent: (this.recent.get(a.id) ?? []).slice(-16).map((i) => `${i.kind}: ${one(i.text, 400)}`),
        result: c ? `${c.summary}${c.test ? `\n\nTests: ${c.test.passed} of ${c.test.total} passed.` : ''}` : undefined,
        files: seen.files,
        moreFiles: seen.more,
      });
    }
    const answers = (n: UserNote): { by: string; text: string }[] => [
      ...(n.replies ?? []).map((r) => ({ by: r.by, text: r.text })),
      // What the agents answered to what the judge put to them for this message.
      ...this.state.notes.filter((x) => x.about === n.id).flatMap((x) => (x.replies ?? []).map((r) => ({ by: r.by, text: r.text }))),
    ];
    const earlier = this.state.notes
      .filter((n) => n.id !== note.id && !n.via && !n.inTalk)
      .slice(-8)
      .map((n) => ({ to: n.to, text: n.text, replies: answers(n) }));
    const back = again
      ? {
        said: (note.replies ?? []).filter((r) => r.by === this.judge?.id && !r.failed).map((r) => r.text),
        put: this.state.notes.filter((x) => x.about === note.id).map((x) => ({ to: x.to, ask: x.ask === true, text: x.text, replies: (x.replies ?? []).filter((r) => !r.auto).map((r) => ({ by: r.by, text: r.text })) })),
      }
      : undefined;
    return { step, agents, talking: this.speakers !== undefined, thread: this.state.talk ?? [], earlier, message, toAll: note.to === 'all', back, last: again && this.closing };
  }

  // ---------------------------------------------------------------- plumbing

  private save(): void {
    try {
      const file = path.join(this.state.runDir, 'state.json');
      // Kept with the run so a later discussion can carry on in the same copies and sessions.
      this.state.copies = Object.fromEntries([...this.sandboxes].filter(([, dir]) => dir !== this.state.workspace));
      this.state.sessions = Object.fromEntries(this.sessions);
      this.state.sessionTotals = Object.fromEntries(this.totals);
      fs.writeFileSync(file + '.tmp', JSON.stringify(this.state, null, 1));
      fs.renameSync(file + '.tmp', file);
    } catch {
      /* a full disk must not take the run down; the next save tries again */
    }
  }

  private changed(): void {
    this.save();
    this.emit('event', { type: 'state', state: this.state } satisfies ArenaEvent);
  }

  private log(level: 'info' | 'warn' | 'error', text: string): void {
    this.state.log.push({ t: Date.now(), level, text });
    if (this.state.log.length > 500) this.state.log.shift();
    this.changed();
  }

  private stream(agentId: string, kind: StreamItem['kind'], text: string): void {
    this.push(agentId, { t: Date.now(), kind, text });
  }

  private push(agentId: string, item: StreamItem): void {
    // An agent answers what it was handed inside its step in a message that begins with `@answer <number>`.
    const mark = item.kind === 'text' ? /^\s*[`*]*@answer\s+#?(\d+)[`*]*[ \t]*:?[ \t]*/i.exec(item.text) : null;
    const owed = mark ? this.handed.get(agentId)?.get(Number(mark[1])) : undefined;
    if (mark && owed) {
      const answer = item.text.slice(mark[0].length).trim();
      item = { ...item, text: answer || item.text };
      this.handed.get(agentId)!.delete(Number(mark[1]));
      Arena.unmark(owed.note, agentId);
      owed.done(answer);
    }
    // And what another agent said about its work in one that begins with `@peer <number>`.
    const peer = item.kind === 'text' ? /^\s*[`*]*@peer\s+#?(\d+)[`*]*[ \t]*:?[ \t]*/i.exec(item.text) : null;
    const remark = peer ? this.state.watch?.find((r) => r.id === Number(peer[1]) && r.to === agentId && r.status !== 'answered') : undefined;
    if (peer && remark) {
      const answer = item.text.slice(peer[0].length).trim();
      item = { ...item, text: answer || item.text };
      remark.status = 'answered';
      remark.reply = answer || undefined;
      remark.repliedAt = Date.now();
      this.offered.get(agentId)?.delete(remark.id);
      this.changed();
    }
    const clipped = item.text.length > 20000 ? { ...item, text: item.text.slice(0, 20000) + '\n… (cut)' } : item;
    if (item.kind !== 'user' && item.kind !== 'judge' && item.kind !== 'peer' && item.kind !== 'mind') {
      const last = this.recent.get(agentId) ?? [];
      last.push(clipped);
      if (last.length > 40) last.shift();
      this.recent.set(agentId, last);
    }
    try {
      fs.appendFileSync(path.join(this.state.runDir, 'transcripts', `${agentId}.jsonl`), JSON.stringify(clipped) + '\n');
    } catch {
      /* the live view still gets it */
    }
    this.emit('event', { type: 'stream', agentId, item: clipped } satisfies ArenaEvent);
  }

  /** What happens in a look at another agent is kept in a record of its own: an agent's lane shows its own work only. */
  private aside(agentId: string, item: StreamItem): void {
    try {
      fs.appendFileSync(path.join(this.state.runDir, 'transcripts', `${agentId}.watch.jsonl`), JSON.stringify({ ...item, text: item.text.slice(0, 20000) }) + '\n');
    } catch {
      /* the look goes on without its record */
    }
  }

  private check(): void {
    if (this.aborter.signal.aborted) throw new Stopped();
  }

  private agentState(id: string): AgentState {
    return this.state.agents.find((a) => a.id === id)!;
  }

  private setAgent(id: string, status: AgentState['status'], activity: string): void {
    const a = this.agentState(id);
    a.status = status;
    a.activity = activity;
    if (status === 'working') delete a.stopped;
    this.changed();
  }

  private async phase<T>(name: PhaseName, round: number, fn: (p: PhaseState) => Promise<T>): Promise<T> {
    this.check();
    const p: PhaseState = { name, round, status: 'running', startedAt: Date.now() };
    this.state.phases.push(p);
    this.changed();
    try {
      const v = await fn(p);
      if (p.status === 'running') p.status = 'done';
      return v;
    } catch (e) {
      p.status = 'failed';
      p.note = e instanceof Stopped ? 'stopped' : (e as Error).message;
      throw e;
    } finally {
      p.endedAt = Date.now();
      this.changed();
    }
  }

  /** The settings that can change while the run goes on, as they stand now. */
  options(): LiveOptions {
    const c = this.config;
    const access = [...this.agents.values()].filter((a) => a.config.type !== 'custom').map((a) => a.config.access ?? 'full');
    return {
      ask: c.ask, discussion: c.discussion, watch: c.watch, grace: c.grace, peerVote: c.peerVote, liveTalk: c.liveTalk, minds: c.minds, subagents: c.subagents, apply: c.apply, writeup: c.writeup, branch: c.branch,
      access: access.length && access.every((x) => x === access[0]) ? access[0] : undefined,
    };
  }

  /**
   * The user changed settings while the run goes on. Each counts from the next point the run reads
   * it: a discussion already going keeps its length, a look already started finishes. Returns what
   * changed, in words.
   */
  setOptions(o: LiveOptions): string[] {
    const c = this.config;
    const said: string[] = [];
    if (o.ask && ['never', 'start', 'always'].includes(o.ask) && o.ask !== c.ask) {
      c.ask = o.ask;
      said.push({ always: 'the agents may ask you questions', start: 'questions only before the work starts', never: 'no questions' }[o.ask]);
    }
    if (o.discussion !== undefined && o.discussion !== c.discussion && (o.discussion === 'unlimited' || (Number.isInteger(o.discussion) && o.discussion >= 0 && o.discussion <= 100))) {
      c.discussion = o.discussion;
      said.push(o.discussion === 'unlimited' ? 'the agents talk for as long as they need' : o.discussion === 0 ? 'the agents do not talk it over' : `the agents talk it over in up to ${o.discussion} message${o.discussion === 1 ? '' : 's'} each`);
    }
    if ((o.watch === 'off' || o.watch === 'peers') && o.watch !== c.watch) {
      c.watch = o.watch;
      said.push(o.watch === 'peers' ? 'the agents look at each other while they work' : 'the agents no longer look at each other');
    }
    if (typeof o.grace === 'number' && o.grace >= 0 && o.grace <= 100 && o.grace !== c.grace) {
      c.grace = o.grace;
      said.push(o.grace === 0 ? 'every agent is waited for' : `a slow agent is waited for ${o.grace === 1 ? 'as long again' : `${o.grace} times as long`} as the first passing result took`);
    }
    if (typeof o.peerVote === 'boolean' && o.peerVote !== c.peerVote) {
      c.peerVote = o.peerVote;
      said.push(o.peerVote ? 'the agents rank every result at the end' : 'the agents do not rank the results');
    }
    if (typeof o.liveTalk === 'boolean' && o.liveTalk !== c.liveTalk) {
      c.liveTalk = o.liveTalk;
      this.ctx.liveTalk = o.liveTalk && this.team.length > 1;
      said.push(o.liveTalk ? 'the agents can talk to each other while they work' : 'the agents do not talk to each other while they work');
    }
    if (typeof o.minds === 'boolean' && o.minds !== c.minds) {
      c.minds = o.minds;
      said.push(o.minds ? 'the agents follow each other\'s thinking' : 'the agents do not follow each other\'s thinking');
    }
    if ((o.access === 'full' || o.access === 'unchecked' || o.access === 'restricted') && o.access !== this.options().access) {
      if (o.access === 'unchecked') this.freedAt = Date.now();
      for (const [id, a] of this.agents) {
        if (a.config.type === 'custom') continue;
        a.config.access = o.access;
        // In the middle of a step too, where the tool can: what was refused a moment ago can run now.
        this.controls.get(id)?.access(o.access);
      }
      said.push({ full: 'the agents may use everything they normally can, Claude\'s safety check approving each command', unchecked: 'the agents may use everything, with no checks on what they run', restricted: 'the agents may use only the files in their copy' }[o.access]);
    }
    if (typeof o.subagents === 'boolean' && o.subagents !== c.subagents) {
      c.subagents = o.subagents;
      for (const [id, a] of this.agents) if (!this.ownSubagents.has(id)) a.config.subagents = o.subagents || undefined;
      said.push(o.subagents ? 'an agent may start subagents of its own' : 'no subagents');
    }
    if ((o.apply === 'auto' || o.apply === 'approve' || o.apply === 'manual') && o.apply !== c.apply) {
      c.apply = o.apply;
      said.push({ approve: 'you are asked before a result goes into your project', auto: 'the picked result goes into your project by itself', manual: 'you pick the result yourself' }[o.apply]);
    }
    if (typeof o.writeup === 'boolean' && o.writeup !== c.writeup) {
      c.writeup = o.writeup;
      said.push(o.writeup ? 'a commit message and PR text are written' : 'no commit message or PR text');
    }
    if (typeof o.branch === 'boolean' && o.branch !== c.branch) {
      c.branch = o.branch;
      said.push(o.branch ? 'the result is saved on a new branch' : 'no branch is made');
    }
    if (said.length) this.log('info', `You changed the settings for the rest of this run: ${said.join('; ')}.`);
    return said;
  }

  /**
   * An agent's tool would not run something: shown to the user, who can let it run. Asked once. What
   * was answered is never asked again, and with the checks off there is nothing left to ask.
   * `started`: when the step it happened in began. `beside`: an answer next to the agent's own step.
   */
  private refusedBy(agentId: string, what: string, why: string, started: number, beside: boolean): void {
    const list = (this.state.refusals ??= []);
    const before = list.filter((r) => r.agentId === agentId && r.what === what).pop();
    if (before && before.status !== 'allowed') return;
    const add = (status: Refusal['status']): void => {
      if (before) before.status = status;
      else list.push({ id: list.length + 1, t: Date.now(), agentId, what, why, status });
      this.changed();
    };
    if (this.agents.get(agentId)?.config.access !== 'unchecked') {
      // Also when it was allowed earlier: the checks have been put back since, so that is a new question.
      list.push({ id: list.length + 1, t: Date.now(), agentId, what, why, status: 'open' });
      return this.changed();
    }
    if (started < this.freedAt) {
      // The step began with the checks on, and its tool does not take them off halfway: it is for the next one.
      if (beside || this.controls.get(agentId)?.access('unchecked') !== true) {
        if (before && this.nextStep.has(before.id)) return;
        add('allowed');
        return this.forNextStep(agentId, [what], 'No command is checked for the rest of this run any more, so this can run now, if you still need it:');
      }
      // It was on its way when the checks came off.
      if (Date.now() - this.freedAt < Arena.settleMs) return;
    }
    add('blocked');
    this.log('warn', `${this.agentState(agentId).label} may run everything, and its tool still refuses this: ${what.replace(/\s+/g, ' ').slice(0, 200)}. A setting of the tool on this computer or a protection built into it stops it, so you are not asked about it again.`);
  }

  /**
   * The user's answer to a command that was refused. Allowed: from now on nothing is refused in this
   * run, and every agent that was refused something is told to go on with it. Returns false when
   * there is nothing to answer.
   */
  allow(id: number, yes: boolean): boolean {
    const r = this.state.refusals?.find((x) => x.id === id && x.status === 'open');
    if (!r || this.state.status !== 'running') return false;
    if (!yes) {
      r.status = 'left';
      this.changed();
      return true;
    }
    const open = this.state.refusals!.filter((x) => x.status === 'open');
    for (const x of open) x.status = 'allowed';
    this.setOptions({ access: 'unchecked' });
    for (const agentId of new Set(open.map((x) => x.agentId))) {
      const whats = open.filter((x) => x.agentId === agentId).map((x) => x.what);
      const live = this.live.get(agentId);
      // Straight into the step it is on; only an agent that is not in one gets it as a message.
      const text = 'I allow this, go ahead and run it now. No command is checked for the rest of this run.';
      const all = `${text}\n\n${whats.map((x) => `- ${x}`).join('\n')}`;
      if (!live) this.say(all, agentId);
      else if (this.controls.get(agentId)?.access('unchecked') && live(`The user has seen that you were refused something and says: ${all}`)) this.stream(agentId, 'user', `Allowed: ${whats.join('\n')}`);
      else this.forNextStep(agentId, whats, text);
    }
    this.changed();
    return true;
  }

  /** What was refused can only run in this agent's next step: it finds this there. */
  private forNextStep(agentId: string, whats: string[], text: string): void {
    for (const r of this.state.refusals ?? []) if (r.agentId === agentId && whats.includes(r.what)) this.nextStep.add(r.id);
    this.state.notes.push({ id: this.state.notes.length + 1, t: Date.now(), text: `${text}\n\n${whats.map((x) => `- ${x}`).join('\n')}`, to: agentId, seenBy: [] });
    this.changed();
  }

  /** This agent's first result was stopped because the others stopped waiting for it. */
  private wasCut(agentId: string, job: Job, beside: boolean): boolean {
    return !beside && job === 'propose' && this.cuts.get(agentId)?.signal.aborted === true;
  }

  private skip(name: PhaseName, round: number, note: string): void {
    const now = Date.now();
    this.state.phases.push({ name, round, status: 'skipped', startedAt: now, endedAt: now, note });
    this.changed();
  }

  /** Undo what a read-only turn changed. In the user's own project there is nothing to undo: such a turn could not write there. */
  private putBack(dir: string): Promise<boolean> {
    return dir === this.state.workspace ? Promise.resolve(false) : discardChanges(dir);
  }

  /** What waits for what in a folder. One that several agents share is worked in by all at once: only an agent's own turns wait for each other. */
  private laneOf(dir: string, agentId: string): string {
    return dir === this.common || dir === this.state.workspace ? `${dir}\n${agentId}` : dir;
  }

  /** One agent turn, with retries. Never throws for an agent failure; throws only when the run was stopped. */
  private turn(agentId: string, job: Job, what: string, prompt: string, cwd: string, readOnly: boolean | 'eyes'): Promise<TurnResult> {
    return alone(this.laneOf(cwd, agentId), async () => {
      if (job !== 'propose') return this.turnNow(agentId, job, what, prompt, cwd, readOnly);
      // Its own result is in the making: with `watch` on, this is when the others look at it.
      this.building.set(agentId, Date.now());
      try {
        return await this.turnNow(agentId, job, what, prompt, cwd, readOnly);
      } finally {
        this.building.delete(agentId);
        this.unread(agentId);
      }
    });
  }

  /**
   * The turn itself; whoever calls it has the folder to itself. `beside`: an answer to the user,
   * not a step of the run. It leaves the agent's state as it found it, and what the user said is
   * in its prompt already. `look`: one agent looking at another's work. Nothing of it is shown in
   * the lane of the agent that looks, it carries on no session and starts none, it is tried once,
   * and it ends when `look.signal` does.
   */
  private async turnNow(agentId: string, job: Job, what: string, prompt: string, cwd: string, readOnly: boolean | 'eyes', beside = false, look?: { signal: AbortSignal; timeoutMs: number }): Promise<TurnResult> {
    // A tool that took the seat over during the run reads the handover first, until it has done a step there.
    const handed = look ? undefined : this.handoff.get(agentId);
    const r = await this.turnOnce(agentId, job, what, handed ? `${this.handover(agentId, handed)}\n\n${prompt}` : prompt, cwd, readOnly, beside, look);
    if (!look && r.ok) {
      if (handed && this.handoff.get(agentId) === handed) this.handoff.delete(agentId);
      if (r.text.trim()) this.lastReply.set(agentId, r.text.trim());
    }
    return r;
  }

  private async turnOnce(agentId: string, job: Job, what: string, prompt: string, cwd: string, readOnly: boolean | 'eyes', beside = false, look?: { signal: AbortSignal; timeoutMs: number }): Promise<TurnResult> {
    this.check();
    const agent = this.agents.get(agentId)!;
    // A seat on auto takes the model this kind of step calls for; any other seat keeps its own.
    const refused = this.refused.get(agentId) ?? [];
    this.refused.set(agentId, refused);
    prompt = withSkills(prompt, this.skills);
    const own: ModelChoice = { model: agent.config.model === 'auto' ? '' : agent.config.model ?? '', effort: agent.config.effort };
    let pick = chooseFor(agent.config, job, this.config.routing, refused) ?? (this.fellBack.has(agentId) ? fallbackFor(agent.config, job, this.config.routing, refused) : undefined);
    const using = (): string => (pick ? describeChoice(pick.choice) : describeChoice(own));
    const announce = (): void => {
      if (!pick || look) return;
      this.agentState(agentId).using = describeChoice(pick.choice);
      const why = this.fellBack.has(agentId) ? `in place of the ${describeChoice(own)}, which this account cannot use` : `the ${pick.tier} model of this seat`;
      this.stream(agentId, 'info', `${JOB_LABEL[job]}: ${describeChoice(pick.choice)} (${why})`);
    };
    /** The model in use reached a limit of its own: take another one. Returns why the step cannot run, if none is left. */
    const switchFromLimited = (said: string): string | undefined => {
      const now = pick ? pick.choice : own;
      const name = this.limitOn(agent.config, now);
      if (!name) return undefined;
      if (!refused.some((r) => r.model === now.model)) refused.push(now);
      const auto = isAuto(agent.config);
      const next = auto ? chooseFor(agent.config, job, this.config.routing, refused) : fallbackFor(agent.config, job, this.config.routing, refused);
      if (!next || this.limitOn(agent.config, next.choice)) return said || `the ${describeChoice(now)} has reached its limit, and this seat has no other model to use`;
      if (!auto) this.fellBack.add(agentId);
      if (!look) this.stream(agentId, 'info', `The ${describeChoice(now)} has reached its limit. Using ${describeChoice(next.choice)} instead, for the rest of the run.`);
      pick = next;
      key = `${agentId}\n${cwd}\n${pick.choice.model}`;
      announce();
      return undefined;
    };
    const n = String(++this.turnNo).padStart(2, '0');
    const base = path.join(this.state.runDir, 'turns', `${n}-${agentId}-${what.replace(/[^a-z0-9]+/gi, '-')}`);
    fs.writeFileSync(base + '.prompt.md', prompt);
    const was = { status: this.agentState(agentId).status, activity: this.agentState(agentId).activity };
    // An agent busy with a step in another folder keeps showing that step.
    // A look at another agent is not this agent's work: its card keeps showing what it is on itself.
    const shows = !look && !(beside && was.status === 'working');
    if (shows) this.setAgent(agentId, 'working', what);
    if (!beside) this.lastJob.set(`${agentId}\n${cwd}`, job);
    if (!look) this.stream(agentId, 'phase', what);
    announce();

    // A session belongs to one model: a step done by another model starts its own.
    let key = `${agentId}\n${cwd}\n${pick?.choice.model ?? ''}`;
    // What the user said so far goes into every prompt: an agent may have no memory of earlier turns.
    const withNotes = (): string => {
      if (beside) return prompt;
      // In a conversation, what the user said in it is in the conversation itself.
      const notes = this.notesFor(agentId, false).filter((n) => !(this.speakers && n.inTalk));
      for (const n of notes) if (!n.seenBy.includes(agentId)) n.seenBy.push(agentId);
      if (!notes.length) return prompt;
      return `${prompt}\n\n# Messages from the user during this run\n\nThe user sent these after the run started. They are part of the task; where they differ from the task above, they win.\n\n${Arena.noteLines(notes)}\n`;
    };
    const once = async (text: string): Promise<TurnResult> => {
      let r: TurnResult;
      const resume = look ? undefined : this.sessions.get(key);
      const started = Date.now();
      const eyesOnly = readOnly === 'eyes' || (cwd === this.state.workspace && this.acting !== agentId);
      const cut = !look && !beside && job === 'propose' ? this.cuts.get(agentId) : undefined;
      try {
        r = await agent.run({
          prompt: text,
          cwd,
          readOnly: readOnly !== false,
          // In the user's real project nobody writes or runs anything, except the one who was asked to do something there.
          eyesOnly: eyesOnly || undefined,
          resume,
          before: resume ? this.totals.get(resume) : undefined,
          model: pick?.choice.model,
          effort: pick?.choice.effort,
          timeoutMs: look?.timeoutMs ?? this.config.limits.agentTimeoutSec * 1000,
          signal: look?.signal ?? (cut ? AbortSignal.any([this.aborter.signal, cut.signal]) : this.aborter.signal),
          workspace: this.state.workspace,
          scratchDir: path.join(this.state.runDir, 'scratch'),
          onEvent: look ? (item) => this.aside(agentId, item) : (item) => this.push(agentId, item),
          onNotice: (text) => {
            if (!this.state.log.some((l) => l.text === text)) this.log('info', text);
          },
          talk: look ? undefined : this.talkFor(agentId),
          // A step of the run can be handed a message while it goes on; an answer beside the run is one already.
          // Nor a step that only reads: it has all it is meant to have, and nothing the user says could give it more.
          onRefused: look || eyesOnly ? undefined : (tool, why) => this.refusedBy(agentId, tool, why, started, beside),
          live: beside
            ? undefined
            : (put, control) => {
              this.live.set(agentId, (text, quietly) => {
                const took = put(text);
                if (took && !quietly) nudge(this.chatDir, agentId);
                return took;
              });
              if (control) this.controls.set(agentId, control);
              else this.controls.delete(agentId);
              // What another agent said while it could not be reached is in front of it now.
              for (const r of this.state.watch ?? []) if (r.to === agentId && r.status === 'waiting') this.offer(r);
            },
        });
      } catch (e) {
        r = { ok: false, text: '', error: `adapter error: ${(e as Error).message}` };
      }
      if (!beside) {
        this.live.delete(agentId);
        this.controls.delete(agentId);
        this.unhand(agentId);
        this.unoffer(agentId);
      }
      const st = this.agentState(agentId);
      const name = using();
      st.models ??= [];
      let per = st.models.find((m) => m.model === name);
      if (!per) st.models.push((per = { model: name, jobs: [], usage: emptyUsage() }));
      if (!per.jobs.includes(job)) per.jobs.push(job);
      if (r.sessionId && r.totals) this.totals.set(r.sessionId, r.totals);
      const step: StepUsage = { agent: agentId, job, what: look ? `${what} (a look beside its work)` : what, model: name, resumed: resume !== undefined, usage: emptyUsage(), seconds: Math.round((Date.now() - started) / 1000) };
      for (const u of [st.usage, per.usage, step.usage]) {
        u.inputTokens += r.usage?.inputTokens ?? 0;
        u.outputTokens += r.usage?.outputTokens ?? 0;
        u.costUsd += r.usage?.costUsd ?? 0;
        u.planUsd = (u.planUsd ?? 0) + (r.usage?.planUsd ?? 0);
        u.turns += r.usage?.turns ?? 1;
      }
      (this.state.steps ??= []).push(step);
      return r;
    };

    let result: TurnResult = { ok: false, text: '', error: 'not run' };
    let switches = 0;
    const tries = look ? 0 : this.config.limits.retries;
    for (let attempt = 0; attempt <= tries; attempt++) {
      // Its account has used up what the plan allows: asking again only gets the same answer.
      const out = this.stillOut(agent.config);
      if (out) {
        result = { ok: false, text: '', error: out };
        if (!look) this.stream(agentId, 'error', `${what} was not started: ${out}`);
        break;
      }
      // Its model reached a limit of its own earlier in the run: another model, or no step.
      const blocked = switchFromLimited('');
      if (blocked) {
        result = { ok: false, text: '', error: blocked };
        if (!look) this.stream(agentId, 'error', `${what} was not started: ${blocked}`);
        break;
      }
      const sent = withNotes();
      if (sent !== prompt) fs.writeFileSync(base + '.prompt.md', sent);
      const going = once(sent).then((r) => {
        // Stopped in the middle: the session holds what it did so far, and a follow-up carries on in it.
        if (this.aborter.signal.aborted && r.sessionId && !look) this.keepSession(key, r.sessionId, agent);
        return r;
      });
      this.inflight.add(going);
      try {
        result = await going;
      } finally {
        this.inflight.delete(going);
      }
      if (this.aborter.signal.aborted || look?.signal.aborted || this.wasCut(agentId, job, beside)) break;
      if (result.ok) {
        if (result.sessionId && !look) this.keepSession(key, result.sessionId, agent);
        break;
      }
      const oneModel = modelLimit(result.error ?? '', pick ? pick.choice : own);
      if (oneModel) {
        // One model's limit, not the account's: the step goes on with another model, as the tool itself says to.
        this.modelOut(agent.config, oneModel, result.error ?? '');
        // Only when the step ran on the model the limit names does another model help; and only a few times.
        const blocked = this.limitOn(agent.config, pick ? pick.choice : own) && switches++ < 4 ? switchFromLimited(result.error ?? '') : result.error ?? '';
        if (!blocked) {
          if (!look) this.sessions.delete(key);
          attempt--;
          continue;
        }
        if (!look) this.stream(agentId, 'error', `${what} failed: ${blocked}`);
        break;
      }
      if (limitReached(result.error ?? '')) {
        this.outOfUsage(agent.config, result.error ?? '');
        if (!look) this.stream(agentId, 'error', `${what} failed: ${result.error ?? ''}`);
        break;
      }
      // A session that cannot be resumed must not fail the retry too: start the next attempt fresh.
      if (!look) this.sessions.delete(key);
      // The account cannot use this model: take the seat's next one, and do not count it as a failed attempt.
      if (modelRefused(result.error ?? '')) {
        const was = pick ? pick.choice : own;
        refused.push(was);
        // A seat on auto takes its next strength; a seat with a fixed model takes a stand-in from its tool.
        const auto = isAuto(agent.config);
        const next = auto ? chooseFor(agent.config, job, this.config.routing, refused) : fallbackFor(agent.config, job, this.config.routing, refused);
        if (next && !sameChoice(next.choice, was)) {
          if (!auto) this.fellBack.add(agentId);
          this.stream(agentId, 'info', `This account cannot use the ${describeChoice(was)} (${result.error ?? ''}). Using ${describeChoice(next.choice)} instead, for the rest of the run.`);
          pick = next;
          key = `${agentId}\n${cwd}\n${pick.choice.model}`;
          announce();
          attempt--;
          continue;
        }
      }
      const more = attempt < tries;
      if (!look) this.stream(agentId, 'error', `${what} failed: ${result.error ?? 'unknown error'}${more ? ' (trying again)' : ''}`);
    }

    // What another agent said about this work and got no answer to inside the step: the agent reads it
    // now, in the same session. Its reply stands, or it gives a new one.
    for (let extra = 1; extra <= 3 && !beside && result.ok && !this.aborter.signal.aborted && !this.wasCut(agentId, job, beside); extra++) {
      const said = (this.state.watch ?? []).filter((r) => r.to === agentId && r.status === 'waiting');
      if (!said.length) break;
      for (const r of said) r.status = 'handed';
      const names = [...new Set(said.map((r) => this.ctx.labels[r.from] ?? r.from))].join(' and ');
      this.setAgent(agentId, 'working', `${what} (reading what ${names} said)`);
      this.stream(agentId, 'phase', `reading what ${names} said`);
      const ask = peerAfterPrompt(this.ctx, said, !readOnly);
      const follow = this.sessions.has(key)
        ? ask
        : `${withNotes()}\n\n# While you were working\n\nYou already worked on this in this folder and what you did is still here. ${ask}`;
      fs.writeFileSync(`${base}.peer-${extra}.prompt.md`, follow);
      const next = await once(follow);
      if (this.aborter.signal.aborted) break;
      if (!next.ok) {
        for (const r of said) if (r.status !== 'answered') r.status = 'missed';
        this.stream(agentId, 'error', `Could not take in what ${names} said (${next.error ?? 'unknown error'}); the earlier reply stands.`);
        this.changed();
        break;
      }
      if (next.sessionId) this.keepSession(key, next.sessionId, agent);
      const stands = /^\s*[`*]*@stands\b[`*]*[ \t]*:?\s*/i.exec(next.text);
      for (const r of said) {
        if (r.status === 'answered') continue;
        r.status = 'answered';
        r.repliedAt = Date.now();
        if (stands) r.reply = next.text.slice(stands[0].length).trim() || undefined;
        else r.changed = true;
      }
      if (!stands) result = next;
      this.changed();
    }

    // The user wrote while this agent was working: hand it over now, in the same session, and take the
    // new reply in place of the old one. A few rounds at most, so a stream of messages cannot hold the run.
    for (let extra = 1; extra <= 5 && !beside && result.ok && !this.aborter.signal.aborted && !this.wasCut(agentId, job, beside); extra++) {
      const fresh = this.notesFor(agentId, true);
      if (!fresh.length) break;
      for (const n of fresh) n.seenBy.push(agentId);
      this.setAgent(agentId, 'working', `${what} (taking in your message)`);
      this.stream(agentId, 'phase', 'taking in your message');
      const files = readOnly ? 'This turn is still read-only: change no files.' : 'Change your work in this folder where the message calls for it.';
      const again = 'Then give your reply to the instructions above again, complete and in the same format. It replaces your earlier reply.';
      const said = `The user sent this while you were working:\n\n${Arena.noteLines(fresh)}\n\nIt is part of the task; where it differs from the task, it wins. ${files}`;
      // Without a session to resume the agent remembers nothing, so it gets the whole prompt again.
      const follow = this.sessions.has(key)
        ? `${said} ${again}`
        : `${withNotes()}\n\n# While you were working\n\nYou already worked on this in this folder and what you did is still here. ${said} Continue from what is there. ${again}`;
      fs.writeFileSync(`${base}.note-${extra}.prompt.md`, follow);
      const next = await once(follow);
      if (this.aborter.signal.aborted) break;
      if (!next.ok) {
        this.stream(agentId, 'error', `Could not take in your message (${next.error ?? 'unknown error'}); the earlier reply stands.`);
        break;
      }
      if (next.sessionId) this.keepSession(key, next.sessionId, agent);
      result = next;
    }
    fs.writeFileSync(base + '.reply.md', result.ok ? result.text : `FAILED: ${result.error}\n\n${result.text}`);
    if (!beside) this.setAgent(agentId, result.ok ? 'idle' : 'failed', result.ok ? '' : `${what} failed: ${result.error ?? ''}`);
    else if (shows && this.agentState(agentId).activity === what) this.setAgent(agentId, was.status, was.activity);
    this.check();
    return result;
  }

  // ------------------------------------------------- the agents watch each other

  /**
   * While the agents build their own results, each is looked at by one of the others every
   * `watchEverySec`: the one who looks is shown its latest thinking, commands and changed files,
   * in a turn beside its own work, and speaks only when the other is going off course. The others
   * take turns at looking, so a round costs one short turn per agent still building.
   * Returns what stops it; looks still going end with it.
   */
  private watchPeers(ids: string[]): () => Promise<void> {
    const stop = new AbortController();
    const end = (): void => stop.abort();
    this.aborter.signal.addEventListener('abort', end, { once: true });
    const pause = (ms: number): Promise<void> => new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        stop.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      stop.signal.addEventListener('abort', done, { once: true });
    });
    const loop = (async (): Promise<void> => {
      for (let round = 0; !stop.signal.aborted; round++) {
        await pause(this.config.watchEverySec * 1000);
        if (stop.signal.aborted) return;
        // It can be turned off and on again while they work.
        if (this.config.watch !== 'peers') continue;
        const lookers = ids.filter((id) => this.agentState(id).status !== 'failed' && (this.lookFails.get(id) ?? 0) < 2 && !this.spent.has(accountOf(this.agents.get(id)!.config)));
        const looks: Promise<void>[] = [];
        for (const target of ids) {
          const others = lookers.filter((id) => id !== target);
          if (!this.building.has(target) || !others.length) continue;
          // It has a remark it has not read yet: until it has, another look could only say the same again.
          if (this.state.watch?.some((r) => r.to === target && (r.status === 'waiting' || r.status === 'handed'))) continue;
          // Nothing it did since the last look: nothing to look at.
          const since = this.looked.get(target) ?? 0;
          if (!(this.recent.get(target) ?? []).some((i) => i.t > since && ACTS.has(i.kind))) continue;
          looks.push(this.look(others[(round + ids.indexOf(target)) % others.length], target, stop.signal).catch(() => undefined));
        }
        await Promise.all(looks);
      }
    })();
    return async () => {
      stop.abort();
      this.aborter.signal.removeEventListener('abort', end);
      await loop.catch(() => undefined);
    };
  }

  /** One look: `looker` is shown what `target` has been doing, and says so if it is going off course. */
  private async look(looker: string, target: string, signal: AbortSignal): Promise<void> {
    const since = this.looked.get(target) ?? 0;
    const recent = [...(this.recent.get(target) ?? [])];
    this.looked.set(target, Date.now());
    const at = this.sandboxes.get(target);
    const seen = at ? await peek(at).catch(() => ({ files: [], more: 0 })) : { files: [], more: 0 };
    // A folder of its own, away from every agent's work: nothing a look leaves behind lands in a result.
    const dir = path.join(this.state.sandboxRoot, '.watch', looker);
    await fs.promises.mkdir(dir, { recursive: true });
    const name = this.ctx.labels[target] ?? target;
    const prompt = watchPrompt(this.ctx, looker, {
      target,
      agents: this.taking(),
      minutes: Math.max(1, Math.round((Date.now() - (this.building.get(target) ?? Date.now())) / 60000)),
      recent: recent.map((i) => ({ kind: i.kind, text: i.text })),
      fresh: recent.filter((i) => i.t > since).length,
      cut: recent.length >= 40,
      files: seen.files,
      moreFiles: seen.more,
      said: (this.state.watch ?? []).filter((r) => r.to === target).map((r) => ({ from: r.from, text: r.text, reply: r.reply, changed: r.changed, unread: r.status === 'waiting' || r.status === 'handed' })),
    });
    const result = await this.turnNow(looker, 'watch', `looking at what ${name} is doing`, prompt, dir, true, true, {
      signal,
      timeoutMs: Math.min(this.config.limits.agentTimeoutSec || LOOK_TIMEOUT_SEC, LOOK_TIMEOUT_SEC) * 1000,
    });
    if (signal.aborted) return;
    if (!result.ok) {
      const fails = (this.lookFails.get(looker) ?? 0) + 1;
      this.lookFails.set(looker, fails);
      if (fails === 2) this.log('warn', `${this.ctx.labels[looker] ?? looker} could not look at the others twice in a row (${result.error ?? 'no reply'}), so it is no longer asked to. Its own work goes on.`);
      return;
    }
    this.lookFails.set(looker, 0);
    this.state.looks = (this.state.looks ?? 0) + 1;
    const j = extractJson(result.text);
    const text = typeof j?.comment === 'string' ? j.comment.trim() : '';
    // A remark for an agent that has finished meanwhile comes too late to change anything: the review is next.
    if (asBool(j?.off) === true && text && this.building.has(target)) this.remark(looker, target, text);
    else this.changed();
  }

  /** `from` looked at what `to` is doing and has something to say to it. */
  private remark(from: string, to: string, text: string): void {
    const list = (this.state.watch ??= []);
    const r: PeerRemark = { id: list.length + 1, t: Date.now(), from, to, text, status: 'waiting' };
    list.push(r);
    this.push(to, { t: r.t, kind: 'peer', text, from });
    this.offer(r);
    this.changed();
  }

  /**
   * Put a remark in front of the agent it is for, inside the step it is on, where its tool takes a
   * message while it works. Otherwise it stays waiting, and the agent reads it when the step ends.
   */
  private offer(r: PeerRemark): void {
    if (!this.live.get(r.to)?.(peerPrompt(this.ctx, r))) return;
    r.status = 'handed';
    const mine = this.offered.get(r.to) ?? new Set<number>();
    this.offered.set(r.to, mine);
    mine.add(r.id);
  }

  /** The agent's turn is over: what it was handed in it and did not answer waits for the end of its step. */
  private unoffer(agentId: string): void {
    const mine = this.offered.get(agentId);
    this.offered.delete(agentId);
    if (!mine?.size) return;
    for (const r of this.state.watch ?? []) if (mine.has(r.id) && r.status === 'handed') r.status = 'waiting';
    this.changed();
  }

  /** The agent's step is over: a remark it has not dealt with by now came too late for it. */
  private unread(agentId: string): void {
    const late = (this.state.watch ?? []).filter((r) => r.to === agentId && (r.status === 'waiting' || r.status === 'handed'));
    if (!late.length) return;
    for (const r of late) r.status = 'missed';
    this.changed();
  }

  /** An account has used up what its plan allows: said once, and nothing more is asked of its seats in this run. */
  /** A limit that is one model's: that model is set aside for every seat on the account, and each moves to another. */
  private modelOut(of: AgentConfig, name: string, said: string, known?: KnownLimit): void {
    const account = accountOf(of);
    const names = this.limited.get(account) ?? [];
    if (names.includes(name)) return;
    names.push(name);
    this.limited.set(account, names);
    const seats = [...this.agents.values()].filter((a) => accountOf(a.config) === account);
    for (const a of seats) {
      const refused = this.refused.get(a.config.id) ?? [];
      this.refused.set(a.config.id, refused);
      for (const c of Object.values(a.config.tiers ?? {})) if (c && limitNames(name, c) && !refused.some((r) => r.model === c.model)) refused.push(c);
    }
    const model = name.charAt(0).toUpperCase() + name.slice(1);
    const when = (t: number): string => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (known) {
      this.log('info', `${model} is at its limit on this account until ${when(known.until)}, as an earlier run found. Seats that would use it use another model until then.`);
      return;
    }
    const kept = this.limitsFile ? rememberLimit(this.limitsFile, { account, name, said: said.trim() }) : undefined;
    this.log('warn', `${model} has reached its limit on this account (${said.trim()}). Seats that use it switch to another model${kept ? `, in later runs too, until ${when(kept.until)}` : ' for the rest of the run'}; nothing else changes.`);
  }

  /**
   * The agents' line to each other for a contestant's turn: the `talkserver`, with the agents that
   * work beside it. Every turn of the run gets it, so the tools of a session stay the same.
   */
  private talkFor(agentId: string): TurnRequest['talk'] {
    if (!this.config.liveTalk || this.team.length < 2 || !this.team.some((a) => a.id === agentId)) return undefined;
    const team: Mate[] = this.team.map((a) => ({ id: a.id, label: this.ctx.labels[a.id] ?? a.id }));
    return {
      // Inside VS Code this is its own runtime, which runs as plain Node with this set.
      command: process.execPath,
      args: [path.join(__dirname, 'talkserver.js'), this.chatDir, agentId, JSON.stringify(team), ...(this.together ? ['board'] : [])],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    };
  }

  /** Follow what the agents say to each other, for as long as the run goes on. */
  private followChat(): void {
    if (this.team.length < 2) return;
    fs.mkdirSync(this.chatDir, { recursive: true });
    this.chatTimer = setInterval(() => this.readChat(), 400);
    this.chatTimer.unref();
  }

  /**
   * New messages on the agents' line: into the run, into the lane of whoever said it, and into the
   * running turn of whoever it is for, at once, when that turn can take a message. An agent whose
   * turn cannot (or that is between turns) hears it when it next listens.
   */
  private readChat(): void {
    const all = readChat(this.chatDir);
    const fresh = all.filter((m) => !this.chatSeen.has(m.id));
    if (!fresh.length) return;
    if (fresh.some((m) => m.card)) this.state.cards = cardsOf(all);
    const name = (id: string): string => (id === 'all' ? 'everyone' : (this.ctx.labels[id] ?? id));
    for (const m of fresh) {
      this.chatSeen.add(m.id);
      (this.state.chat ??= []).push(m);
      const said = spoken(m, all);
      if (this.agents.has(m.from)) this.stream(m.from, 'info', `To ${name(m.to)}: ${said}`);
      // Who is on which card is seen on the board; nobody is interrupted for it.
      if (m.card?.op === 'take' || m.card?.op === 'free') continue;
      const to = m.to === 'all' ? this.team.map((a) => a.id).filter((id) => id !== m.from) : [m.to];
      if (this.quiet.has(m.id)) continue;
      for (const id of to) {
        // Not working in this run: the message brings it in to talk.
        if (this.leftOut().includes(id)) {
          if (!m.card) this.callIn(id);
          continue;
        }
        const put = this.live.get(id);
        if (!put) continue;
        const answer = m.card?.op === 'put' ? 'Say what you think of it with `weigh`, or `pick` it if it suits you best. No need to stop what you are on for it.' : m.card ? 'Take it into account; answer only if you see it differently.' : 'If it needs an answer, give it with the arena `say` tool before you go on.';
        const text = `[${m.from === 'user' ? 'The user' : name(m.from)}, to ${m.to === 'all' ? 'everyone' : 'you'}, just now]\n\n${said}\n\n(${answer})`;
        if (put(text)) markSeen(this.chatDir, id, [m.id]);
      }
    }
    this.changed();
  }

  /** Limits of one model that an earlier run met and that have not reset yet: those models are set aside from the start. */
  private knownLimits(): void {
    if (!this.limitsFile) return;
    const done = new Set<string>();
    for (const a of this.agents.values()) {
      const account = accountOf(a.config);
      if (done.has(account)) continue;
      done.add(account);
      for (const l of knownLimits(this.limitsFile, account)) this.modelOut(a.config, l.name, l.said, l);
    }
  }

  /** What stops this model being used on this seat's account, if a limit of its own was reached. */
  private limitOn(of: AgentConfig, c: ModelChoice): string | undefined {
    return (this.limited.get(accountOf(of)) ?? []).find((n) => limitNames(n, c));
  }

  /** What stops this seat's account being used, unless the user has logged in with another account since. */
  private stillOut(of: AgentConfig): string | undefined {
    const account = accountOf(of);
    const out = this.spent.get(account);
    if (!out) return undefined;
    const was = this.spentLogin.get(account);
    if (was === undefined || loginOf(of) === was) return out;
    this.usableAgain(account, 'its login changed: another account is used now');
    return undefined;
  }

  /** The account may be used again: whatever stopped at its limit is tried again. */
  private usableAgain(account: string, why: string): void {
    if (!this.spent.delete(account)) return;
    this.spentLogin.delete(account);
    const seats = [...this.agents.values()].filter((a) => accountOf(a.config) === account).map((a) => this.ctx.labels[a.config.id] ?? a.config.id);
    this.log('info', `${seats.join(' and ')} ${seats.length === 1 ? 'is' : 'are'} asked again after the plan's limit, as ${why}.`);
  }

  private outOfUsage(of: AgentConfig, said: string): void {
    const account = accountOf(of);
    if (this.spent.has(account)) return;
    this.spent.set(account, said);
    this.spentLogin.set(account, loginOf(of));
    const seats = [...this.agents.values()].filter((a) => accountOf(a.config) === account).map((a) => this.ctx.labels[a.config.id] ?? a.config.id);
    const rest = this.agents.size > seats.length ? ' The others carry on.' : '';
    this.log('warn', `${seats.join(' and ')} ${seats.length === 1 ? 'has' : 'have'} used up what the plan allows for now (${said.trim()}). Nothing more is asked of ${seats.length === 1 ? 'it' : 'them'} until you log in with another account, pick another model or write to ${seats.length === 1 ? 'it' : 'them'}.${rest}`);
  }

  private ready(kind?: Candidate['kind']): Candidate[] {
    return this.state.candidates.filter((c) => c.status === 'ready' && (!kind || c.kind === kind));
  }

  private get solving(): boolean {
    return this.config.mode === 'solve';
  }

  // ------------------------------------------------------------------ phases

  /** The run's own steps, start to end. */
  private async work(): Promise<void> {
    const followUp = this.state.parent !== undefined && !this.talking;
    const pick = followUp ? this.contestants.find((a) => a.id === this.to) : undefined;
    if (this.act) {
      // Asked for by the user already, as part of the run before: nobody decides how to handle it.
      this.state.route = { handle: 'do', agent: (pick ?? this.contestants[0]).id, why: '', by: 'user' };
      return this.doIt();
    }
    // First it is understood what is asked: the judge reads it in the project as it is, before any folder or branch is made.
    const eyes = this.canReadHere();
    const everyone = (): string[] => [...this.contestants.map((a) => a.id), ...(this.judge && !this.sandboxes.has(this.judge.id) ? [this.judge.id] : [])];
    if (followUp && pick && this.judge) {
      // The user named who it is for. The judge only says whether it is something to build or something to do.
      if (!eyes) await this.setup([this.judge.id], 0, false);
      await this.route(false, pick.id);
      if (this.state.route?.handle === 'do') return this.doIt();
      await this.setup(everyone(), 1, true);
    } else if (followUp && (pick || this.to === 'all')) {
      // The user named who works on it: nobody is asked to decide, and nobody else gets a copy.
      if (pick) {
        for (const a of this.contestants) if (a.id !== pick.id) this.agentState(a.id).skipped = true;
        this.contestants = [pick];
      }
      this.state.route = pick ? { handle: 'one', agent: pick.id, why: '', by: 'user' } : { handle: 'all', why: '', by: 'user' };
      this.changed();
      await this.setup([...this.contestants.map((a) => a.id), ...(this.judge ? [this.judge.id] : [])], 0, true);
    } else if (followUp && this.judge) {
      // A follow-up goes to the judge first, alone: it may be answered without anyone else.
      if (!eyes) await this.setup([this.judge.id], 0, false);
      await this.route(this.to === this.judge.id);
      if (this.state.reply) {
        return;
      }
      if (this.state.route?.handle === 'do') return this.doIt();
      await this.setup(everyone(), 1, true);
    } else if (eyes && !this.talking) {
      await this.intake(true);
      if (this.state.reply) return;
      if (this.state.route?.handle === 'do') return this.doIt();
      await this.setup(everyone(), 0, true);
    } else {
      await this.setup(everyone(), 0, true);
      if (!this.talking) await this.intake();
      if (this.state.route?.handle === 'do') return this.doIt();
    }
    if (this.talking) {
      // A discussion: the agents talk, the judge sums it up, nothing is built.
      await this.openTalk();
      return;
    }
    if (this.together) {
      await this.workTogether();
      await this.writeup();
      await this.branch();
      return;
    }
    await this.propose();
    if (!this.ready().length) {
      const why = this.state.candidates.map((c) => `${c.author}: ${c.error ?? 'failed'}`).join('; ');
      throw new Error(`No agent produced a usable result. ${why}`);
    }
    await this.testAll(this.ready('proposal'), 0);
    if (this.ready().length >= 2 && this.alive.size >= 2) {
      await this.review();
      await this.discuss();
      await this.triage();
      await this.converge();
    } else {
      this.skip('review', 0, 'only one candidate');
    }
    // Picking by hand: nobody names a winner, so there is nothing to write up or to put on a branch yet.
    if (this.solving && this.config.apply === 'manual') this.skip('judge', 0, 'you pick the result yourself');
    else {
      await this.peerRank();
      await this.decide();
    }
    await this.writeup();
    await this.branch();
  }

  async run(): Promise<RunState> {
    this.knownLimits();
    this.followChat();
    this.changed();
    let status: RunState['status'] = 'done';
    try {
      await this.work();
    } catch (e) {
      if (e instanceof Stopped || this.aborter.signal.aborted) {
        status = 'stopped';
      } else {
        status = 'failed';
        this.state.error = (e as Error).message;
      }
    }
    // The steps are over. No new message is taken; the ones already sent get their answer first.
    this.closing = true;
    if (this.chatTimer) clearInterval(this.chatTimer);
    this.readChat();
    while (this.answering.size) await Promise.allSettled([...this.answering]);
    // Nothing came of it that belongs on the branch made at the start: it is taken away again.
    if (this.state.start && this.state.branch?.name !== this.state.start.name) {
      await dropBranch(this.state.workspace, this.state.start).then((gone) => { if (gone) this.state.start!.gone = true; }, () => undefined);
    }
    // Stopped: the agents still running were told to stop; their sessions come back as they end.
    if (status === 'stopped' && this.inflight.size) await Promise.race([Promise.allSettled([...this.inflight]), new Promise((r) => setTimeout(r, 10_000).unref())]);
    this.state.status = status;
    this.state.endedAt = Date.now();
    for (const a of this.state.agents) {
      if (a.status === 'working') a.status = status === 'stopped' ? 'idle' : 'failed';
      else if (a.status === 'idle' && status === 'done') a.status = 'done';
      if (a.status !== 'failed') a.activity = '';
    }
    this.changed();
    return this.state;
  }

  /** Make the copies of `ids`. `last`: nobody else gets one after this, so a run without any contestant's copy ends here. */
  private async setup(ids: string[], round: number, last: boolean): Promise<void> {
    await this.phase('setup', round, async () => {
      const before = new Set(this.sandboxes.values());
      await Promise.all(
        ids.map(async (id) => {
          const had = this.talking || this.carryOn ? this.carry.copies[id] : undefined;
          const kept = had !== undefined && sandboxExists(had) && (path.basename(had) === ASIDE) === (this.state.away === true);
          const isJudge = id === this.judge?.id;
          // Where the project cannot be shared, a folder is a copy of it: a team, and a discussion, get one between them.
          const one = this.together || this.talking ? !(await (this.sharing ??= this.decideSharing())) : false;
          if (isJudge && one && !kept && this.canReadHere()) {
            // It only reads, so it reads in the project itself.
            this.sandboxes.set(id, this.state.workspace);
            return;
          }
          if (!isJudge && ((this.together && !this.talking) || (one && !kept))) {
            this.setAgent(id, 'working', 'opening the project');
            try {
              this.sandboxes.set(id, await (this.making ??= this.makeCommon()));
              this.setAgent(id, 'idle', '');
            } catch (e) {
              this.setAgent(id, 'failed', `could not open the project: ${(e as Error).message}`);
              this.stream(id, 'error', `Could not prepare the team's folder: ${(e as Error).message}`);
            }
            return;
          }
          // A discussion carries on where the agent was: in the copy an earlier run of this conversation left.
          // So does every agent after a run that was stopped before its result: its work is in that copy.
          if (had && kept) {
            this.sandboxes.set(id, had);
            this.borrowed.add(id);
            if (isShared(had)) this.state.shared = this.ctx.shared = true;
            return;
          }
          const dir = path.join(this.state.sandboxRoot, id);
          try {
            const shared = await (this.sharing ??= this.decideSharing());
            this.setAgent(id, 'working', shared ? 'opening the project' : this.state.away ? 'getting an empty folder' : 'getting its own copy of the project');
            await this.makeFolder(dir, shared);
            if (this.config.sandbox.setup && !this.state.away) {
              this.setAgent(id, 'working', 'running the setup command');
              const r = await runIn(dir, this.config.sandbox.setup, [], {
                shell: true,
                env: { ...process.env, ...this.harnessEnv(dir, id) },
                timeoutMs: this.config.sandbox.setupTimeoutSec * 1000,
                signal: this.aborter.signal,
              });
              if (r.code !== 0) throw new Error(`setup command failed (exit ${r.code}): ${tail(r.stderr || r.stdout, 500).trim()}`);
              await markBase(dir);
            }
            this.sandboxes.set(id, dir);
            // Carrying on, but its folder from then is gone: it still carries on in its session.
            if (had && this.carryOn) {
              for (const [k, session] of [...this.sessions]) {
                if (k.startsWith(`${id}\n${had}\n`)) this.sessions.set(`${id}\n${dir}\n${k.slice(`${id}\n${had}\n`.length)}`, session);
              }
            }
            this.setAgent(id, 'idle', '');
          } catch (e) {
            this.setAgent(id, 'failed', `could not prepare a copy: ${(e as Error).message}`);
            this.stream(id, 'error', `Could not prepare a copy of the project: ${(e as Error).message}`);
          }
        }),
      );
      this.check();
      if (last) await this.startBranch();
      if (last && !this.contestants.some((a) => this.sandboxes.has(a.id))) {
        const why = this.state.agents.map((a) => a.activity).filter(Boolean)[0] ?? '';
        throw new Error(`Could not prepare a copy of the project for any agent. ${why}`);
      }
      if (!this.attached) {
        if (!this.sandboxes.size) return;
        await this.attach();
        this.attached = true;
        return;
      }
      // Copies made after the attachments were placed take them from a copy that has them.
      const from = [...before].map((d) => path.join(d, '.arena', 'attachments')).find((d) => fs.existsSync(d));
      if (!from) return;
      for (const dir of this.sandboxes.values()) {
        // A shared sandbox reads the attachments where the run keeps them.
        if (!before.has(dir) && !isShared(dir) && dir !== this.state.workspace) await fs.promises.cp(from, path.join(dir, '.arena', 'attachments'), { recursive: true });
      }
    });
  }

  /** The one folder a team works in. After a run that was stopped before its result: the one it worked in then. */
  private async makeCommon(): Promise<string> {
    const had = this.carryOn ? this.team.map((a) => this.carry.copies[a.id]).find((d) => d && sandboxExists(d) && (path.basename(d) === ASIDE) === (this.state.away === true)) : undefined;
    if (had) {
      if (isShared(had)) this.state.shared = this.ctx.shared = true;
      return (this.common = had);
    }
    const dir = path.join(this.state.sandboxRoot, this.state.away ? ASIDE : 'team');
    let shared = await (this.sharing ??= this.decideSharing());
    if (shared && !(await sharedViewWorks(this.state.sandboxRoot))) {
      shared = false;
      this.log('info', 'This system cannot show one layered folder to several agents at once, so the team works in a copy of the project.');
    }
    await this.makeFolder(dir, shared);
    this.ctx.shared = shared;
    if (this.config.sandbox.setup && !this.state.away) {
      const r = await runIn(dir, this.config.sandbox.setup, [], {
        shell: true, env: { ...process.env, ...this.harnessEnv(dir, 'team') }, timeoutMs: this.config.sandbox.setupTimeoutSec * 1000, signal: this.aborter.signal,
      });
      if (r.code !== 0) throw new Error(`setup command failed (exit ${r.code}): ${tail(r.stderr || r.stdout, 500).trim()}`);
      await markBase(dir);
    }
    return (this.common = dir);
  }

  /** A folder to work in: from the project, or an empty one when what was asked has nothing to do with it. */
  private async makeFolder(dir: string, shared: boolean): Promise<void> {
    if (!this.state.away) return createSandbox({ workspace: this.state.workspace, dir, base: this.config.sandbox.base, link: this.config.sandbox.link, shared });
    const empty = path.join(this.state.sandboxRoot, 'empty');
    await fs.promises.mkdir(empty, { recursive: true });
    return createSandbox({ workspace: empty, dir, base: 'working', link: [], shared: false });
  }

  /**
   * The project as it is now, what is not committed included, on a branch of its own: made once it is
   * known that the work is about the project, before anyone starts. What comes of the work goes on it.
   * Nothing is checked out, and the user's files and current branch stay as they are.
   */
  private async startBranch(): Promise<void> {
    if (this.state.start || !this.solving || !this.config.branch || this.talking || this.state.away) return;
    const dir = this.contestants.map((a) => this.sandboxes.get(a.id)).find((d) => d && d !== this.state.workspace);
    if (!dir) return;
    const asked = this.state.title || this.state.prompt.trim().split('\n')[0];
    try {
      const made = await startBranch({ workspace: this.state.workspace, sandbox: dir, name: 'arena/' + branchSlug(asked, this.state.id) });
      if (!made) return;
      this.state.start = made;
      this.log('info', `The project as it is now${made.withUncommitted ? ', with what is not committed yet,' : ''} is on the new branch ${made.name}. The work starts from it, and the result goes on it. Your files and your current branch are not touched.`);
      this.changed();
    } catch (e) {
      this.log('info', `No branch was made before the work (${(e as Error).message}). The result can still be applied from here.`);
    }
  }

  /** The judge can read in the user's own project without being able to change it. A command of the user's own cannot be held to that. */
  private canReadHere(): boolean {
    return this.judge !== null && this.agents.get(this.judge.id)?.config.type !== 'custom';
  }

  /**
   * Whether the agents of this run share the project folder (each with its own layer of changes)
   * or get a copy each. Decided once, by trying it on the project.
   */
  private async decideSharing(): Promise<boolean> {
    if (this.state.away) return false;
    const mode = this.config.sandbox.mode;
    if (mode === 'copy') return false;
    const why = await shareable(this.state.workspace, this.state.sandboxRoot, this.config.sandbox.base);
    if (why && mode === 'shared') throw new Error(`The project folder cannot be shared: ${why}. Set "sandbox.mode" to "auto" or "copy".`);
    if (why) {
      this.log('info', `${this.together || this.talking ? 'The team works in one copy' : 'Every agent gets a copy'} of the project: ${why}.`);
      return false;
    }
    this.state.shared = true;
    this.ctx.shared = true;
    this.log('info', `The agents work in the project folder itself. Nothing is copied: ${this.together ? 'their' : 'each one\'s'} changes are kept apart, and your files stay as they are.`);
    this.changed();
    return true;
  }

  /**
   * A follow-up: the judge reads it and decides how much work it needs. It may answer a question
   * itself (the run ends with that answer), give a small change to one agent, or call everyone.
   * It also asks the user what must be asked, as at the start of any run.
   */
  /** `direct`: the user sent the follow-up to the judge itself. */
  private async route(direct = false, given?: string): Promise<void> {
    const judge = this.judge!;
    const eyes = !this.sandboxes.has(judge.id) && this.canReadHere();
    const dir = eyes ? this.state.workspace : this.sandboxes.get(judge.id);
    if (!dir) return;
    await this.phase('ask', 0, async (p) => {
      const canAsk = this.interactive && this.config.ask !== 'never';
      const result = await this.turn(judge.id, 'ask', 'reading your follow-up', routePrompt(this.unplaced(eyes), this.contestants.map((a) => a.id), canAsk, direct, given, eyes), dir, eyes ? 'eyes' : true);
      await this.putBack(dir);
      if (!result.ok) {
        p.note = `the judge could not be asked: ${result.error ?? ''}`;
        this.log('warn', `The judge could not read the follow-up (${result.error ?? 'no reply'}); ${given ? `${this.ctx.labels[given] ?? given} works on it` : 'every agent works on it'}.`);
        this.setAgent(judge.id, 'idle', '');
        if (given) this.only(given);
        return;
      }
      const j = extractJson(result.text) ?? {};
      const why = typeof j.why === 'string' ? j.why.trim() : '';
      this.understood(j, eyes && j.handle !== 'do' && j.handle !== 'answer');
      const others = (keep?: string): void => {
        for (const a of this.contestants) if (a.id !== keep) this.agentState(a.id).skipped = true;
      };
      if (j.handle === 'do') {
        const who = this.contestants.find((a) => a.id === (given ?? j.agent)) ?? this.contestants[0];
        this.only(who.id);
        this.state.route = { handle: 'do', agent: who.id, why };
        p.note = `${this.ctx.labels[who.id] ?? who.id} does it in the project`;
        this.changed();
        return;
      }
      if (given) {
        // The user named who works on it; the judge only said what kind of request it is.
        this.only(given);
        this.state.route = { handle: 'one', agent: given, why: '', by: 'user' };
        this.changed();
        const ask = canAsk ? parseQuestions(j.questions) : [];
        if (ask.length) await this.askUser('start', ask);
        return;
      }
      if (j.handle === 'answer') {
        const text = withoutJson(result.text).trim() || (typeof j.answer === 'string' ? j.answer.trim() : '');
        if (text) {
          this.state.route = { handle: 'answer', why };
          this.state.reply = { by: judge.id, text };
          others();
          p.note = 'the judge answered it';
          this.changed();
          return;
        }
      }
      if (j.handle === 'talk' && this.contestants.length > 1) {
        const first = this.contestants.find((a) => a.id === j.agent);
        this.state.route = { handle: 'talk', agent: first?.id, why };
        this.state.kind = 'talk';
        this.talking = true;
        p.note = 'the agents discuss it';
        this.log('info', `The judge read the follow-up as something for the agents to discuss${why ? `: ${why}` : '.'}`);
        return;
      }
      const pick = j.handle === 'one' ? this.contestants.find((a) => a.id === j.agent) : undefined;
      if (pick && this.contestants.length > 1) {
        others(pick.id);
        this.contestants = [pick];
        this.state.route = { handle: 'one', agent: pick.id, why };
        p.note = `${agentLabel(pick)} takes it alone`;
        this.log('info', `The judge gave the follow-up to ${agentLabel(pick)} alone${why ? `: ${why}` : '.'}`);
      } else {
        this.state.route = { handle: 'all', why };
      }
      this.changed();
      const questions = canAsk ? parseQuestions(j.questions) : [];
      if (questions.length) await this.askUser('start', questions);
    });
  }

  /** This run is one agent's: the others can still be called in. */
  private only(id: string): void {
    for (const a of this.contestants) if (a.id !== id) this.agentState(a.id).skipped = true;
    this.contestants = this.contestants.filter((a) => a.id === id);
  }

  /**
   * Something to be done, not built: an agent does it in the user's real project, with the user's own
   * request as its permission. Nothing is recorded, compared or put back there.
   */
  private async doIt(): Promise<void> {
    const id = this.state.route?.agent ?? this.contestants[0].id;
    this.only(id);
    this.state.route ??= { handle: 'do', agent: id, why: '' };
    await this.phase('act', 0, async (p) => {
      this.acting = id;
      try {
        const r = await this.turn(id, 'propose', 'doing it in your project', actPrompt(this.ctx, id, { pending: this.pending }), this.state.workspace, false);
        if (!r.ok) throw new Error(`${this.ctx.labels[id] ?? id} could not do it: ${r.error ?? 'no reply'}`);
        if (this.pending && asBool(extractJson(r.text)?.applied) === true) this.state.broughtIn = true;
        this.state.reply = { by: id, text: withoutJson(r.text).trim() || r.text.trim() };
        p.note = 'done in the real project';
      } finally {
        this.acting = undefined;
      }
    });
  }

  /**
   * Put what the user attached where every agent can read it, and name it in the task. A file of
   * the project that the copies already hold is named by its path; anything else is copied into
   * `.arena/attachments/` of every copy, which is never part of an agent's changes.
   */
  private async attach(): Promise<void> {
    if (!this.attachments.length) return;
    const { placed, files, texts } = await this.place(this.attachments);
    if (!placed.length) return;
    const parts = ['# Attached by the user', '', 'The user attached these to the task. Read them: they are part of it.'];
    if (files.length) parts.push('', 'Paths are relative to your working folder unless they start at the root:', '', ...files);
    for (const x of texts) parts.push('', x);
    this.ctx.task = `${this.ctx.task.trim()}\n\n${parts.join('\n')}`;
    this.state.attachments = placed;
    this.changed();
    this.log('info', `Attached: ${placed.map((p) => p.name).join(', ')}`);
  }

  /** Copy attachments to where every agent can read them, and word them for a prompt. */
  private async place(list: Attachment[]): Promise<{ placed: Attached[]; files: string[]; texts: string[] }> {
    const dirs = [...new Set(this.sandboxes.values())];
    const files: string[] = [];
    const texts: string[] = [];
    const placed: Attached[] = [];
    const taken = this.attachedNames;
    for (const a of list) {
      if (a.text !== undefined) {
        const fence = a.text.includes('```') ? '~~~~' : '```';
        texts.push(`${a.from ? `Text the user selected in ${a.from}` : `Text from the user (${a.name})`}:\n\n${fence}\n${a.text.replace(/\s+$/, '')}\n${fence}`);
        placed.push({ name: a.name, kind: 'text', where: '', text: a.text, from: a.from });
        continue;
      }
      if (!a.path) continue;
      const src = path.resolve(a.path);
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(src);
      } catch {
        this.log('warn', `An attached file was not found and is left out: ${a.path}`);
        continue;
      }
      const kind = st.isDirectory() ? 'folder' : /\.(png|jpe?g|gif|webp|bmp)$/i.test(src) ? 'image' : 'file';
      const rel = path.relative(this.state.workspace, src);
      const inProject = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      let where: string;
      const inViews = dirs.some((d) => isShared(d));
      if (inProject && dirs.every((d) => pathIn(d, rel) !== undefined && fs.existsSync(pathIn(d, rel)!))) {
        where = rel.split(path.sep).join('/');
      } else if (inViews) {
        // Agents that share the project folder have no folder of their own to copy into: one copy, outside the project, for all.
        const size = await sizeOf(src, ATTACH_LIMIT);
        if (size > ATTACH_LIMIT) {
          where = src;
        } else {
          const base = path.basename(src);
          let name = base;
          for (let n = 2; taken.has(name); n++) name = `${n}-${base}`;
          taken.add(name);
          where = path.join(this.state.sandboxRoot, 'attachments', name);
          try {
            await fs.promises.mkdir(path.dirname(where), { recursive: true });
            await fs.promises.cp(src, where, { recursive: true, filter: (s) => !SKIP_IN_ATTACHED.has(path.basename(s)) });
          } catch (e) {
            this.log('warn', `An attachment could not be copied and is left out: ${a.path} (${(e as Error).message})`);
            continue;
          }
        }
      } else {
        const size = await sizeOf(src, ATTACH_LIMIT);
        if (size > ATTACH_LIMIT) {
          // Too large to copy for every agent: they read it where it is.
          where = src;
        } else {
          const base = path.basename(src);
          let name = base;
          for (let n = 2; taken.has(name); n++) name = `${n}-${base}`;
          taken.add(name);
          where = `.arena/attachments/${name}`;
          try {
            for (const d of dirs) {
              await fs.promises.cp(src, path.join(d, '.arena', 'attachments', name), { recursive: true, filter: (s) => !SKIP_IN_ATTACHED.has(path.basename(s)) });
            }
          } catch (e) {
            this.log('warn', `An attachment could not be copied and is left out: ${a.path} (${(e as Error).message})`);
            continue;
          }
        }
      }
      const hint = kind === 'image' ? 'an image: look at it with your image or file tool' : kind === 'folder' ? 'a folder' : 'a file';
      files.push(`- \`${where}${kind === 'folder' ? '/' : ''}\` (${hint})`);
      placed.push({ name: a.name, kind, where, path: src });
    }
    return { placed, files, texts };
  }

  private harnessEnv(sandbox: string, candidate: string): Record<string, string> {
    return {
      ARENA_WORKSPACE: this.state.workspace,
      ARENA_SANDBOX: folderOf(sandbox),
      ARENA_CANDIDATE: candidate,
      ARENA_RUN_DIR: this.state.runDir,
    };
  }

  /** Record an agent's copy as a candidate. */
  private async capture(c: Candidate, result: TurnResult, label: string): Promise<void> {
    c.summary = result.text;
    if (!result.ok) {
      c.status = 'failed';
      c.error = result.error;
      return;
    }
    if (this.solving) {
      const snap = await snapshot(c.sandbox, label);
      c.patchFile = path.join(this.state.runDir, 'patches', `${c.id}.patch`);
      fs.writeFileSync(c.patchFile, snap.patch);
      c.commit = snap.commit;
      c.changedFiles = snap.changedFiles;
      c.insertions = snap.insertions;
      c.deletions = snap.deletions;
      this.stream(c.author, 'info', `${c.id} recorded: ${c.changedFiles.length} file${c.changedFiles.length === 1 ? '' : 's'} changed, +${c.insertions} -${c.deletions}`);
      if (snap.big.length) {
        const gb = (n: number): string => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
        const list = snap.big.slice(0, 8).map((b) => `${b.rel} (${gb(b.size)}) at ${b.at}`).join('; ');
        this.log('info', `${this.ctx.labels[c.author] ?? c.author} wrote ${snap.big.length} large file${snap.big.length === 1 ? '' : 's'} that ${snap.big.length === 1 ? 'is' : 'are'} not part of its result, so ${snap.big.length === 1 ? 'it is' : 'they are'} not stored again: ${list}${snap.big.length > 8 ? `, and ${snap.big.length - 8} more` : ''}. Copy what you want to keep before deleting the run.`);
      }
    } else if (await this.putBack(c.sandbox)) {
      this.stream(c.author, 'info', 'Files changed during a read-only turn were restored.');
    }
    c.status = 'ready';
  }

  /** Put the judge's questions to the user and wait. Answers become part of the task for every later turn. */
  private async askUser(stage: 'start' | 'merge', questions: UserQuestion[]): Promise<void> {
    if (!questions.length || !this.judge) return;
    this.state.pending = { stage, questions, askedAt: Date.now() };
    this.setAgent(this.judge.id, 'idle', 'waiting for your answer');
    this.stream(this.judge.id, 'info', `Asked you ${questions.length} question${questions.length === 1 ? '' : 's'}: ${questions.map((q) => q.question).join(' / ')}`);
    let answers: Record<string, string> | null;
    try {
      answers = await new Promise<Record<string, string> | null>((resolve, reject) => {
        const onAbort = (): void => reject(new Stopped());
        this.aborter.signal.addEventListener('abort', onAbort, { once: true });
        this.resolveAnswer = (a) => {
          this.aborter.signal.removeEventListener('abort', onAbort);
          resolve(a);
        };
      });
    } finally {
      this.state.pending = undefined;
      this.agentState(this.judge.id).activity = '';
    }
    let given = 0;
    const text = answers?.[ANSWER_TEXT]?.trim();
    if (text) {
      // One message for all the questions: it is settled as the answer to them together.
      given = questions.length;
      this.state.clarifications.push({ question: questions.map((q) => q.question).join(' / '), answer: text, by: 'user' });
      answers = null;
    }
    for (const q of questions) {
      const a = answers?.[q.id]?.trim();
      if (!a) continue;
      given++;
      this.state.clarifications.push({ question: q.question, answer: a, by: 'user' });
    }
    this.stream(this.judge.id, 'info', text ? 'Your message answers the questions.' : given ? `You answered ${given} of ${questions.length}.` : 'You left it to the agents.');
    this.changed();
  }

  private get judgeAsks(): boolean {
    return this.interactive && this.judge !== null && this.sandboxes.has(this.judge.id);
  }

  /** What the judge made of the request beside how to handle it: what it is called, and whether it is about the open project at all. */
  private understood(j: Record<string, unknown>, mayLeave: boolean): void {
    if (typeof j.name === 'string' && j.name.trim()) this.state.title = j.name.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (mayLeave && asBool(j.project) === false) {
      this.state.away = this.ctx.away = true;
      // The project's own tests say nothing about something that is not about the project.
      this.config.test.command = this.ctx.testCommand = this.state.testCommand = '';
      this.log('info', 'This is not about the open project, so the project is left alone: nothing is copied and no branch is made.');
    }
    this.changed();
  }

  /** For the judge's first reading, before any folder is there: attachments are named by where they are now. */
  private unplaced(eyes: boolean): PromptContext {
    if (!eyes || !this.attachments.length) return this.ctx;
    const list = this.attachments.map((a) => (a.text !== undefined ? `Text${a.from ? ` from ${a.from}` : ` (${a.name})`}:\n\n~~~~\n${a.text.slice(0, 20_000)}\n~~~~` : `- ${a.path}`));
    return { ...this.ctx, task: `${this.ctx.task.trim()}\n\n# Attached by the user\n\n${list.join('\n\n')}` };
  }

  /**
   * Before any work: the judge reads the task and decides whether the user must be asked anything.
   * `first`: nothing is set up yet. It reads in the project as it is, and also says what kind of
   * request it is, so that only what is needed gets made.
   */
  private async intake(first = false): Promise<void> {
    if (!first && !this.judgeAsks) return;
    // With questions off the judge still reads the task once, when it could be a request for a discussion.
    const asks = this.interactive && this.config.ask !== 'never';
    if (!first && !asks && this.contestants.filter((a) => this.sandboxes.has(a.id)).length < 2 && !this.together) return;
    const judge = this.judge!;
    await this.phase('ask', 0, async (p) => {
      const dir = first ? this.state.workspace : this.sandboxes.get(judge.id)!;
      const active = this.contestants.filter((a) => first || this.sandboxes.has(a.id)).map((a) => a.id);
      const mayTalk = active.length > 1;
      const result = await this.turn(judge.id, 'ask', 'reading the task', intakePrompt(this.unplaced(first), active, mayTalk, first, asks), dir, first ? 'eyes' : true);
      await this.putBack(dir);
      const read = result.ok ? extractJson(result.text) : undefined;
      const questions = result.ok && asks ? parseQuestions(read?.questions) : [];
      const said = result.ok ? withoutJson(result.text).trim() : '';
      if (first && read) {
        if (asBool(read.answer_now) === true && said) {
          this.state.route = { handle: 'answer', why: '' };
          this.state.reply = { by: judge.id, text: said };
          this.understood(read, false);
          for (const a of this.contestants) this.agentState(a.id).skipped = true;
          p.note = 'the judge answered it';
          this.changed();
          return;
        }
        this.understood(read, asBool(read.just_do) !== true);
        this.state.brief = said || undefined;
      }
      // `discussion` is what earlier versions asked for: a reply that still uses it means the same.
      if (asBool(read?.just_do) === true) {
        this.state.route = { handle: 'do', agent: active[0], why: '' };
        this.changed();
        p.note = `${this.ctx.labels[active[0]] ?? active[0]} does it in the project`;
        return;
      }
      if (mayTalk && asBool(read?.only_talk ?? read?.discussion) === true) {
        // Asked to talk it over: the agents do that from the start, instead of each building alone first.
        this.talking = true;
        this.state.kind = 'talk';
        this.log('info', 'The judge read the task as something for the agents to talk over: they discuss it with each other, and nothing is built.');
      }
      if (!result.ok) {
        p.note = `the judge could not be asked: ${result.error ?? ''}`;
        this.log('warn', `The judge could not decide what to ask (${result.error ?? 'no reply'}); starting without questions.`);
        // A judge that failed here may well work later; do not leave it marked failed.
        this.setAgent(judge.id, 'idle', '');
        return;
      }
      if (!questions.length) {
        p.note = 'nothing to ask';
        return;
      }
      await this.askUser('start', questions);
    });
  }

  /** Before the common solution: the judge sorts the questions the agents raised, and asks the user what is left. */
  private async triage(): Promise<void> {
    if (this.config.ask !== 'always' || !this.judgeAsks || !this.raised.length) return;
    const judge = this.judge!;
    await this.phase('ask', 1, async (p) => {
      const dir = this.sandboxes.get(judge.id)!;
      const result = await this.turn(judge.id, 'ask', 'sorting the agents\' questions', triagePrompt(this.ctx, this.raised, this.ready('proposal')), dir, true);
      await this.putBack(dir);
      if (!result.ok) {
        p.note = `the judge could not sort the questions: ${result.error ?? ''}`;
        this.setAgent(judge.id, 'idle', '');
        return;
      }
      const j = extractJson(result.text) ?? {};
      for (const a of Array.isArray(j.answered) ? (j.answered as Record<string, unknown>[]) : []) {
        if (a && typeof a.question === 'string' && typeof a.answer === 'string' && a.answer.trim()) {
          this.state.clarifications.push({ question: a.question, answer: a.answer.trim(), by: 'judge' });
        }
      }
      this.changed();
      const questions = parseQuestions(j.questions);
      if (!questions.length) {
        p.note = 'the judge settled the agents\' questions itself';
        return;
      }
      await this.askUser('merge', questions);
    });
  }

  // ------------------------------------------------------- working together

  /**
   * The agents make one result, at the same time, in one folder. They settle between them who does
   * what, work, look at each other's work and close it together. Then the tests run and the judge
   * looks at it as the user would; what is missing goes back to the same people, a few times at most.
   */
  private async workTogether(): Promise<void> {
    const dir = this.common;
    const ids = this.contestants.map((a) => a.id).filter((id) => this.sandboxes.has(id));
    if (!dir || !ids.length) throw new Error('The project could not be opened for the agents.');
    const result: Candidate = {
      id: 'team', author: ids.includes(this.config.lead) ? this.config.lead : ids[0], by: [...ids], kind: 'proposal', round: 0, status: 'building', sandbox: dir,
      summary: '', changedFiles: [], insertions: 0, deletions: 0,
    };
    this.state.candidates.push(result);
    const crew = (this.crew = { ids: [...ids], lead: result.author, result, reports: new Map<string, string>(), busy: new Set<string>(), out: new Set<string>(), tasks: [] as Promise<void>[], open: false, round: 0, error: undefined as unknown });
    this.changed();
    let points: string[] = [];
    let from = '';
    for (let round = 0; ; round++) {
      const left = this.config.maxRounds - round;
      crew.round = round;
      await this.phase('propose', round, async (p) => {
        await this.atOneDesk((id) => (round === 0 ? togetherPrompt(this.ctx, id, crew) : againPrompt(this.ctx, id, crew, points, from)));
        const said = (this.state.chat ?? []).filter((m) => m.t >= p.startedAt).length;
        if (said) p.note = `${said} message${said === 1 ? '' : 's'} between them`;
      });
      const report = crew.reports.get(crew.lead) ?? [...crew.reports.values()].at(-1);
      if (report === undefined) {
        if (round === 0) throw new Error(`No agent could finish its work. ${ids.map((id) => this.agentState(id).activity).filter(Boolean).join(' ')}`);
        this.log('warn', 'The agents could not take the result up again, so it stands as it was.');
      }
      try {
        await this.capture(result, { ok: true, text: report ?? result.summary }, `the team's result${round ? `, round ${round + 1}` : ''}`);
      } catch (e) {
        result.status = 'failed';
        result.error = (e as Error).message;
        throw e;
      }
      this.changed();
      if (this.solving && this.config.test.command) {
        await this.testAll([result], round);
        const t = result.test;
        const failed = t ? t.cases.filter((c) => !c.pass).map((c) => c.id) : [];
        if (t && t.passed < t.total && left > 0 && report !== undefined) {
          points = [`\`${this.config.test.command}\` passes ${t.passed} of ${t.total}. Failing: ${failed.slice(0, 20).join(', ') || 'see the output'}. The whole output is in ${t.logFile}. A case that failed before your change too is not yours: say so in the report.`];
          from = 'The tests do not all pass.';
          (this.state.checks ??= []).push({ t: Date.now(), round, by: 'tests', accept: false, points });
          this.putUp('tests', [`Make the tests pass: ${t.passed} of ${t.total} do`]);
          this.changed();
          continue;
        }
      }
      // Picking by hand: the user looks at it, not the judge.
      if (this.solving && this.config.apply === 'manual') {
        this.skip('judge', 0, 'you look at the result yourself');
        return;
      }
      const back = await this.accept(result, round, report === undefined ? 0 : left, points);
      if (!back.length) return;
      points = back;
      this.putUp(this.judge!.id, back);
      from = `${this.ctx.labels[this.judge!.id] ?? 'The judge'} looked at it for the user and is not content yet.`;
    }
  }

  /** The judge looks at the team's result where it was made. What it sends back; nothing when the result stands (and the verdict is in). */
  private async accept(c: Candidate, round: number, left: number, before: string[]): Promise<string[]> {
    const judge = this.judge;
    const plain = (reasons: string): Verdict => ({ winner: c.id, decidedBy: 'only-candidate', consensus: true, reasons, risks: [], followups: [] });
    if (!judge || !this.sandboxes.has(judge.id)) {
      this.skip('judge', round, 'no judge: the agents checked it themselves');
      this.state.verdict = plain('');
      this.changed();
      return [];
    }
    return this.phase('judge', round, async (p) => {
      const r = await this.turn(judge.id, 'judge', 'checking the result', acceptPrompt(this.ctx, c, { left, before: before.length ? before : undefined }), c.sandbox, true);
      await this.putBack(c.sandbox).catch(() => false);
      const j = r.ok ? extractJson(r.text) : undefined;
      const accept = asBool(j?.accept);
      if (!j || accept === undefined) {
        p.note = r.ok ? 'the judge gave no clear answer; the result stands' : `the judge could not be asked: ${r.error ?? ''}`;
        this.setAgent(judge.id, 'idle', '');
        this.state.verdict = plain('');
        return [];
      }
      const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
      const points = asStringList(j.fix).filter((x) => x.trim());
      (this.state.checks ??= []).push({ t: Date.now(), round, by: judge.id, accept, points: accept ? [] : points, reasons: str(j.reasons) || undefined });
      if (!accept && points.length && left > 0) {
        p.note = `sent back: ${points.length} point${points.length === 1 ? '' : 's'}`;
        this.stream(judge.id, 'info', `Sent it back: ${points.join(' / ')}`);
        this.changed();
        return points;
      }
      const confidence = typeof j.confidence === 'number' && j.confidence >= 0 && j.confidence <= 1 ? j.confidence : undefined;
      this.state.verdict = {
        winner: c.id, decidedBy: 'judge', consensus: true, confidence, reasons: str(j.reasons) || withoutJson(r.text).trim(),
        risks: [...(accept ? [] : points), ...asStringList(j.risks)], followups: asStringList(j.followups),
      };
      this.state.after = str(j.after) || undefined;
      p.note = accept ? 'accepted' : 'taken as it is, with what is still open named';
      return [];
    });
  }

  /** What came back is on the board too, for whoever takes it. The agents read it in their next prompt, so nobody is told twice. */
  private putUp(by: string, points: string[]): void {
    if (!this.together) return;
    for (const point of points) {
      const short = /^(.{12,110}?)[.;:](?:\s|$)/.exec(point)?.[1] ?? (point.length > 110 ? `${point.slice(0, 107).replace(/\s+\S*$/, '')}…` : point);
      const m = post(this.chatDir, { from: by, to: 'all', text: short === point ? '' : point, card: { op: 'put', title: short } });
      for (const a of this.team) markSeen(this.chatDir, a.id, [m.id]);
      this.quiet.add(m.id);
    }
    this.readChat();
  }

  /** The user puts up a card themselves: whoever suits it best picks it up. */
  putCard(title: string): boolean {
    const text = title.replace(/\s+/g, ' ').trim();
    if (!text || !this.crew?.open || this.state.status !== 'running') return false;
    post(this.chatDir, { from: 'user', to: 'all', text: '', card: { op: 'put', title: text.slice(0, 300) } });
    this.readChat();
    return true;
  }

  /** Everyone at work in the one folder, until nobody is busy and nobody has anything left to answer. */
  private async atOneDesk(opening: (id: string) => string): Promise<void> {
    const crew = this.crew!;
    const dir = this.common!;
    await openTogether(dir);
    crew.open = true;
    const apart = this.shareMinds();
    crew.tasks = this.contestants.filter((a) => crew.ids.includes(a.id) && !crew.out.has(a.id)).map((a) => this.member(a, () => opening(a.id)));
    try {
      // Whoever is called in meanwhile adds a task of its own.
      for (let n = 0; n < crew.tasks.length; n++) await crew.tasks[n];
    } finally {
      crew.open = false;
      apart();
      for (const id of crew.ids) this.standby.delete(id);
      await closeTogether(dir);
    }
    if (crew.error) throw crew.error;
  }

  /**
   * While they work, what goes through one agent's mind reaches the others as it happens, so that
   * one who sees it go wrong, or knows what it is looking for, can step in (`guide`) before it is
   * done rather than after. Only between two that are both in the middle of a step, only when there
   * is something new, and at most about once a minute each.
   */
  private shareMinds(): () => void {
    const crew = this.crew!;
    const upTo = new Map<string, number>();
    const last = new Map<string, number>();
    const began = Date.now();
    const timer = setInterval(() => {
      if (!this.config.minds || this.aborter.signal.aborted) return;
      for (const to of crew.ids) {
        const put = this.live.get(to);
        if (!put || !crew.busy.has(to) || Date.now() - (last.get(to) ?? began) < Arena.mindEveryMs) continue;
        const minds: { from: string; text: string; t: number }[] = [];
        for (const from of crew.ids) {
          if (from === to || !crew.busy.has(from)) continue;
          const since = upTo.get(`${to}\n${from}`) ?? 0;
          const fresh = (this.recent.get(from) ?? []).filter((i) => i.t > since && (i.kind === 'thinking' || i.kind === 'text'));
          const text = fresh.slice(-4).map((i) => withoutJson(i.text).replace(/[*#]+/g, '').replace(/\s+/g, ' ').trim()).filter((x) => x.length > 30).join('\n');
          // The end of a thought is where it has got to.
          if (text) minds.push({ from, text: text.length > 900 ? `…${text.slice(-900).replace(/^\S*\s/, '')}` : text, t: fresh[fresh.length - 1].t });
        }
        if (!minds.length || !put(mindPrompt(this.ctx, minds), true)) continue;
        last.set(to, Date.now());
        for (const m of minds) {
          upTo.set(`${to}\n${m.from}`, m.t);
          this.push(to, { t: Date.now(), kind: 'mind', text: m.text, from: m.from });
        }
      }
    }, Math.min(2000, Math.max(50, Arena.mindEveryMs / 4)));
    timer.unref();
    return () => clearInterval(timer);
  }

  /** What was said to someone who is being called in, and what it finds on the desk. */
  private async joining(id: string, again = false): Promise<string> {
    const heard = unheard(this.chatDir, id);
    markSeen(this.chatDir, id, heard.map((m) => m.id));
    const files = (await peek(this.common!).catch(() => ({ files: [], more: 0 }))).files.map((f) => f.rel);
    return joinPrompt(this.ctx, id, this.crew!, [again ? '(You were at work here before and had to stop. You can go on now: what you did is still in this folder. The others may have taken over your part meanwhile, so first find out what is still open.)' : '', this.heardLines(heard)].filter(Boolean).join('\n\n') || '(You were asked to join in.)', files);
  }

  private heardLines(heard: ChatMessage[]): string {
    const name = (m: string): string => (m === 'user' ? 'The user' : (this.ctx.labels[m] ?? m));
    const all = readChat(this.chatDir);
    return heard.map((m) => `${name(m.from)}${m.to === 'all' ? ' (to everyone)' : ''}: ${spoken(m, all)}`).join('\n\n');
  }

  /** One agent at the desk: its own long turn, then a short one each time a teammate or the user needs it again. */
  private async member(a: AgentConfig, opening: () => string | Promise<string>): Promise<void> {
    const crew = this.crew!;
    const dir = this.common!;
    const id = a.id;
    const edits = !this.solving;
    crew.busy.add(id);
    try {
      const prompt = await opening();
      let r = await this.turn(id, 'propose', crew.round ? 'taking it up again' : 'working on it with the others', prompt, dir, edits);
      for (let notes = await this.untilUsable(a, crew.busy); notes; notes = await this.untilUsable(a, crew.busy)) {
        r = await this.turn(id, 'propose', 'carrying on after its limit', afterLimitPrompt(prompt, notes.length ? Arena.noteLines(notes) : '', this.solving), dir, edits);
        if (r.ok) break;
      }
      if (!r.ok) return this.leaves(id, r.error ?? 'unknown error');
      this.alive.add(id);
      crew.reports.set(id, r.text);
      crew.busy.delete(id);
      this.restsNow(id, r.text);
      const said: UserNote[] = [];
      this.standby.set(id, said);
      const answers = (n: UserNote): boolean => n.waiting?.includes(id) === true || n.replies?.some((x) => x.by === id) === true;
      let wakes = 0;
      for (;;) {
        this.check();
        const notes = [...said.splice(0), ...this.notesFor(id, true).filter((n) => !answers(n))];
        const heard = notes.length || this.callsFor(id) ? this.unheardBy(id, notes.length ? 0 : Arena.wakeAfterMs) : [];
        if ((notes.length || heard.length) && wakes++ < Arena.wakeLimit) {
          crew.busy.add(id);
          for (const n of notes) if (!n.seenBy.includes(id)) n.seenBy.push(id);
          const back = await this.turn(id, 'propose', notes.length ? 'taking in your message' : 'back at it', wakePrompt(this.ctx, id, crew, this.heardLines(heard), notes.length ? Arena.noteLines(notes) : ''), dir, edits);
          if (back.ok) {
            const stands = /^\s*[`*]*@stands\b/i.test(back.text);
            if (!stands) crew.reports.set(id, back.text);
            crew.busy.delete(id);
            this.restsNow(id, stands ? '' : back.text);
          } else {
            this.setAgent(id, 'idle', '');
            this.stream(id, 'error', `Could not take that in (${back.error ?? 'no reply'}); its work stands as it was.`);
          }
          crew.busy.delete(id);
          continue;
        }
        const judge = this.judge?.id;
        const open = this.state.notes.some((n) => !n.inTalk && n.waiting?.some((x) => x === judge || (!n.ask && this.standby.has(x))));
        // Something just said to someone at the desk: it is about to be called back, and may need the others.
        const spoken = wakes < Arena.wakeLimit && crew.ids.some((x) => !crew.out.has(x) && this.callsFor(x));
        if (!crew.busy.size && !open && !spoken) break;
        await new Promise((next) => setTimeout(next, 100));
      }
    } catch (e) {
      crew.error ??= e;
    } finally {
      crew.busy.delete(id);
      this.standby.delete(id);
    }
  }

  /** An agent has nothing more to do for now: whoever is still at work, or waiting for it, hears so with its last words. */
  private restsNow(id: string, text: string): void {
    const crew = this.crew!;
    const last = text.trim();
    for (const to of crew.ids) {
      if (to === id || !crew.busy.has(to)) continue;
      this.live.get(to)?.(`[${this.ctx.labels[id] ?? id} has nothing more to do for now${last ? ' and closed with this' : ''}]${last ? `\n\n${last.length > 1500 ? last.slice(0, 1500) + ' …' : last}` : ''}\n\n(It is called back when you say something to it.)`);
    }
  }

  /**
   * Whether something said to an agent that has finished is worth calling it back for. What came of
   * a card, or a yes to one, can wait until it is called for something else; whoever closes the work hears it.
   */
  private callsFor(id: string): boolean {
    return unheard(this.chatDir, id).some((m) => !m.card || (m.card.op !== 'for' && (m.card.op !== 'done' && m.card.op !== 'drop' || this.crew?.lead === id)));
  }

  /** An agent cannot go on: the others hear it at once and take over its part. */
  private leaves(id: string, why: string): void {
    const crew = this.crew!;
    crew.out.add(id);
    this.alive.delete(id);
    this.agentState(id).stopped = why.trim();
    const rest = crew.ids.filter((x) => !crew.out.has(x));
    const name = this.ctx.labels[id] ?? id;
    this.stream(id, 'error', `Had to stop: ${why}`);
    this.log('warn', `${name} had to stop (${why.trim()}).${rest.length ? ' The others take over its part.' : ''}`);
    for (const c of cardsOf(readChat(this.chatDir))) if (c.status === 'taken' && c.who === id) post(this.chatDir, { from: id, to: 'all', text: '', card: { op: 'free', n: c.n } });
    if (!rest.length) return;
    if (crew.lead === id) {
      crew.lead = rest[0];
      crew.result.author = rest[0];
    }
    for (const to of rest) {
      post(this.chatDir, { from: id, to, text: `(${name} had to stop: ${why.trim()}. Its files are in the folder. Take over what it was on.${crew.lead === to ? ' You write the report to the user.' : ''})` });
    }
    this.readChat();
  }

  private async propose(): Promise<void> {
    await this.phase('propose', 0, async (p) => {
      const active = this.contestants.filter((a) => this.sandboxes.has(a.id));
      /** Agents still building, or reworking. The step is open until none is. */
      const busy = new Set(active.map((a) => a.id));
      const judge = this.judge?.id;
      // Started whenever two or more work: looking can be turned on while they do.
      const stopWatching = active.length > 1 ? this.watchPeers(active.map((a) => a.id)) : undefined;
      // With `grace`: once one result passes every test, the agents still on their first one get a set time more.
      const began = Date.now();
      const first = new Set(active.map((a) => a.id));
      // Read when a result is in, not now: it can be turned on or off while they work.
      const grace = (): boolean => this.config.grace > 0 && this.solving && !!this.config.test.command && active.length > 1;
      if (this.solving && active.length > 1) for (const a of active) this.cuts.set(a.id, new AbortController());
      let timer: ReturnType<typeof setTimeout> | undefined;
      let graced = '';
      let left: string[] = [];
      try {
        await Promise.all(
          active.map(async (a) => {
            const c: Candidate = {
              id: a.id, author: a.id, kind: 'proposal', round: 0, status: 'building', sandbox: this.sandboxes.get(a.id)!,
              summary: '', changedFiles: [], insertions: 0, deletions: 0,
            };
            this.state.candidates.push(c);
            this.changed();
            const others = active.filter((o) => o.id !== a.id).map((o) => o.id);
            const prompt = proposePrompt(this.ctx, a.id, others);
            let result = await this.turn(a.id, 'propose', this.solving ? 'solving' : 'answering', prompt, c.sandbox, !this.solving);
            // Cut off by its plan's limit: it waits while the step is open, and carries on once it can be used again.
            for (let notes = await this.untilUsable(a, busy); notes; notes = await this.untilUsable(a, busy)) {
              result = await this.turn(a.id, 'propose', this.solving ? 'carrying on after its limit' : 'answering, after its limit', afterLimitPrompt(prompt, notes.length ? Arena.noteLines(notes) : '', this.solving), c.sandbox, !this.solving);
              if (result.ok) break;
            }
            first.delete(a.id);
            if (!first.size && timer) clearTimeout(timer);
            const cut = this.cuts.get(a.id)?.signal.aborted === true && !result.ok;
            this.cuts.delete(a.id);
            if (cut) {
              c.status = 'failed';
              c.error = 'stopped: another result passed every test and this one was not finished in the time the others were given';
              left.push(a.id);
              this.setAgent(a.id, 'idle', '');
              this.stream(a.id, 'info', `Stopped before it finished: ${graced}. The run goes on without its ${this.solving ? 'solution' : 'answer'}.`);
              busy.delete(a.id);
              this.changed();
              return;
            }
            try {
              await this.capture(c, result, `proposal by ${a.id}`);
            } catch (e) {
              c.status = 'failed';
              c.error = (e as Error).message;
            }
            if (c.status === 'ready') this.alive.add(a.id);
            else this.stream(a.id, 'error', `No usable ${this.solving ? 'solution' : 'answer'}: ${c.error ?? 'unknown error'}`);
            this.changed();
            busy.delete(a.id);
            if (c.status !== 'ready') return;
            if (grace() && !graced && first.size) {
              // Tested now, not after everyone is done: if it passes, nobody needs to be waited for much longer.
              // Tests that may not run side by side wait for each other here too.
              await (this.config.test.parallel ? this.testOne(c) : alone('\0tests', () => this.testOne(c)));
              this.early.add(c);
              const t = c.test;
              if (!graced && first.size && t && t.total > 0 && t.passed === t.total) {
                const took = Date.now() - began;
                const wait = Math.max(Arena.graceFloorMs, Math.round(this.config.grace * took));
                const late = [...first].map((id) => this.ctx.labels[id] ?? id).join(' and ');
                graced = `${this.ctx.labels[a.id] ?? a.id} passed every test after ${minutes(took)}, and the others were given ${minutes(wait)} more`;
                this.log('info', `${graced}: ${late} ${first.size === 1 ? 'is' : 'are'} stopped if not finished by then (grace ${this.config.grace}).`);
                timer = setTimeout(() => {
                  // Turned off meanwhile: everyone is waited for after all.
                  if (!grace()) return;
                  for (const id of first) this.cuts.get(id)?.abort();
                }, wait);
              }
            }
            // Finished, while others still build: what reaches this agent now can still change its result.
            const said: UserNote[] = [];
            this.standby.set(a.id, said);
            const answers = (n: UserNote): boolean => n.waiting?.includes(a.id) === true || n.replies?.some((r) => r.by === a.id) === true;
            for (;;) {
              this.check();
              // Said to everyone with a judge to answer it: nobody asks this agent, it takes it in as a working agent does.
              const plain = this.notesFor(a.id, true).filter((n) => !answers(n));
              const mine = said.splice(0);
              if (plain.length || mine.length) {
                busy.add(a.id);
                await this.rework(c, prompt, [...mine, ...plain]);
                busy.delete(a.id);
                continue;
              }
              // What the others said to it after its step ended (or while it worked, and it never listened):
              // nothing of its own is running to hear it, so it gets a short turn of its own session for it.
              const heard = this.unheardBy(a.id);
              if (heard.length) {
                busy.add(a.id);
                await this.hear(c, prompt, heard);
                busy.delete(a.id);
                continue;
              }
              // An answer still being written may end in "my result has to change", and the judge's may bring an instruction.
              const open = this.state.notes.some((n) => !n.inTalk && n.waiting?.some((id) => id === judge || (!n.ask && this.standby.has(id))));
              if (!busy.size && !open) break;
              await new Promise((r) => setTimeout(r, 100));
            }
            this.standby.delete(a.id);
          }),
        );
      } finally {
        if (timer) clearTimeout(timer);
        this.cuts.clear();
        this.standby.clear();
        await stopWatching?.();
      }
      const notes: string[] = [];
      if (stopWatching && (this.state.looks !== undefined || this.config.watch === 'peers')) {
        const looks = this.state.looks ?? 0;
        const said = this.state.watch?.length ?? 0;
        notes.push(`the agents looked at each other's work ${looks} time${looks === 1 ? '' : 's'}: ${said ? `${said} remark${said === 1 ? '' : 's'}` : 'nothing to remark on'}`);
      }
      if (left.length) notes.push(`not waited for: ${left.map((id) => this.ctx.labels[id] ?? id).join(', ')} (${graced})`);
      if (notes.length) p.note = notes.join('; ');
    });
  }

  /** Messages on the agents' line that `id` has not heard, once the newest is a few seconds old; they count as heard from here. */
  private unheardBy(id: string, after = Arena.hearAfterMs): ChatMessage[] {
    if (!this.ctx.liveTalk) return [];
    const list = unheard(this.chatDir, id);
    if (!list.length || Date.now() - list[list.length - 1].t < after) return [];
    markSeen(this.chatDir, id, list.map((m) => m.id));
    return list;
  }

  /**
   * A finished agent hears what the others said to it: it answers them with `say`, and says whether its
   * result has to change. If it does, it reworks it, as for a message from the user.
   */
  private async hear(c: Candidate, prompt: string, heard: ChatMessage[]): Promise<void> {
    const id = c.author;
    const name = (m: string): string => (m === 'user' ? 'The user' : (this.ctx.labels[m] ?? m));
    const text = heard.map((m) => `${name(m.from)}${m.to === 'all' ? ' (to everyone)' : ''}: ${m.text}`).join('\n\n');
    this.stream(id, 'info', `Its step is over, so it hears in a short turn what was said to it (${heard.length} message${heard.length === 1 ? '' : 's'}).`);
    const r = await this.turn(id, 'propose', 'hearing what the others said', hearPrompt(this.ctx, id, text, c.summary, this.solving), c.sandbox, true);
    if (!r.ok) {
      // Its result stands; not hearing is not a failure of the agent.
      this.setAgent(id, 'idle', '');
      this.stream(id, 'error', `Could not hear what was said to it (${r.error ?? 'no reply'}); its result stands.`);
      return;
    }
    if (asBool(extractJson(r.text)?.rework) === true) await this.rework(c, prompt, [], `What the others said to you after you finished:\n\n${text}`);
  }

  /** A finished result is taken up again for what reached its author afterwards. If that fails, the result stands as it was. */
  private async rework(c: Candidate, prompt: string, notes: UserNote[], heard?: string): Promise<void> {
    const id = c.author;
    for (const n of notes) if (!n.seenBy.includes(id)) n.seenBy.push(id);
    const line = (text: string, failed = false): void => {
      for (const n of notes) {
        const r: NoteReply = { t: Date.now(), by: id, text, auto: true };
        if (failed) r.failed = true;
        (n.replies ??= []).push(r);
      }
      this.changed();
    };
    const stands = (why: string): void => {
      this.stream(id, 'error', `Could not rework the result (${why}); the earlier one stands.`);
      line(`could not rework its result (${why}); its earlier result stands.`, true);
    };
    const result = await this.turn(id, 'propose', 'reworking its result for your message', reworkPrompt(prompt, heard ?? Arena.noteLines(notes), this.solving), c.sandbox, !this.solving);
    if (!result.ok) {
      // What a failed turn left in the folder is not part of the result that stands.
      if (this.solving) await this.putBack(c.sandbox).catch(() => false);
      this.setAgent(id, 'idle', '');
      return stands(result.error ?? 'no reply');
    }
    const was = c.summary;
    try {
      await this.capture(c, result, `proposal by ${id}, reworked`);
      this.early.delete(c);
      line('reworked its result for this.');
    } catch (e) {
      c.summary = was;
      c.status = 'ready';
      stands((e as Error).message);
    }
  }

  private async testAll(candidates: Candidate[], round: number): Promise<void> {
    if (!this.solving || !this.config.test.command) {
      if (round === 0) this.skip('test', 0, this.solving ? 'no test command configured' : 'nothing to test in discuss mode');
      return;
    }
    if (!candidates.length) return;
    await this.phase('test', round, async (p) => {
      // Tested while the others were still working, and not changed since.
      const done = candidates.filter((c) => this.early.has(c) && c.test);
      const todo = candidates.filter((c) => !done.includes(c));
      if (this.config.test.parallel) await Promise.all(todo.map((c) => this.testOne(c)));
      else for (const c of todo) await this.testOne(c);
      if (done.length) p.note = `${done.map((c) => c.id).join(', ')} tested while the others were still working`;
      this.check();
    });
  }

  private async testOne(c: Candidate): Promise<void> {
    this.check();
    this.setAgent(c.author, 'working', `testing ${c.id}`);
    this.stream(c.author, 'phase', `testing ${c.id}`);
    c.test = await runTests({
      config: this.config.test,
      sandbox: c.sandbox,
      logFile: path.join(this.state.runDir, 'tests', `${c.id}.log`),
      env: this.harnessEnv(c.sandbox, c.id),
      signal: this.aborter.signal,
    });
    // Whatever the tests wrote into the copy is not part of anyone's solution.
    await this.putBack(c.sandbox);
    const failed = c.test.cases.filter((k) => !k.pass).map((k) => k.id);
    this.stream(
      c.author,
      c.test.passed === c.test.total ? 'info' : 'result',
      `Tests for ${c.id}: ${c.test.passed}/${c.test.total} passed${failed.length ? `. Failing: ${failed.slice(0, 20).join(', ')}` : ''}`,
    );
    this.setAgent(c.author, 'idle', '');
    this.changed();
  }

  private async review(): Promise<void> {
    this.settledBeforeReview = this.state.clarifications.length;
    await this.phase('review', 0, async () => {
      const all = this.ready('proposal');
      await Promise.all(
        [...this.alive].map(async (id) => {
          const own = all.find((c) => c.author === id);
          const others = all.filter((c) => c.author !== id);
          const dir = this.sandboxes.get(id)!;
          const result = await this.turn(id, 'review', 'reviewing the others', reviewPrompt(this.ctx, id, own, others, all), dir, true);
          if (await this.putBack(dir)) this.stream(id, 'info', 'Files changed during the review were restored.');
          if (!result.ok) return;
          const j = extractJson(result.text);
          const best = j?.best;
          for (const question of asStringList(j?.ask_user).slice(0, 4)) this.raised.push({ agentId: id, question });
          this.state.reviews.push({
            agentId: id,
            text: result.text,
            best: typeof best === 'string' && all.some((c) => c.id === best) ? best : undefined,
            adopt: asStringList(j?.adopt),
          });
          this.changed();
        }),
      );
    });
  }

  /**
   * After the reviews the agents talk to each other, one at a time: each is handed what the others
   * wrote about its work and everything said so far, and answers. It goes on until nobody has more
   * to add or every agent has had as many turns as the run allows. Nobody changes files; the judge
   * and whoever writes the common solution read the whole discussion.
   */
  private async discuss(): Promise<void> {
    const each = this.config.discussion;
    const judged = this.judge !== null && this.sandboxes.has(this.judge.id);
    // In the order of the seats, so who opens does not depend on who finished a step first.
    const speakers = this.contestants.map((a) => a.id).filter((id) => this.alive.has(id) && this.sandboxes.has(id));
    if (each === 0 || speakers.length < 2 || !this.state.reviews.length) return;
    await this.phase('discuss', 1, async (p) => {
      // Without a number they talk for as long as they need, and the judge watches for a conversation going in circles.
      if (each === 'unlimited') await this.converse({ speakers, limit: this.openLimit(judged), onTopic: false, moderated: judged });
      else await this.converse({ speakers, limit: each * speakers.length, onTopic: false, moderated: false });
      p.note = this.talkNote();
    });
  }

  /**
   * A discussion the user asked for: the agents talk about the prompt, the judge keeps it moving
   * and sums it up at the end. No candidates, no verdict.
   */
  private async openTalk(): Promise<void> {
    const speakers = this.contestants.map((a) => a.id).filter((id) => this.sandboxes.has(id));
    if (speakers.length < 2) throw new Error('A discussion needs at least two agents, and fewer than two could be given a copy of the project.');
    const judge = this.judge && this.sandboxes.has(this.judge.id) ? this.judge : undefined;
    // Who opens: the agent the judge named, else one the user called on by name at the start of the message.
    const called = /^\s*@?([A-Za-z][\w.-]*)\s*[,:]/.exec(this.state.prompt)?.[1].toLowerCase();
    const byName = called ? speakers.filter((id) => id.toLowerCase() === called || this.ctx.labels[id].toLowerCase().split(/\s+/)[0] === called) : [];
    const first = this.state.route?.agent ?? (byName.length === 1 ? byName[0] : undefined);
    await this.phase('discuss', 1, async (p) => {
      await this.converse({ speakers, limit: this.openLimit(judge !== undefined), onTopic: true, moderated: judge !== undefined, first });
      p.note = this.talkNote();
    });
    if (!judge) return;
    const said = this.state.talk!;
    if (!said.some((m) => m.from !== 'user')) return;
    await this.phase('summary', 1, async (p) => {
      const dir = this.sandboxes.get(judge.id)!;
      const how = { settled: 'nobody had more to add', limit: 'it reached the number of messages allowed', user: 'the user closed it', judge: 'you closed it' }[this.state.talkEnd?.how ?? 'settled'];
      const clean = !this.borrowed.has(judge.id) || !(await hasChanges(dir));
      const result = await this.turn(judge.id, 'plan', 'summing up the discussion', outcomePrompt(this.ctx, { speakers, thread: said, how }), dir, true);
      if (clean) await this.putBack(dir);
      if (!result.ok) {
        p.note = `the judge could not sum it up: ${result.error ?? ''}`;
        this.log('warn', `The judge could not sum up the discussion (${result.error ?? 'no reply'}). The conversation itself is complete.`);
        this.setAgent(judge.id, 'idle', '');
        return;
      }
      const j = extractJson(result.text) ?? {};
      const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
      this.state.outcome = { by: judge.id, text: withoutJson(result.text).trim(), agreed: asStringList(j.agreed), open: asStringList(j.open), recommend: str(j.recommend), act: str(j.act) };
      this.changed();
    });
  }

  /** Where a conversation with no limit of its own stops: at the configured stop, or nowhere while a judge is watching it. */
  private openLimit(watched: boolean): number {
    return this.config.talkLimit > 0 ? this.config.talkLimit : watched ? Infinity : UNWATCHED_TALK_LIMIT;
  }

  private talkNote(): string {
    const n = this.state.talk!.filter((m) => m.from !== 'user').length;
    const end = this.state.talkEnd;
    const how = !end ? '' : { settled: 'nobody had more to add', limit: 'the limit was reached', user: 'you closed it', judge: 'the judge closed it' }[end.how];
    return n ? `${n} message${n === 1 ? '' : 's'}${how ? `, ${how}` : ''}` : 'nobody had anything to add';
  }

  /**
   * A conversation between `speakers`. One speaks at a time and is shown everything said so far. An
   * agent a message is put to speaks next; otherwise whoever has waited longest and still has
   * something to answer. It ends when nobody has anything to answer, after `limit` messages, when
   * the user closes it, or when the moderating judge does.
   */
  private async converse(o: { speakers: string[]; limit: number; onTopic: boolean; moderated: boolean; first?: string }): Promise<void> {
    const talk = this.state.talk!;
    const candidates = this.ready('proposal');
    /** Still taking part: an agent whose turn fails drops out. */
    const here = [...o.speakers];
    /** How much of the conversation each speaker had been shown when it last spoke. */
    const heard = new Map<string, number>();
    const said = (): number => talk.filter((m) => m.from !== 'user').length;
    // The judge looks in after every lap, and not more often than every fourth message.
    const lap = Math.max(o.speakers.length, 4);
    let checkAt = o.moderated ? lap : Infinity;
    let hint = o.first;
    let end: RunState['talkEnd'];
    this.speakers = here;
    this.wrap = false;
    try {
      while (!end) {
        this.check();
        if (this.wrap) end = { how: 'user' };
        else if (said() >= o.limit) end = { how: 'limit' };
        else if (here.length < 2) end = { how: 'settled', why: 'only one agent was left in the conversation' };
        if (end) break;
        let id = this.nextSpeaker(here, heard, hint);
        if (!id) {
          end = { how: 'settled' };
          break;
        }
        if (said() >= checkAt) {
          checkAt = said() + lap;
          const m = await this.moderate(here, o.limit - said(), o.onTopic);
          if (this.wrap) continue;
          if (m && !m.go) {
            end = { how: 'judge', why: m.why };
            break;
          }
          // The user may have spoken meanwhile, and the judge may have named someone.
          id = this.nextSpeaker(here, heard, m?.next ?? hint) ?? id;
        }
        hint = undefined;
        const shown = talk.length;
        const seen = heard.get(id) ?? 0;
        const reviews = !o.onTopic && !heard.has(id)
          ? this.state.reviews.filter((r) => r.agentId !== id).map((r) => ({ from: r.agentId, text: withoutJson(r.text) }))
          : undefined;
        const dir = this.sandboxes.get(id)!;
        // A copy left by an earlier run is put back only if this turn is what changed it.
        const clean = !this.borrowed.has(id) || !(await hasChanges(dir));
        const prompt = talkPrompt(this.ctx, id, { speakers: here, thread: talk.slice(0, shown), seen, left: o.limit - said() - 1, reviews, onTopic: o.onTopic });
        const result = await this.turn(id, 'review', 'talking with the others', prompt, dir, true);
        if (clean && (await this.putBack(dir))) this.stream(id, 'info', 'Files changed during the discussion were restored.');
        heard.set(id, shown);
        if (!result.ok) {
          here.splice(here.indexOf(id), 1);
          this.log('warn', `${this.ctx.labels[id]} dropped out of the discussion: ${result.error ?? 'no reply'}`);
          continue;
        }
        const j = extractJson(result.text);
        const text = withoutJson(result.text).trim();
        const to = typeof j?.to === 'string' && j.to !== id && here.includes(j.to) ? j.to : 'all';
        if (text) talk.push({ id: talk.length + 1, t: Date.now(), round: Math.floor(said() / o.speakers.length) + 1, from: id, to, text, done: asBool(j?.done) === true });
        // A change of mind about which candidate to build on counts from here on.
        const best = j?.best;
        const review = this.state.reviews.find((r) => r.agentId === id);
        if (review && typeof best === 'string' && candidates.some((c) => c.id === best)) review.best = best;
        this.changed();
      }
    } finally {
      this.speakers = undefined;
    }
    this.state.talkEnd = end;
    this.changed();
  }

  /**
   * Who speaks next, or undefined when nobody has anything to answer. In order: an agent the user
   * spoke to; the one the judge (or the user's opening words) named; an agent another agent put a
   * point to; then whoever has waited longest.
   */
  private nextSpeaker(here: string[], heard: Map<string, number>, hint: string | undefined): string | undefined {
    const talk = this.state.talk!;
    const unseen = (id: string): TalkMessage[] => talk.slice(heard.get(id) ?? 0).filter((m) => m.from !== id);
    /** Has something to answer: has not spoken yet, or something new came that is more than "nothing to add". */
    const open = (id: string): boolean => {
      if (!heard.has(id)) return true;
      const news = unseen(id);
      if (!news.length) return false;
      const mine = [...talk].reverse().find((m) => m.from === id);
      return mine?.done ? news.some((m) => m.from === 'user' || !m.done) : true;
    };
    const putTo = (byUser: boolean): string | undefined => {
      for (let i = talk.length - 1; i >= 0; i--) {
        const m = talk[i];
        if ((m.from === 'user') !== byUser || !m.to || m.to === 'all' || m.to === m.from || !here.includes(m.to)) continue;
        if (i < (heard.get(m.to) ?? 0)) continue;
        if (byUser || (!m.done && open(m.to))) return m.to;
      }
      return undefined;
    };
    const asked = putTo(true);
    if (asked) return asked;
    if (hint && here.includes(hint) && open(hint)) return hint;
    const answered = putTo(false);
    if (answered) return answered;
    const waiting = here.filter(open);
    // Those who have not spoken come first, in their order; then whoever spoke longest ago.
    waiting.sort((a, b) => (heard.get(a) ?? -1) - (heard.get(b) ?? -1));
    return waiting[0];
  }

  /** The judge between turns of a discussion: go on or stop, and who next. undefined when it could not be asked. */
  private async moderate(here: string[], left: number, onTopic: boolean): Promise<{ go: boolean; next?: string; why: string } | undefined> {
    const judge = this.judge;
    const dir = judge && this.sandboxes.get(judge.id);
    if (!judge || !dir) return undefined;
    const clean = !this.borrowed.has(judge.id) || !(await hasChanges(dir));
    const result = await this.turn(judge.id, 'ask', 'following the discussion', moderatePrompt(this.ctx, { speakers: here, thread: this.state.talk!, left, onTopic }), dir, true);
    if (clean) await this.putBack(dir);
    if (!result.ok) {
      // A judge that cannot be asked must not end the conversation: it goes on by the usual order.
      this.setAgent(judge.id, 'idle', '');
      return undefined;
    }
    const j = extractJson(result.text) ?? {};
    const go = asBool(j.continue) !== false;
    const next = typeof j.next === 'string' && here.includes(j.next) ? j.next : undefined;
    const why = typeof j.why === 'string' ? j.why.trim() : '';
    if (!go) this.stream(judge.id, 'info', `Closed the discussion${why ? `: ${why}` : '.'}`);
    return { go, next, why };
  }

  /** Who writes the common solution, and a sentence telling them why. */
  private pickLead(): { id: string; why: string } {
    const proposals = this.ready('proposal').filter((c) => this.alive.has(c.author));
    const configured = this.config.lead;
    if (configured !== 'best' && this.alive.has(configured)) {
      return { id: configured, why: 'The run is configured to have you write it.' };
    }
    if (proposals.some((c) => c.test)) {
      const top = [...proposals].sort(compareCandidates)[0];
      return { id: top.author, why: 'Your candidate leads the scoreboard, so it is the starting point.' };
    }
    // Nothing was scored: the candidate most reviewers would build on (their own does not count).
    const tally = new Map<string, number>();
    for (const r of this.state.reviews) {
      const c = proposals.find((p) => p.id === r.best);
      if (c && c.author !== r.agentId) tally.set(c.author, (tally.get(c.author) ?? 0) + 1);
    }
    const voted = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    if (voted) return { id: voted[0], why: 'Most reviewers chose your candidate as the one to build on.' };
    return { id: proposals[0].author, why: 'No candidate stood out, so the first agent writes it.' };
  }

  /**
   * The base every review chose, when the judge's plan would only say so again: every agent still
   * in the run reviewed and chose the same candidate, at least one of them named ideas from the
   * others to add to it, no candidate passes more tests, and the user said nothing since the work
   * began. In every run where that held, the judge decided to merge on that base.
   */
  private agreedBase(proposals: Candidate[]): Candidate | undefined {
    const reviews = this.state.reviews.filter((r) => this.alive.has(r.agentId));
    if (this.alive.size < 2 || reviews.length !== this.alive.size) return undefined;
    const pick = reviews[0].best;
    if (!pick || reviews.some((r) => r.best !== pick)) return undefined;
    const base = proposals.find((c) => c.id === pick && this.alive.has(c.author));
    if (!base) return undefined;
    if (!reviews.some((r) => (r.adopt ?? []).length > 0)) return undefined;
    if (proposals.some((c) => c.test && (!base.test || c.test.passed > base.test.passed))) return undefined;
    const userSpoke = this.state.notes.length > 0
      || (this.state.talk ?? []).some((m) => m.from === 'user')
      || this.state.clarifications.length > this.settledBeforeReview;
    return userSpoke ? undefined : base;
  }

  private async converge(): Promise<void> {
    if (this.config.maxRounds < 1) {
      this.skip('merge', 1, 'maxRounds is 0');
      return;
    }
    const proposals = this.ready('proposal');
    let lead = this.pickLead();
    const judge = this.judge;
    const judgeCanWrite = judge !== null && this.sandboxes.has(judge.id);
    if (this.config.lead === 'judge' && judge && judgeCanWrite) {
      lead = { id: judge.id, why: 'The run is configured to have the judge write it.' };
    } else if (this.config.lead === 'auto' && judge && judgeCanWrite && this.agreedBase(proposals)) {
      // Nothing for the judge to decide: it would merge on the base everyone chose.
      const base = this.agreedBase(proposals)!;
      const why = `Every review chose ${base.id} as the base and named ideas from the others to add to it.`;
      lead = { id: base.author, why: 'Every review chose your candidate as the base, and named ideas from the others to add to it.' };
      this.state.plan = { merge: true, lead: base.author, why };
      this.skip('plan', 0, `${this.ctx.labels[base.author] ?? base.author} writes it: every review chose ${base.id} and named ideas to add`);
      this.stream(judge.id, 'info', `Not asked to decide: ${why} ${this.ctx.labels[base.author] ?? base.author} writes the common ${this.solving ? 'solution' : 'answer'}.`);
    } else if (this.config.lead === 'auto' && judge && judgeCanWrite) {
      // The judge decides whether a common solution is worth writing at all, and who writes it.
      const decided = await this.phase('plan', 0, async (p) => {
        const dir = this.sandboxes.get(judge.id)!;
        const result = await this.turn(judge.id, 'plan', 'deciding whether to merge, and who does it', planPrompt(this.ctx, proposals, this.state.reviews, [...this.alive]), dir, true);
        await this.putBack(dir);
        const j = result.ok ? extractJson(result.text) : undefined;
        const merge = asBool(j?.merge);
        if (!j || merge === undefined) {
          p.note = result.ok ? 'no decision could be read; merging as usual' : `the judge could not be asked: ${result.error ?? ''}`;
          this.setAgent(judge.id, 'idle', '');
          return undefined;
        }
        const named = typeof j.lead === 'string' ? j.lead.trim() : '';
        const who = named === 'judge' || named === judge.id ? judge.id : this.alive.has(named) ? named : undefined;
        const why = typeof j.why === 'string' ? j.why.trim() : '';
        this.state.plan = { merge, lead: merge ? who ?? lead.id : undefined, why };
        p.note = merge ? `${this.ctx.labels[who ?? lead.id] ?? who ?? lead.id} writes it` : 'no common solution needed';
        this.stream(judge.id, 'info', merge ? `Decided: ${this.ctx.labels[who ?? lead.id]} writes the common ${this.solving ? 'solution' : 'answer'}. ${why}` : `Decided: no common ${this.solving ? 'solution' : 'answer'} is needed. ${why}`);
        this.changed();
        return { merge, who, why };
      });
      if (decided && !decided.merge) {
        this.skip('merge', 1, `the judge saw no need: ${decided.why}`);
        return;
      }
      if (decided?.who) {
        lead = {
          id: decided.who,
          why: decided.who === judge.id ? 'You decided to write it yourself.' : `The judge chose you to write it. ${decided.why}`,
        };
      }
    }
    const leadDir = this.sandboxes.get(lead.id)!;
    const leadIsJudge = judge !== null && lead.id === judge.id;
    let current = proposals.find((c) => c.author === lead.id);
    let lastVotes: Vote[] = [];
    let lost: string[] = [];

    for (let round = 1; round <= this.config.maxRounds; round++) {
      const merged: Candidate = {
        id: `merged-r${round}`, author: lead.id, kind: 'merged', round, status: 'building', sandbox: leadDir,
        summary: '', changedFiles: [], insertions: 0, deletions: 0,
      };
      const ok = await this.phase('merge', round, async (p) => {
        this.state.candidates.push(merged);
        this.changed();
        const prompt = mergePrompt(this.ctx, lead.id, {
          round,
          current,
          others: proposals.filter((c) => c.author !== lead.id),
          all: this.ready(),
          reviews: this.state.reviews,
          votes: lastVotes,
          lost,
          whyLead: lead.why,
          fromBase: leadIsJudge,
        });
        const result = await this.turn(lead.id, 'merge', `writing the common ${this.solving ? 'solution' : 'answer'} (round ${round})`, prompt, leadDir, !this.solving);
        try {
          await this.capture(merged, result, `merged round ${round}`);
        } catch (e) {
          merged.status = 'failed';
          merged.error = (e as Error).message;
        }
        if (merged.status !== 'ready') {
          p.status = 'failed';
          p.note = merged.error;
          if (this.solving) await this.putBack(leadDir);
        }
        this.changed();
        return merged.status === 'ready';
      });
      if (!ok) {
        this.log('warn', `The common ${this.solving ? 'solution' : 'answer'} could not be written in round ${round}: ${merged.error ?? ''}`);
        break;
      }
      await this.testAll([merged], round);
      lost = lostCases(merged, proposals);

      lastVotes = await this.phase('vote', round, async () => {
        const voters = [...this.alive].filter((id) => id !== lead.id);
        const votes: Vote[] = [];
        await Promise.all(
          voters.map(async (id) => {
            const dir = this.sandboxes.get(id)!;
            const result = await this.turn(id, 'vote', `voting on ${merged.id}`, votePrompt(this.ctx, id, merged, this.ready(), lost), dir, true);
            await this.putBack(dir);
            if (!result.ok) return;
            const j = extractJson(result.text) ?? {};
            const blocking = asStringList(j.blocking);
            // No readable verdict counts as "not approved": agreement must be explicit.
            const approve = asBool(j.approve) ?? false;
            const vote: Vote = {
              agentId: id, candidateId: merged.id, round, approve, blocking,
              comments: typeof j.comments === 'string' ? j.comments : approve ? '' : 'No verdict could be read from the reply.',
            };
            votes.push(vote);
            this.state.votes.push(vote);
            this.stream(id, 'info', `${approve ? 'Approved' : 'Did not approve'} ${merged.id}${blocking.length ? ': ' + blocking.join('; ') : ''}`);
            this.changed();
          }),
        );
        return votes;
      });

      const best = [...proposals].sort(compareCandidates)[0];
      const noWorse = !merged.test || !best.test || merged.test.passed >= best.test.passed;
      if (lastVotes.length > 0 && lastVotes.every((v) => v.approve) && noWorse) {
        this.consensus = merged.id;
        this.log('info', `All agents accept ${merged.id}.`);
        break;
      }
      if (!noWorse) this.log('warn', `${merged.id} passes fewer cases than ${best.id}; it cannot be the common solution as it stands.`);
      current = merged;
    }
  }

  /**
   * Clerical work at the end: a commit message and pull-request text for the winner. Done by the
   * judge's seat (else the winner's author) with its cheapest model. Nothing is committed or pushed.
   */
  private async writeup(): Promise<void> {
    const winner = this.state.candidates.find((c) => c.id === this.state.verdict?.winner);
    if (!this.solving || !this.config.writeup || !winner?.patchFile || !winner.changedFiles.length) return;
    const judgeDir = this.judge ? this.sandboxes.get(this.judge.id) : undefined;
    const writer = this.judge && judgeDir ? this.judge.id : winner.author;
    const dir = judgeDir && this.judge ? judgeDir : this.sandboxes.get(winner.author);
    if (!dir) return;
    await this.phase('writeup', 0, async (p) => {
      const result = await this.turn(writer, 'writeup', 'writing the commit message and PR text', writeupPrompt(this.ctx, winner, this.state.verdict!), dir, true);
      await this.putBack(dir);
      const j = result.ok ? extractJson(result.text) : undefined;
      const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
      if (!j || !text(j.commit_message) || !text(j.pr_title)) {
        p.status = 'failed';
        p.note = result.ok ? 'the reply held no commit message and title' : result.error;
        this.log('warn', `No commit message or PR text was written (${p.note ?? ''}). The result itself is not affected.`);
        // A failed errand must not mark the seat, or the run, as failed.
        this.setAgent(writer, 'idle', '');
        return;
      }
      this.state.writeup = {
        by: writer, model: this.agentState(writer).using ?? this.agentState(writer).model, candidateId: winner.id,
        commit: withoutCredit(text(j.commit_message)), title: text(j.pr_title), body: withoutCredit(text(j.pr_body)),
      };
      fs.writeFileSync(path.join(this.state.runDir, 'writeup.md'), `# Commit message\n\n${this.state.writeup.commit}\n\n# Pull request title\n\n${this.state.writeup.title}\n\n# Pull request text\n\n${this.state.writeup.body}\n`);
    });
  }

  /**
   * The winner goes on a new branch of the project, by itself: one commit, by the user, on the
   * commit the project was on. No file of the project changes and nothing is checked out or pushed.
   */
  private async branch(): Promise<void> {
    const winner = this.state.candidates.find((c) => c.id === this.state.verdict?.winner);
    if (!this.solving || !this.config.branch || !winner?.patchFile || !winner.changedFiles.length) return;
    const asked = this.state.prompt.trim().split('\n')[0].trim();
    const message = this.state.writeup?.commit || (asked.length > 72 ? asked.slice(0, 69).trimEnd() + '...' : asked) || 'Agent Arena result';
    try {
      const made = await resultBranch({
        workspace: this.state.workspace, sandbox: winner.sandbox, patchFile: winner.patchFile, message,
        name: this.state.start?.name ?? 'arena/' + branchSlug(message.split('\n')[0], this.state.id), start: this.state.start,
      });
      if ('skipped' in made) {
        this.log('info', `The result was not put on a branch: ${made.skipped}.`);
        return;
      }
      this.state.branch = made;
      this.log('info', `The result is on the new branch ${made.name}${made.withUncommitted ? ', after a commit that holds what was uncommitted when the run began' : ''}. The project's files and its current branch are unchanged.`);
    } catch (e) {
      this.log('warn', `The result could not be put on a branch (${(e as Error).message}). It can still be applied from here.`);
    }
    this.changed();
  }

  /**
   * The agents judge each other: each ranks every finished result, its own included. Without a
   * judge their ranking picks the winner; with one, the judge sees it and must say why if it picks
   * another. Every agent having approved the common result already is their vote: nobody is asked.
   */
  private async peerRank(): Promise<void> {
    const candidates = this.ready();
    const voters = this.contestants
      .map((a) => a.id)
      .filter((id) => this.alive.has(id) && this.sandboxes.has(id) && !this.spent.has(accountOf(this.agents.get(id)!.config)));
    if (!this.config.peerVote || candidates.length < 2 || voters.length < 2) return;
    if (this.consensus) {
      this.state.peerPick = { winner: this.consensus, points: {}, firsts: voters.length, voters: voters.length };
      this.skip('rank', 0, `every agent already approved ${this.consensus}`);
      return;
    }
    await this.phase('rank', 0, async (p) => {
      const ids = new Set(candidates.map((c) => c.id));
      const got = new Map<string, Ranking>();
      await Promise.all(voters.map(async (id) => {
        const dir = this.sandboxes.get(id)!;
        const result = await this.turn(id, 'vote', 'ranking every result', rankPrompt(this.ctx, id, candidates), dir, true);
        if (await this.putBack(dir)) this.stream(id, 'info', 'Files changed while ranking were restored.');
        if (!result.ok) return;
        const j = extractJson(result.text);
        const order = [...new Set(asStringList(j?.ranking).filter((x) => ids.has(x)))];
        if (!order.length) {
          this.stream(id, 'error', 'Its ranking named none of the candidates, so it does not count.');
          return;
        }
        got.set(id, { agentId: id, order, why: typeof j?.why === 'string' ? j.why.trim() : '' });
        this.changed();
      }));
      // In the order of the seats, whoever finished first.
      this.state.rankings = voters.filter((id) => got.has(id)).map((id) => got.get(id)!);
      const pick = peerPick(this.state.rankings, candidates);
      if (!pick) {
        p.note = 'no agent gave a usable ranking';
        return;
      }
      this.state.peerPick = pick;
      p.note = `the agents chose ${pick.winner}: ${pick.firsts} of ${pick.voters} ranked it first`;
      this.changed();
    });
  }

  private async decide(): Promise<void> {
    const candidates = this.ready();
    const ranked = rank(candidates);
    const fallback = (): Verdict => {
      if (candidates.length === 1) {
        return { winner: candidates[0].id, decidedBy: 'only-candidate', consensus: false, reasons: 'It is the only candidate that finished.', risks: [], followups: [] };
      }
      const consensus = candidates.find((c) => c.id === this.consensus);
      if (consensus) {
        return { winner: consensus.id, decidedBy: 'consensus', consensus: true, peerPick: consensus.id, reasons: 'Every agent approved it and it passes at least as many cases as any single proposal.', risks: [], followups: [] };
      }
      const peers = this.state.peerPick;
      if (peers && candidates.some((c) => c.id === peers.winner)) {
        return { winner: peers.winner, decidedBy: 'agents', consensus: false, peerPick: peers.winner, reasons: `The agents judged each other's results and ranked it best: ${peers.firsts} of ${peers.voters} put it first.`, risks: [], followups: [] };
      }
      if (candidates.some((c) => c.test)) {
        const top = ranked[0];
        return { winner: top.id, decidedBy: 'scoreboard', consensus: false, reasons: `It leads the scoreboard (${top.test?.passed}/${top.test?.total}). The agents did not agree on a common solution.`, risks: [], followups: [] };
      }
      const tally = new Map<string, number>();
      for (const r of this.state.reviews) if (r.best) tally.set(r.best, (tally.get(r.best) ?? 0) + 1);
      const voted = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
      const winner = voted && candidates.some((c) => c.id === voted[0]) ? voted[0] : ranked[0].id;
      return { winner, decidedBy: 'peer-review', consensus: false, reasons: 'Nothing was scored and the agents did not agree; this is the candidate most reviewers would build on.', risks: [], followups: [] };
    };

    const judge = this.judge;
    const judgeDir = judge ? this.sandboxes.get(judge.id) : undefined;
    if (!judge || !judgeDir) {
      this.skip('judge', 0, judge ? 'the judge has no copy of the project' : 'no judge configured');
      this.state.verdict = fallback();
      this.changed();
      return;
    }
    await this.phase('judge', 0, async (p) => {
      const own = [...candidates].reverse().find((c) => c.kind === 'merged' && c.author === judge.id)?.id;
      const prompt = judgePrompt(this.ctx, { candidates, reviews: this.state.reviews, votes: this.state.votes, consensus: this.consensus, own, rankings: this.state.rankings, peerPick: this.state.peerPick });
      const result = await this.turn(judge.id, 'judge', 'judging', prompt, judgeDir, true);
      await this.putBack(judgeDir);
      const j = result.ok ? extractJson(result.text) : undefined;
      const winner = typeof j?.winner === 'string' ? candidates.find((c) => c.id === j.winner) : undefined;
      if (!j || !winner) {
        p.status = 'failed';
        p.note = result.ok ? 'the judge did not name one of the candidates' : result.error;
        this.log('warn', `The judge gave no usable verdict (${p.note}); falling back to the scoreboard and votes.`);
        this.state.verdict = fallback();
        return;
      }
      const confidence = typeof j.confidence === 'number' && j.confidence >= 0 && j.confidence <= 1 ? j.confidence : undefined;
      const peers = this.state.peerPick?.winner;
      const overrides = peers && peers !== winner.id && typeof j.overrides === 'string' && j.overrides.trim() ? j.overrides.trim() : undefined;
      if (peers && peers !== winner.id) this.log('info', `The judge picked ${winner.id} over the agents' choice, ${peers}${overrides ? `: ${overrides}` : '.'}`);
      this.state.verdict = {
        winner: winner.id,
        decidedBy: 'judge',
        consensus: this.consensus !== undefined,
        peerPick: peers,
        overrides,
        confidence,
        reasons: typeof j.reasons === 'string' ? j.reasons : result.text,
        risks: asStringList(j.risks),
        followups: asStringList(j.followups),
      };
      this.state.after = typeof j.after === 'string' && j.after.trim() ? j.after.trim() : undefined;
    });
  }
}

/** Read a stored transcript (for a view opened after the fact). */
export function readTranscript(runDir: string, agentId: string, last = 600): StreamItem[] {
  try {
    const lines = fs.readFileSync(path.join(runDir, 'transcripts', `${agentId}.jsonl`), 'utf8').split('\n').filter(Boolean);
    return lines.slice(-last).map((l) => JSON.parse(l) as StreamItem);
  } catch {
    return [];
  }
}

export function readState(runDir: string): RunState | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8')) as RunState;
  } catch {
    return undefined;
  }
}
