import type { Card, ChatMessage } from './talkserver';
/** Shared types of the arena engine. Nothing in src/engine imports `vscode`. */

export type Mode = 'solve' | 'discuss';
export type PhaseName = 'setup' | 'ask' | 'propose' | 'test' | 'review' | 'discuss' | 'summary' | 'plan' | 'merge' | 'vote' | 'rank' | 'judge' | 'writeup' | 'act';
/** How strong a model a step needs. */
export type Tier = 'strong' | 'balanced' | 'cheap';
/** The kinds of work an agent turn can be. */
export type Job = 'ask' | 'propose' | 'watch' | 'review' | 'plan' | 'merge' | 'vote' | 'judge' | 'writeup';

export interface ModelChoice {
  /** Empty: the CLI's default model. */
  model: string;
  effort?: string;
  /** The model's name for people: `Fable 5.2`. */
  label?: string;
}
export type AgentType = 'claude' | 'codex' | 'custom';

export interface AgentConfig {
  /** Unique, short, used in file names and candidate ids. */
  id: string;
  type: AgentType;
  label?: string;
  /** Which tool this is, for display: `claude`, `codex`, `gemini`, ... */
  provider?: string;
  /** A model id, or `auto`: the model changes with the step, taken from `tiers`. */
  model?: string;
  /** Reasoning effort, where the CLI has one (claude: --effort, codex: model_reasoning_effort). */
  effort?: string;
  /**
   * With `model: "auto"`: this seat's model for each strength. claude and codex have built-in ones;
   * a custom agent must list its own and take `{model}` / `{effort}` in its args.
   * On a seat with a fixed model: what it falls back to when the account refuses that model.
   */
  tiers?: Partial<Record<Tier, ModelChoice>>;
  /**
   * `full` (default): everything the CLI normally has (all tools, MCP servers, skills, web), approved
   * automatically (Claude Code: by its safety check, in auto mode). `unchecked`: the same, with no
   * check at all, so commands outside the project (restarting a service, say) run too; Codex already
   * runs that way on `full`. `restricted`: files and shell in its copy only.
   */
  access?: 'full' | 'unchecked' | 'restricted';
  /**
   * May start subagents of its own (Claude Code's Agent and Workflow tools, Codex's multi-agent
   * mode). Default: the run's `subagents`, which is off: every helper runs on the seat's own model
   * beside it, and a handful of them can use up a plan's limit in minutes.
   */
  subagents?: boolean;
  /** Executable. Defaults: `claude`, `codex`. Required for `custom`. */
  command?: string;
  /**
   * claude / codex: extra arguments, appended to the built-in ones.
   * custom: the full argument list; `{prompt}`, `{promptFile}`, `{cwd}`, `{workspace}`, `{model}`,
   * `{effort}` are replaced.
   */
  args?: string[];
  /** Extra environment. A null value removes the variable. */
  env?: Record<string, string | null>;
  /** custom only: how the prompt reaches the command. Default `stdin`. */
  promptVia?: 'stdin' | 'arg' | 'file';
  /** false: listed in the config but not part of a run unless picked. */
  enabled?: boolean;
}

export interface TestConfig {
  /** Shell command, run inside each candidate's copy. Empty: no tests. */
  command: string;
  timeoutSec: number;
  /** JSON report the command writes (path relative to the copy). */
  report?: string;
  /** JUnit XML file or directory the command writes (relative to the copy). */
  junit?: string;
  /** A case that only reports a number passes at or above this. */
  passScore: number;
  /** Test all candidates at once. Off by default: tests often share ports, GPUs, caches. */
  parallel: boolean;
}

export interface SandboxConfig {
  /**
   * How every agent gets the project. `shared`: all work in the project folder itself, each
   * through a view that keeps its changes apart, and nothing is copied. `copy`: each gets a copy.
   * `auto` (default): shared where the system can do it, else a copy.
   */
  mode: 'auto' | 'shared' | 'copy';
  /** `working` (tracked + untracked files as they are now), `head`, or any git ref. */
  base: string;
  /** Where the copies go. Default: a folder under the system temp dir. Must be outside the workspace. */
  root?: string;
  /** Paths (relative to the workspace) to symlink into each copy instead of copying: dependencies, caches. */
  link: string[];
  /** Shell command run once in every new copy (install, build). */
  setup?: string;
  setupTimeoutSec: number;
}

export interface LimitsConfig {
  agentTimeoutSec: number;
  /** Extra attempts after a failed agent turn. */
  retries: number;
  /** Most characters of one diff pasted into a prompt. The full patch file is always given by path. */
  diffChars: number;
}

/** With no judge to notice agents going in circles, a conversation without a limit stops here. */
export const UNWATCHED_TALK_LIMIT = 40;

export interface ArenaConfig {
  /** Empty: every agent tool found on this machine takes part. */
  agents: AgentConfig[];
  /**
   * An agent that takes no part in the work: it puts questions to the user and names the winner.
   * null: nobody asks, and the scoreboard and votes decide. undefined: pick one automatically.
   */
  judge: AgentConfig | null | undefined;
  /**
   * When the judge may put questions to the user: `never`, `start` (before the agents begin), or
   * `always` (also before the common solution is written, for what the agents could not settle).
   */
  ask: 'never' | 'start' | 'always';
  mode: Mode;
  /**
   * How several agents share a task. `together` (default): they work on one result at the same time,
   * in one folder, sharing the work out between them and talking as they go; the judge checks it and
   * sends it back when something is missing. `compete`: each builds a result of its own, they review
   * each other, and the judge picks or has the best parts combined.
   */
  style: 'together' | 'compete';
  /** Merge/vote rounds before the run stops trying to reach agreement; together, how often a result may be sent back. */
  maxRounds: number;
  /**
   * Who writes the common solution. `auto` (default): the judge decides whether one is needed and who
   * writes it, itself included; without a judge, as `best`. `best`: the author of the leading
   * candidate. `judge`: always the judge. Or an agent id.
   */
  lead: string;
  /** For seats on `auto`: the strength of model each kind of step gets. */
  routing: Record<Job, Tier>;
  /** After the verdict, have the cheapest model write a commit message and PR text for the winner (solve mode). */
  writeup: boolean;
  /**
   * After the reviews the agents talk to each other, one at a time: each answers what the others
   * said about its work and puts its own doubts to them. `unlimited` (default): for as long as they
   * have something to settle. A number: at most that many messages per agent. 0 turns it off.
   */
  discussion: number | 'unlimited';
  /**
   * A stop for conversations that have no limit of their own (after the reviews on `unlimited`, and
   * every discussion the user starts): they end after this many messages. 0 (default): no stop;
   * the agents, the judge or the user end it. Without a judge nobody watches for a conversation
   * that goes in circles, so there it still stops after `UNWATCHED_TALK_LIMIT` messages.
   */
  talkLimit: number;
  /**
   * While each agent works on its own result, the others look at what it is doing. `peers`: every
   * `watchEverySec` one of the other agents is shown its latest thinking, commands and changed
   * files, and tells it when it is going off course. The agent answers and goes on (default).
   * `off`: nobody sees another's work before the reviews.
   */
  watch: 'off' | 'peers';
  /** With `watch`: how long after one round of looks the next one starts, in seconds. */
  watchEverySec: number;
  /**
   * At the end, each agent ranks every finished result, its own included. Without a judge their
   * ranking picks the winner; with one, the judge sees it and must say why if it picks another.
   * true (default).
   */
  peerVote: boolean;
  /**
   * While they work at the same time, the agents can talk to each other directly, as colleagues
   * in one room would: each has `say` and `listen` tools, and a message reaches an agent whose turn
   * can take one at once. true (default).
   */
  liveTalk: boolean;
  /**
   * With `together`: while they work, each agent hears what goes through its teammates' minds, as it
   * happens, and can step in and guide them. A few lines about once a minute. true (default).
   */
  minds: boolean;
  /**
   * How long the arena waits for a slow agent once another's result passes every test, as a
   * multiple of the time that result took (at least a minute). An agent still on its first result
   * when that time is up is stopped, and the run goes on without it. 0 (default): wait for every
   * agent. Needs a test command; without one nothing is known to pass and every agent is waited for.
   */
  grace: number;
  /**
   * Whether an agent may start subagents of its own. false (default): each seat is one agent. A
   * seat's own `subagents` wins over this.
   */
  subagents: boolean;
  /** Put the winning result on a new branch of the project when the run ends (git projects only). */
  branch: boolean;
  /**
   * What happens once a result is picked. `approve`: the user is asked before it goes into the
   * project. `auto`: it is applied by itself. `manual`: nobody picks for the user; they choose
   * among the results.
   */
  apply: 'auto' | 'approve' | 'manual';
  test: TestConfig;
  sandbox: SandboxConfig;
  limits: LimitsConfig;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /**
   * The part of `costUsd` that ran on a subscription login. It is the agent's own estimate at API
   * prices: it counts against the plan's limits and nobody is charged that amount.
   */
  planUsd?: number;
  turns: number;
}

export interface StreamItem {
  t: number;
  /**
   * `thinking`: the model's reasoning, as far as its CLI gives it out. `user`: a message the user
   * sent during the run. `judge`: what the judge put to this agent on the user's behalf. `phase`: the start of a turn.
   * `peer`: what another agent said to this one after looking at its work. `mind`: what a teammate
   * was thinking, passed on to this one while both work.
   */
  kind: 'text' | 'thinking' | 'tool' | 'result' | 'info' | 'error' | 'phase' | 'user' | 'judge' | 'peer' | 'mind';
  text: string;
  /** For `peer` and `mind`: the id of the agent that said or thought it. */
  from?: string;
}

/** What one agent said to another after looking at its work, while both were still on their own result. */
export interface PeerRemark {
  id: number;
  t: number;
  /** Agent id of the one who looked. */
  from: string;
  /** Agent id of the one whose work it is about. */
  to: string;
  text: string;
  /**
   * `waiting`: the agent reads it when the step it is on ends. `handed`: it is in front of the agent
   * now. `answered`: the agent dealt with it. `missed`: its step ended without it.
   */
  status: 'waiting' | 'handed' | 'answered' | 'missed';
  /** What the agent said back, in its own words. */
  reply?: string;
  repliedAt?: number;
  /** It read the remark when its step ended, and changed its result for it. */
  changed?: boolean;
}

/** Something the user said while the run was going. */
export interface UserNote {
  id: number;
  t: number;
  text: string;
  /** `all`, or the id of the one agent it is for. */
  to: string;
  /** Agents that have been given it. */
  seenBy: string[];
  /** What the user attached to this message. */
  attached?: Attached[];
  /** How the agents are told about those attachments. */
  attachedText?: string;
  /** Said while the agents were talking to each other: it is a turn of that conversation. */
  inTalk?: boolean;
  /** Written by the judge for the user, after the user wrote to the judge: the judge's id. */
  via?: string;
  /** For a message the judge wrote: the id of the user's message it came from. */
  about?: number;
  /** A question only: the agent answers it, and its work goes on as it was. */
  ask?: boolean;
  /** Sent while the run waited on the judge's questions: it was taken as the answer to them. */
  answered?: boolean;
  /** Agents that still owe the user an answer to this message. */
  waiting?: string[];
  /** Agents that were handed it inside the step they are on, and have not answered yet. */
  handed?: string[];
  /** The answers, in the order they came. */
  replies?: NoteReply[];
  /** What the judge did about it besides answering. */
  did?: { wrapped?: boolean; stopped?: boolean };
}

/** An agent's answer to something said during the run. */
export interface NoteReply {
  t: number;
  /** Agent id. */
  by: string;
  text: string;
  /** It could not answer; `text` says why. */
  failed?: boolean;
  /** Not the agent's words: a line from the run about what the agent did for this message, to be read after its name. */
  auto?: boolean;
}

/** A command that an agent's tool would not run. */
export interface Refusal {
  id: number;
  t: number;
  agentId: string;
  /** The command, or the tool and what it was to act on. */
  what: string;
  /** Why the tool refused, in its own words. */
  why: string;
  /** `blocked`: the user allowed it and the tool refuses it all the same, so nobody is asked again. */
  status: 'open' | 'allowed' | 'left' | 'blocked';
}

/** What an adapter can do with a turn while it runs, beside handing it a message. */
export interface TurnControl {
  /** Change what the agent may use from here on, in this turn. false: only its next step can. */
  access: (a: NonNullable<AgentConfig['access']>) => boolean;
}

export interface TurnRequest {
  prompt: string;
  cwd: string;
  /** The turn must not change files. Adapters enforce it where the CLI can; the engine resets the copy afterwards anyway. */
  readOnly: boolean;
  /**
   * The turn is in the user's real project, to read it and nothing else: no commands, no writing.
   * Unlike `readOnly`, nothing puts a change back afterwards, so the adapter must make sure of it.
   */
  eyesOnly?: boolean;
  /** Session id from an earlier turn in the same cwd. */
  resume?: string;
  /**
   * What the resumed session had reported in all by the end of its last turn (that turn's `totals`).
   * A tool that reports figures for the whole session, not for the turn, has this subtracted, so
   * a turn counts only what it used itself.
   */
  before?: SessionTotals;
  /** For this turn only, in place of the agent's own model and effort. */
  model?: string;
  effort?: string;
  timeoutMs: number;
  signal: AbortSignal;
  workspace: string;
  /** A folder the adapter may use for its own files (prompt file, last-message file). */
  scratchDir: string;
  onEvent: (item: StreamItem) => void;
  /**
   * Something about the machine or the account, not about this agent's work (which login is used,
   * a mode that is not available). It goes to the run's notes, once, and not into the agent's lane.
   */
  onNotice?: (text: string) => void;
  /**
   * Called by an adapter whose tool can take a message while a turn is running, as soon as the
   * turn can take one. `put` hands the text to the running turn and says whether it was taken;
   * once the turn's reply is in, it is not. An adapter that cannot do this never calls it.
   */
  live?: (put: (text: string) => boolean, control?: TurnControl) => void;
  /** The tool refused to run something. */
  onRefused?: (what: string, why: string) => void;
  /**
   * The agents' line to each other (`talkserver`): an MCP server the adapter adds to the session,
   * started as `command args`, with `env` added. Left out: the agent has no one to talk to.
   */
  talk?: { command: string; args: string[]; env: Record<string, string> };
}

export interface TurnResult {
  ok: boolean;
  text: string;
  sessionId?: string;
  error?: string;
  /** What this turn used. */
  usage?: Partial<Usage>;
  /** The figures the tool reported for the whole session so far: the next turn's `before`. */
  totals?: SessionTotals;
}

/**
 * Figures a tool reports for a whole session rather than for one turn: Claude Code's cost and
 * Codex's token counts grow with every turn of a resumed session.
 */
export interface SessionTotals {
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** What one step of the run used, for seeing where a run's cost goes. */
export interface StepUsage {
  agent: string;
  job: string;
  what: string;
  model?: string;
  /** It carried on an earlier session of the agent's, rather than starting one. */
  resumed: boolean;
  usage: Usage;
  seconds: number;
}

export interface Agent {
  readonly config: AgentConfig;
  run(req: TurnRequest): Promise<TurnResult>;
}

export type AgentFactory = (config: AgentConfig) => Agent;

export interface TestCase {
  id: string;
  pass: boolean;
  score?: number;
  detail?: string;
}

export interface TestResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  cases: TestCase[];
  passed: number;
  total: number;
  /** Where the cases came from: `report`, `junit`, `stdout`, `exit-code`. */
  source: string;
  logFile: string;
}

export interface Candidate {
  id: string;
  /** Agent id of the author. For a joint result: whoever writes the report on it. */
  author: string;
  /** A joint result: everyone who worked on it. */
  by?: string[];
  kind: 'proposal' | 'merged';
  round: number;
  status: 'building' | 'ready' | 'failed';
  sandbox: string;
  /** The author's closing report (solve) or answer (discuss). */
  summary: string;
  patchFile?: string;
  /** Commit in the sandbox's own repository holding this candidate (the sandbox itself may have moved on). */
  commit?: string;
  changedFiles: string[];
  insertions: number;
  deletions: number;
  test?: TestResult;
  error?: string;
}

/** The settings that can be changed while a run goes on: each counts from the next point the run reads it. */
export type LiveOptions = Partial<Pick<ArenaConfig, 'ask' | 'discussion' | 'watch' | 'grace' | 'peerVote' | 'liveTalk' | 'minds' | 'subagents' | 'apply' | 'writeup' | 'branch'>> & {
  /** What every seat of the run may use, from its next step. */
  access?: NonNullable<AgentConfig['access']>;
};

export interface Review {
  agentId: string;
  text: string;
  /** Candidate the reviewer would build on. */
  best?: string;
  /** Ideas from the other candidates the reviewer would add to that base. */
  adopt?: string[];
}

/** Something said in a conversation between the agents: by one of them, or by the user. */
export interface TalkMessage {
  id: number;
  t: number;
  /** 1 until every agent has had a turn, 2 until every agent has had a second one, and so on. */
  round: number;
  /** Agent id of the speaker, or `user`. */
  from: string;
  /** Who it is put to: an agent id, or `all`. */
  to?: string;
  text: string;
  /** For the agents only: how a user's message names what was attached to it. */
  extra?: string;
  /** The speaker has nothing more to add unless someone raises something new. */
  done: boolean;
}

export interface Vote {
  agentId: string;
  candidateId: string;
  round: number;
  approve: boolean;
  blocking: string[];
  comments: string;
}

export interface Verdict {
  winner: string;
  /** `judge`, `consensus`, `agents` (their ranking), `scoreboard`, `peer-review`, `only-candidate`, or `user` (picked by hand). */
  decidedBy: string;
  /** The agents' own choice, when they ranked the results. */
  peerPick?: string;
  /** The judge picked another than the agents did: what it says they got wrong. */
  overrides?: string;
  consensus: boolean;
  confidence?: number;
  reasons: string;
  risks: string[];
  followups: string[];
}

/** One agent's ranking of every finished result, best first: it judges the others' work and its own. */
export interface Ranking {
  agentId: string;
  order: string[];
  why: string;
}

/** Whom the agents' rankings pick: points by rank (last place 0, each place up one more), ties to the scoreboard. */
export interface PeerPick {
  winner: string;
  points: Record<string, number>;
  /** How many ranked it first, of how many voters. */
  firsts: number;
  voters: number;
}

export interface UserQuestion {
  id: string;
  question: string;
  /** Why the answer changes the work. */
  why?: string;
  /** Choices the judge offers. The user may always answer in their own words instead. */
  options: string[];
  recommended?: string;
}

export interface PendingQuestions {
  stage: 'start' | 'merge';
  questions: UserQuestion[];
  askedAt: number;
}

export interface Clarification {
  question: string;
  answer: string;
  /** `user`, or `judge` when the judge settled an agent's question itself. */
  by: 'user' | 'judge';
}

export interface PhaseState {
  name: PhaseName;
  round: number;
  status: 'running' | 'done' | 'failed' | 'skipped';
  startedAt: number;
  endedAt?: number;
  note?: string;
}

export interface AgentState {
  id: string;
  label: string;
  type: string;
  role: 'contestant' | 'judge';
  provider: string;
  model: string;
  effort: string;
  status: 'idle' | 'working' | 'done' | 'failed';
  activity: string;
  usage: Usage;
  /** The model changes with the step. */
  auto?: boolean;
  /** On auto: the model of the current or last step, e.g. `sonnet · medium`. */
  using?: string;
  /** Usage split by model, in the order the models were first used. */
  models?: { model: string; jobs: Job[]; usage: Usage }[];
  /** Not called on in this run: the judge answered a follow-up itself, or gave it to one agent. */
  skipped?: boolean;
  /** Why it stopped in the middle of its work, in its tool's words, while it can still be brought back. */
  stopped?: string;
}

/** Text for the user to commit and open a pull request with. Nothing is committed or pushed by the run. */
export interface Writeup {
  by: string;
  model: string;
  candidateId: string;
  commit: string;
  title: string;
  body: string;
}

/** Something the user attached to the task. */
export interface Attachment {
  /** Shown to the user. */
  name: string;
  /** A file or a folder on this machine. */
  path?: string;
  /** Text given directly, such as a selection in the editor. */
  text?: string;
  /** Where that text came from, in words: "src/a.ts, lines 10 to 24". */
  from?: string;
}

/** Where an attachment was put for the agents. */
export interface Attached {
  name: string;
  kind: 'file' | 'folder' | 'image' | 'text';
  /** Its path inside every agent's copy; empty for text, which is in the task itself. */
  where: string;
  /** As the user gave it, so a follow-up run can attach it again. */
  path?: string;
  text?: string;
  from?: string;
}

export interface RunState {
  id: string;
  /** The run this one follows up on, if any. */
  parent?: string;
  /** What the user attached to the task. */
  attachments?: Attached[];
  prompt: string;
  mode: Mode;
  workspace: string;
  runDir: string;
  sandboxRoot: string;
  /** The agents share the project folder (each with its own layer of changes) instead of having a copy each. */
  shared?: boolean;
  testCommand: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'done' | 'failed' | 'stopped';
  phases: PhaseState[];
  agents: AgentState[];
  candidates: Candidate[];
  reviews: Review[];
  votes: Vote[];
  /** At the end, each agent's ranking of every finished result. */
  rankings?: Ranking[];
  /** What the agents said to each other directly while they worked (`liveTalk`), and what happened to the cards. */
  chat?: ChatMessage[];
  /** With `together`: the team's board, as it stands: ideas and pieces of work, who is on them, what came of them. */
  cards?: Card[];
  /** What this work is called, in a few words, as the judge read it. */
  title?: string;
  /** How the judge understood the request, before anything was set up. */
  brief?: string;
  /** What was asked has nothing to do with the open project: it was not brought in, and nothing was made of it. */
  away?: boolean;
  /** The branch that holds the project as it was when the work began, made before anyone started; the result goes on it. Gone again when nothing came of the run. */
  start?: { name: string; commit: string; withUncommitted: boolean; gone?: boolean };
  /** The user had what was left for the real project (`after`) done. */
  afterStarted?: boolean;
  peerPick?: PeerPick;
  /** `talk`: the user asked the agents to discuss something. No results, no verdict: a conversation and what came of it. */
  kind?: 'talk';
  /** `together`: the agents work on one result in one folder. Absent in runs from before there was a choice, where each built its own. */
  style?: 'together' | 'compete';
  /** With `together`: each time the result was looked at, by the tests or by the judge, and what was sent back. */
  checks?: { t: number; round: number; by: string; accept: boolean; points: string[]; reasons?: string }[];
  /** What the user asked for that can happen only once the result is in the real project (a commit, a push): an instruction for an agent. */
  after?: string;
  /** Commands an agent's own tool refused to run, for the user to allow. */
  refusals?: Refusal[];
  /** What the agents said to each other, and what the user said to them meanwhile, in order. */
  talk?: TalkMessage[];
  /** With `watch`: what the agents said to each other about work in progress, in order. */
  watch?: PeerRemark[];
  /** With `watch`: how many times one agent has looked at another's work so far. */
  looks?: number;
  /** How that conversation ended: nobody had more to add, the limit was reached, the user or the judge closed it. */
  talkEnd?: { how: 'settled' | 'limit' | 'user' | 'judge'; why?: string };
  /** What came of a discussion the user started, as the judge summed it up. `act`: the instruction that would carry it out. */
  outcome?: { by: string; text: string; agreed: string[]; open: string[]; recommend: string; act: string };
  /** Each agent's copy of the project, by agent id. A later discussion carries on in them. */
  copies?: Record<string, string>;
  /** Each agent's sessions with its tool, so a later discussion carries on where the agent left off. */
  sessions?: Record<string, string>;
  /** By session id: what each session's tool had reported in all, so a later turn in it counts only its own use. */
  sessionTotals?: Record<string, SessionTotals>;
  /** What each step used, in the order the steps ended. */
  steps?: StepUsage[];
  verdict?: Verdict;
  writeup?: Writeup;
  /** A follow-up: how the judge decided to handle it. */
  route?: { handle: 'answer' | 'do' | 'one' | 'all' | 'talk'; agent?: string; why: string; by?: 'user' };
  /** A follow-up the judge answered itself, or something an agent did in the real project (`route.handle` is `do`). The run ends with it: no candidates, no verdict. */
  reply?: { by: string; text: string };
  /** With `do`: the agent put the result of the run before this one into the project, because what was asked needed it. */
  broughtIn?: boolean;
  /** The branch of the project the winning result was put on, by itself, when the run ended. */
  branch?: { name: string; commit: string; from: string; withUncommitted: boolean };
  /** What the judge decided about a common solution: whether to write one, and who. */
  plan?: { merge: boolean; lead?: string; why: string };
  /** The strength of model each kind of step was given, for seats on auto. */
  routing?: Record<Job, Tier>;
  /** Set while the run waits for the user. */
  pending?: PendingQuestions;
  /** Everything the user (or the judge, on the user's behalf) settled during the run. */
  clarifications: Clarification[];
  /** What the user said while the run was going, in order. */
  notes: UserNote[];
  error?: string;
  /** Candidate id whose patch was applied to the workspace. */
  applied?: string;
  log: { t: number; level: 'info' | 'warn' | 'error'; text: string }[];
}

export type ArenaEvent =
  | { type: 'state'; state: RunState }
  | { type: 'stream'; agentId: string; item: StreamItem };
