import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as vscode from 'vscode';
import {
  Arena, CONFIG_FILE, DEFAULT_CONFIG, SAMPLE_CONFIG, agentFor, agentLabel, applyToWorkspace, autoRoster, detect, fileAt, isShared, killAll, loadConfig, moveRuns, projectRuns, pruneCopies, sandboxExists,
  branchSlug, carryOnCopies, installedSkills, unfinished, unfinishedTail, defaultLimitsFile, newRunId, readState, readTranscript, removeSandboxes, resultBranch, type AgentConfig, type ArenaConfig, type ArenaEvent, type Candidate,
  type Detection, type Provider, type RosterEntry, type RunState, type StreamItem,
  JOBS, JOB_LABEL, TIERS, type Job, type Tier,
  type Attachment, type LiveOptions,
} from './engine';

const FILE_SCHEME = 'arena-file';

interface StartMessage {
  type: 'start';
  prompt: string;
  agents: RosterEntry[];
  judge: RosterEntry | null;
  mode: 'solve' | 'discuss';
  rounds: number;
  test: string;
  ask: 'never' | 'start' | 'always';
  access: 'full' | 'unchecked' | 'restricted';
  /** For seats on auto: the strength of model per kind of step. */
  routing?: Partial<Record<Job, Tier>>;
  writeup?: boolean;
  branch?: boolean;
  /** After the reviews the agents talk to each other, for at most this many rounds; 0 is off. */
  discussion?: number | 'unlimited';
  /** While they work the agents look at each other and say so when one goes off course. */
  watch?: 'off' | 'peers';
  /** An agent may start subagents of its own. */
  subagents?: boolean;
  /** The agents can talk to each other while they work. */
  liveTalk?: boolean;
  /** How long a slow agent is still waited for once a result passes every test; 0 is always. */
  grace?: number;
  /** At the end each agent ranks every finished result. */
  peerVote?: boolean;
  /** Once a result is picked: ask first, apply by itself, or let the user pick. */
  apply?: 'auto' | 'approve' | 'manual';
  /** Who writes the common solution: auto, best, judge or an agent id from the config file. */
  lead?: string;
  /** Run id this one follows up on. */
  followUp?: string;
  /** The agents discuss the prompt among themselves instead of working on it. */
  talk?: boolean;
  /** One result made by all of them, or one each and the best wins. */
  style?: 'together' | 'compete';
  /** While they work together, each hears what goes through the others' minds. */
  minds?: boolean;
  /** From the start screen: the way of working picked there, kept for the next time. */
  how?: 'together' | 'compete' | 'talk';
  /** Something to do in the real project, not to build: what a finished run left for after its result is in. */
  act?: boolean;
  /** For a follow-up: who it is for, an agent's id, the judge's id or `all`. Unset: the judge decides. */
  to?: string;
  /** Files, folders and text attached to the task. */
  attachments?: Attachment[];
}

/** Who made a joint result: "Claude and Codex together". */
function together(run: RunState, c: Candidate): string {
  const names = (c.by ?? [c.author]).map((id) => run.agents.find((a) => a.id === id)?.label.split(' · ')[0] ?? id);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} together` : names[0];
}

/** A run in a few words: what the judge called it, else how the request begins. */
function called(run: RunState): string {
  return (run.title || run.prompt).replace(/\s+/g, ' ').trim();
}

function clip(text: string, n: number): string {
  return text.length > n ? text.slice(0, n) + ' …' : text;
}

/** Attachments as the panel sent them, with nothing else let through. */
function attachmentsOf(raw: unknown): Attachment[] {
  return (Array.isArray(raw) ? (raw as Attachment[]) : [])
    .filter((a) => a && typeof a.name === 'string' && (typeof a.path === 'string' || typeof a.text === 'string'))
    .map((a) => ({ name: a.name, path: a.path, text: a.text, from: a.from }));
}

/** What a run was given, on its task and on the messages sent during it, for the run that follows up on it. */
function carried(run: RunState): Attachment[] {
  const all = [...(run.attachments ?? []), ...(run.notes ?? []).flatMap((n) => n.attached ?? [])];
  return all.filter((a) => a.path || a.text !== undefined).map((a) => ({ name: a.name, path: a.path, text: a.text, from: a.from }));
}

/**
 * What came before in the conversation, for the agents of a follow-up run: every earlier message
 * of the user and what became of it, oldest first. `chain` ends with the run being followed up.
 */
function earlier(chain: RunState[]): string {
  const lines = ['# Earlier in this conversation', ''];
  chain.forEach((run, i) => {
    const last = i === chain.length - 1;
    const v = run.verdict;
    const winner = v && run.candidates.find((c) => c.id === v.winner);
    lines.push(chain.length > 1 ? `## ${i + 1}. The user asked` : 'The user first asked:', '', clip(run.prompt.trim(), last ? 4000 : 1500), '');
    for (const c of run.clarifications) lines.push(`- ${c.question} ${c.by === 'user' ? 'The user' : 'The judge'}: ${c.answer}`);
    for (const n of run.notes ?? []) lines.push(`- The user said during that run: ${n.text}`);
    if (run.reply) {
      const by = run.agents.find((a) => a.id === run.reply!.by);
      lines.push(run.route?.handle === 'do' ? `${by?.label ?? run.reply.by} did it in the user's project and reported:` : 'The judge answered it directly:', '', clip(run.reply.text.trim(), last ? 4000 : 1200), '');
      return;
    }
    if (run.kind === 'talk') {
      const name = (id: string): string => (id === 'user' ? 'The user' : run.agents.find((a) => a.id === id)?.label ?? id);
      const said = run.talk ?? [];
      lines.push(said.length ? 'The agents discussed it among themselves:' : 'The agents were to discuss it, but nothing was said.', '');
      for (const t of said) lines.push(`- ${name(t.from)}: ${clip(t.text.replace(/\s+/g, ' ').trim(), last ? 900 : 300)}`);
      const o = run.outcome;
      if (o) {
        lines.push('', 'The judge summed it up:', '', clip(o.text, last ? 2000 : 600));
        if (o.agreed.length) lines.push('', 'Agreed:', ...o.agreed.map((x) => `- ${x}`));
        if (o.open.length) lines.push('', 'Still open:', ...o.open.map((x) => `- ${x}`));
        if (o.recommend) lines.push('', `The judge recommended: ${o.recommend}`);
      }
      lines.push('');
      return;
    }
    if (!v || !winner) {
      lines.push(`That ended as "${run.status}" without a result.`, '');
      const tail = unfinishedTail(chain);
      if (tail.includes(run)) {
        const name = (id: string): string => (id === 'user' ? 'The user' : run.agents.find((a) => a.id === id)?.label ?? id);
        if (last) {
          // A folder can be gone (deleted by hand, or by an older version's cleanup): then that agent starts from the project.
          const copies = carryOnCopies(chain);
          const gone = run.agents.filter((a) => a.role === 'contestant' && copies[a.id] && !fs.existsSync(copies[a.id])).map((a) => a.label);
          lines.push('It was stopped before the agents finished. Each of you carries on in the same session, and in the same folder: what you had done is still there. Do not start over; pick up where you were.', '');
          if (gone.length) lines.push(`Except: the folder of ${gone.join(' and ')} from then is gone, so ${gone.length === 1 ? 'that agent starts' : 'they start'} from the project as it is, without the changes made then. Its session still remembers them: rebuild them, or take them from wherever they were saved.`, '');
        }
        const said = run.chat ?? [];
        if (said.length) {
          lines.push('What the agents said to each other while they worked (some of it may never have reached the one it was for):', '');
          for (const t of said) lines.push(`- ${name(t.from)} to ${t.to === 'all' ? 'everyone' : name(t.to)}: ${clip(t.text.replace(/\s+/g, ' ').trim(), 1500)}`);
          lines.push('');
        }
      }
      return;
    }
    lines.push(winner.by ? `Outcome: ${together(run, winner)} made one result, and ${v.decidedBy === 'judge' ? 'the judge checked it' : 'it stands'}. ${clip(v.reasons, last ? 1500 : 500)}` : `Outcome: candidate "${winner.id}" was chosen (${v.decidedBy}). ${clip(v.reasons, last ? 1500 : 500)}`, '');
    if (winner.patchFile && winner.changedFiles.length) {
      lines.push(
        run.applied === winner.id
          ? `Its changes (${winner.changedFiles.slice(0, 12).join(', ')}) were applied to the project, so your copy already contains them.`
          : `Its changes (${winner.changedFiles.slice(0, 12).join(', ')}) were NOT applied to the project, so your copy does not contain them. The patch is at ${winner.patchFile}.${run.branch ? ` They are also on the project's branch ${run.branch.name} (commit ${run.branch.commit}).` : ''}`,
        '',
      );
    }
    lines.push('Its report:', '', clip(winner.summary.trim(), last ? 6000 : 1200), '');
  });
  return lines.join('\n').trimEnd();
}

/** One earlier exchange of a conversation, as the panel shows it above the run on screen: in full. */
function exchange(run: RunState): { id: string; prompt: string; attached: string[]; kind: 'reply' | 'result' | 'talk' | 'none'; by: string; text: string; facts: string } {
  const label = (id: string): string => run.agents.find((a) => a.id === id)?.label ?? id;
  const base = { id: run.id, prompt: run.prompt.trim(), attached: [...(run.attachments ?? []), ...(run.notes ?? []).flatMap((n) => n.attached ?? [])].map((a) => a.name) };
  if (run.reply) return { ...base, kind: 'reply', by: label(run.reply.by), text: run.reply.text.trim(), facts: '' };
  if (run.kind === 'talk') {
    const said = (run.talk ?? []).filter((t) => t.from !== 'user');
    const who = [...new Set(said.map((t) => label(t.from)))];
    const facts = said.length ? `${said.length} message${said.length === 1 ? '' : 's'} between ${who.join(' and ')}` : '';
    const text = run.outcome?.text || (said.length ? said[said.length - 1].text.trim() : run.status === 'stopped' ? 'Stopped before anyone spoke.' : run.error || 'Nothing was said.');
    return { ...base, kind: 'talk', by: 'Discussion', text, facts };
  }
  const v = run.verdict;
  const winner = v && run.candidates.find((c) => c.id === v.winner);
  if (!v || !winner) return { ...base, kind: 'none', by: '', text: run.status === 'stopped' ? 'Stopped before there was a result.' : run.error || 'Ended without a result.', facts: '' };
  const n = winner.changedFiles.length;
  const facts = [
    n ? `${n} file${n === 1 ? '' : 's'} changed` : '',
    n ? (run.applied === winner.id ? 'applied to your project' : 'not applied') : '',
    run.branch ? `on branch ${run.branch.name}` : '',
  ].filter(Boolean).join(' · ');
  return { ...base, kind: 'result', by: winner.kind === 'merged' ? 'Combined result' : winner.by ? together(run, winner) : label(winner.author), text: (n ? v.reasons : winner.summary || v.reasons).trim(), facts };
}

const ROSTER_KEY = 'agentArena.roster';
/** The way of working and the permissions picked last on the start screen of this workspace. */
const LAST_KEY = 'agentArena.last';
/** Runs folders whose earlier runs were already moved there in this window. */
const moved = new Set<string>();

type FromView =
  | { type: 'ready' }
  | StartMessage
  | { type: 'stop' }
  | { type: 'newRun' }
  | { type: 'newTab' }
  | { type: 'openConfig' }
  | { type: 'rescan' }
  | { type: 'openRun' | 'deleteRun' | 'deleteConversation' | 'followUp'; id: string }
  | { type: 'continue'; id: string; text: string; attachments?: Attachment[]; talk?: boolean; to?: string }
  | { type: 'wrapUp' }
  | { type: 'card'; text: string }
  | { type: 'allow'; run: string; id: number; yes: boolean }
  | { type: 'retry'; run: string; agent: string }
  | { type: 'applyThen'; candidateId: string }
  | { type: 'finish'; id: string }
  | { type: 'options'; id: string; options: LiveOptions }
  | { type: 'answer'; answers: Record<string, string> | null }
  | { type: 'say'; text: string; to?: string; attachments?: Attachment[] }
  | { type: 'setModel'; id: string; agent: string; model: string; effort?: string; provider?: string }
  | { type: 'copy'; text: string; what?: string }
  | { type: 'attach'; what: 'files' | 'folder' | 'active' | 'selection' }
  | { type: 'attachUris'; uris: string[] }
  | { type: 'attachData'; name: string; data: string }
  | { type: 'diff' | 'patch' | 'testLog' | 'openCopy' | 'apply' | 'choose' | 'undo'; candidateId: string };

/** Shows a file as it was in a sandbox's base or in a candidate's commit. */
class SnapshotFiles implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = JSON.parse(uri.query) as { sandbox: string; ref?: string };
    return fileAt(q.sandbox, uri.path.replace(/^\//, ''), q.ref);
  }
}

function snapshotUri(sandbox: string, file: string, ref: string | undefined, tag: string): vscode.Uri {
  return vscode.Uri.from({ scheme: FILE_SCHEME, path: '/' + file, query: JSON.stringify({ sandbox, ref, tag }) });
}

/** A row of the runs list: a conversation (its runs, oldest first), or one message of it. */
interface RunItem {
  run: RunState;
  conversation?: RunState[];
}

/** How a conversation stands: running while any of its runs is, else as its last run ended. */
function conversationStatus(runs: RunState[]): RunState['status'] {
  return runs.some((r) => r.status === 'running') ? 'running' : runs[runs.length - 1].status;
}

class RunsTree implements vscode.TreeDataProvider<RunItem> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly list: () => RunState[][]) {}
  refresh(): void {
    this.changed.fire();
  }
  getChildren(item?: RunItem): RunItem[] {
    if (!item) return this.list().map((runs) => ({ run: runs[runs.length - 1], conversation: runs }));
    return item.conversation && item.conversation.length > 1 ? item.conversation.map((run) => ({ run })) : [];
  }
  getTreeItem(it: RunItem): vscode.TreeItem {
    const runs = it.conversation;
    const first = runs ? runs[0] : it.run;
    const status = runs ? conversationStatus(runs) : it.run.status;
    const label = (runs ? '' : it.run.parent ? '↳ ' : '') + called(first).slice(0, 80);
    const item = new vscode.TreeItem(label, runs && runs.length > 1 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    const when = new Date(it.run.startedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
    item.description = `${status}${!runs && it.run.verdict && it.run.style !== 'together' ? ' · ' + it.run.verdict.winner : ''} · ${when}${runs && runs.length > 1 ? ` · ${runs.length} messages` : ''}`;
    item.tooltip = runs && runs.length > 1 ? `${first.prompt}\n\nLast: ${it.run.prompt}` : it.run.prompt;
    item.contextValue = runs ? 'conversation' : 'run';
    item.id = (runs ? 'c:' : 'r:') + it.run.id;
    const icon = { running: 'sync~spin', done: 'pass', failed: 'error', stopped: 'circle-slash' }[status];
    item.iconPath = new vscode.ThemeIcon(icon);
    item.command = { command: 'agentArena.openRun', title: 'Open Run', arguments: [it.run.id] };
    return item;
  }
}

/**
 * What every Arena tab shares: the runs list, the status bar, the agent tools found on this machine,
 * the editor last in use. Each tab is a Controller with its own run, so tasks run side by side.
 */
class Hub {
  readonly tabs: Controller[] = [];
  readonly tree: RunsTree;
  private readonly status: vscode.StatusBarItem;
  private detection: Promise<Detection> | undefined;
  /** When the tools were last asked what they offer, and whether they are being asked now. */
  private askedAt = 0;
  private asking = false;
  /** The tab last in front. */
  private last: Controller | undefined;
  /** The text editor last in use: once a panel has the focus, VS Code reports no active editor. */
  lastEditor: vscode.TextEditor | undefined = vscode.window.activeTextEditor;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.tree = new RunsTree(() => (this.tabs[0] ?? new Controller(context, this)).conversations());
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e && e.document.uri.scheme === 'file') this.lastEditor = e;
    }));
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
    this.status.command = 'agentArena.open';
    this.setStatus();
    this.status.show();
    context.subscriptions.push(this.status);
    // A tool that updates itself, or a model that comes out, while the window stays open.
    context.subscriptions.push(vscode.extensions.onDidChange(() => void this.refresh(true)));
    const hourly = setInterval(() => void this.refresh(), 60 * 60_000);
    context.subscriptions.push({ dispose: () => clearInterval(hourly) });
  }

  private look(): Promise<Detection> {
    this.askedAt = Date.now();
    return detect(vscode.extensions.all.map((e) => ({ id: e.id.toLowerCase(), dir: e.extensionPath })));
  }

  /** Agent tools on this machine, with their models: on PATH, or carried by an installed VS Code extension. Kept, and looked at again now and then (`refresh`). */
  detected(fresh = false): Promise<Detection> {
    if (fresh || !this.detection) this.detection = this.look().catch(() => ({ providers: [], unsupported: [] }));
    return this.detection;
  }

  /**
   * Asks the tools again what they offer, in the background: a new model shows up by itself, in
   * windows that have been open for days too. Not more often than every ten minutes unless `now`.
   */
  async refresh(now = false): Promise<void> {
    if (!this.detection || this.asking || (!now && Date.now() - this.askedAt < 10 * 60_000)) return;
    this.asking = true;
    try {
      const before = await this.detection;
      const found = await this.look();
      // A tool that is just replacing itself does not answer for a moment: it is still there.
      const gone = before.providers.filter((p) => !found.providers.some((x) => x.id === p.id) && fs.existsSync(p.command));
      const after: Detection = { ...found, providers: before.providers.length ? [...found.providers, ...gone] : found.providers };
      if (JSON.stringify(after) === JSON.stringify(before)) return;
      this.detection = Promise.resolve(after);
      // Only what a tool offers anew under its current models is worth a word; the lists show the rest.
      const fresh = after.providers.flatMap((p) => {
        const was = before.providers.find((x) => x.id === p.id);
        return was ? p.models.filter((m) => m.id && !m.older && !was.models.some((x) => x.label === m.label)).map((m) => m.label) : [];
      });
      for (const t of this.tabs) t.offers(after, fresh);
    } catch {
      /* the list from before stays */
    } finally {
      this.asking = false;
    }
  }

  /** The runs going in this window. */
  running(): Arena[] {
    return this.tabs.map((t) => t.live()).filter((a): a is Arena => a !== undefined);
  }

  setStatus(): void {
    const running = this.running();
    const waiting = running.filter((a) => a.state.pending !== undefined);
    const n = running.length;
    this.status.text = waiting.length ? '$(question) Arena: needs your answer' : n ? `$(sync~spin) Arena: ${n > 1 ? n + ' running' : 'running'}` : '$(organization) Arena';
    this.status.tooltip = waiting.length ? 'Agent Arena: the judge has a question for you' : n ? `Agent Arena: ${n > 1 ? n + ' runs are' : 'a run is'} in progress` : 'Open Agent Arena';
    this.status.backgroundColor = waiting.length ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }

  focused(tab: Controller): void {
    this.last = tab;
  }

  /** The tab a command acts on: the one last in front, else the newest, else a new one. */
  current(): Controller {
    return (this.last && this.tabs.includes(this.last) ? this.last : this.tabs.at(-1)) ?? this.newTab(false);
  }

  /** A tab VS Code kept from before a reload or a restart of the extensions: it gets a controller again. */
  restore(panel: vscode.WebviewPanel): void {
    const tab = new Controller(this.context, this);
    this.tabs.push(tab);
    tab.adopt(panel);
  }

  /** Another Arena tab, beside the ones open, with the start screen. */
  newTab(show = true): Controller {
    const tab = new Controller(this.context, this);
    this.tabs.push(tab);
    if (show) tab.newRun();
    return tab;
  }

  /** A tab closed with no run going in it is forgotten; one whose run goes on comes back when asked. */
  closed(tab: Controller): void {
    if (!tab.live()) this.forget(tab);
  }

  forget(tab: Controller): void {
    const i = this.tabs.indexOf(tab);
    if (i >= 0 && !tab.hasPanel()) this.tabs.splice(i, 1);
    if (this.last === tab) this.last = undefined;
  }

  /** Open Agent Arena (the status bar does this): a run waiting on your answer first, then one whose tab was closed while it went on. */
  open(): void {
    const waiting = this.tabs.find((t) => t.live()?.state.pending !== undefined);
    const hidden = this.tabs.find((t) => t.live() && !t.hasPanel());
    (waiting ?? hidden ?? this.current()).open();
  }

  /** New task: in the tab in front, or in a new tab when that one has a run going. */
  newRun(): void {
    const tab = this.current();
    if (tab.live()) this.newTab();
    else tab.newRun();
  }

  /**
   * Show a run: in the tab that has it, else in the tab asking (or the one in front) when no run is
   * going there, else in a new tab, so a run that is going stays on screen.
   */
  openRun(id: string, from?: Controller): void {
    const has = this.tabs.find((t) => t.showing(id));
    if (has) return has.openRun(id);
    const here = from ?? this.current();
    (here.live() ? this.newTab(false) : here).openRun(id);
  }

  stop(): void {
    this.current().stop();
  }

  stopAll(): void {
    for (const t of this.tabs) t.stop();
  }

  configSaved(doc: vscode.TextDocument): void {
    for (const t of this.tabs) t.onConfigSaved(doc);
  }
}

class Controller {
  private panel: vscode.WebviewPanel | undefined;
  private arena: Arena | undefined;
  /** The run on screen: the live one, or one loaded from disk. */
  private shown: RunState | undefined;
  private pendingStreams: { agentId: string; item: StreamItem }[] = [];
  private pendingState: RunState | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  /** The run the next prompt follows up on. */
  private followUp: RunState | undefined;
  private notifiedQuestion = 0;
  /** Refused commands the user was already told about, as `run/number`. */
  private readonly notifiedRefusals = new Set<string>();

  constructor(private readonly context: vscode.ExtensionContext, private readonly hub: Hub) {}

  private get tree(): RunsTree {
    return this.hub.tree;
  }

  /** This tab's run, while it is going. */
  live(): Arena | undefined {
    return this.arena?.state.status === 'running' ? this.arena : undefined;
  }

  hasPanel(): boolean {
    return this.panel !== undefined;
  }

  /** Whether this tab has that run: on screen, or going. */
  showing(id: string): boolean {
    return this.shown?.id === id || this.live()?.state.id === id;
  }

  // ------------------------------------------------------------------ storage

  /**
   * A project's runs are kept with the project's path, in `~/.agent-arena/projects/`, as the CLI
   * keeps them: the same history however the folder is opened. Runs that an earlier version kept in
   * VS Code's storage for this window are moved there the first time.
   */
  private runsRoot(): string {
    const ws = this.workspace();
    if (!ws) {
      const root = path.join(this.context.globalStorageUri.fsPath, 'runs');
      fs.mkdirSync(root, { recursive: true });
      return root;
    }
    const root = projectRuns(ws);
    if (!moved.has(root)) {
      moved.add(root);
      // Copies left by earlier versions, which kept every run's: only the latest are kept now.
      setTimeout(() => void pruneCopies(root).catch(() => []), 5000);
      const old = this.context.storageUri?.fsPath;
      // Before the publisher was named, the extension's storage was under `local.agent-arena`.
      for (const from of old ? [old, path.join(path.dirname(old), 'local.agent-arena')] : []) {
        try {
          moveRuns(from, path.dirname(root));
        } catch (e) {
          console.error(`Agent Arena: could not move the runs in ${from}: ${(e as Error).message}`);
        }
      }
    }
    return root;
  }

  private workspace(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /**
   * The runs of this project as conversations: a task and the follow-ups sent after it, oldest
   * first. The conversation with the latest message comes first.
   */
  conversations(): RunState[][] {
    const runs = this.listRuns();
    const byId = new Map(runs.map((r) => [r.id, r]));
    const rootOf = (r: RunState): string => {
      let at = r;
      const seen = new Set<string>([r.id]);
      while (at.parent && byId.has(at.parent) && !seen.has(at.parent)) {
        seen.add(at.parent);
        at = byId.get(at.parent)!;
      }
      return at.id;
    };
    const groups = new Map<string, RunState[]>();
    for (const r of runs) {
      const k = rootOf(r);
      const g = groups.get(k) ?? [];
      g.push(r);
      groups.set(k, g);
    }
    return [...groups.values()]
      .map((g) => g.sort((a, b) => a.startedAt - b.startedAt))
      .sort((a, b) => b[b.length - 1].startedAt - a[a.length - 1].startedAt);
  }

  listRuns(): RunState[] {
    const root = this.runsRoot();
    const ws = this.workspace();
    const runs: RunState[] = [];
    for (const name of fs.readdirSync(root)) {
      const state = this.load(path.join(root, name));
      // Two paths can make the same folder name: a run of another project is not this one's.
      if (state && (!ws || !state.workspace || path.resolve(state.workspace) === path.resolve(ws))) runs.push(state);
    }
    return runs.sort((a, b) => b.startedAt - a.startedAt);
  }

  /** A stored run. One still marked running that no tab of this window owns was cut off by a reload or a crash. */
  private load(runDir: string): RunState | undefined {
    for (const t of this.hub.tabs) if (t.arena && t.arena.state.runDir === runDir) return t.arena.state;
    if (this.arena && this.arena.state.runDir === runDir) return this.arena.state;
    const state = readState(runDir);
    if (!state) return undefined;
    if (state.status === 'running') {
      state.status = 'stopped';
      state.error = 'Interrupted: the window was closed or reloaded while this run was going.';
      state.endedAt ??= state.phases.at(-1)?.endedAt ?? state.startedAt;
      for (const a of state.agents) if (a.status === 'working') a.status = 'idle';
      for (const p of state.phases) if (p.status === 'running') p.status = 'failed';
      fs.writeFileSync(path.join(runDir, 'state.json'), JSON.stringify(state, null, 1));
    }
    return state;
  }

  private config(): { config?: ArenaConfig; error?: string } {
    const ws = this.workspace();
    if (!ws) return { error: 'Open a folder first: the agents work on copies of it.' };
    try {
      return { config: loadConfig(ws) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  // --------------------------------------------------------------------- view

  private setStatus(): void {
    this.hub.setStatus();
  }

  private detected(fresh = false): Promise<Detection> {
    return this.hub.detected(fresh);
  }

  /** The tab's title: what its run is about, so tabs side by side can be told apart. */
  private retitle(): void {
    if (!this.panel) return;
    const words = this.shown ? called(this.shown) : '';
    this.panel.title = words ? `Arena: ${words.length > 28 ? words.slice(0, 27).trimEnd() + '…' : words}` : 'Agent Arena';
  }

  /** Detected tools, plus every agent written out in .arena.json as a provider of its own. */
  private providers(d: Detection, config: ArenaConfig | undefined): { providers: Provider[]; configured: Map<string, AgentConfig> } {
    const configured = new Map<string, AgentConfig>();
    const providers = [...d.providers];
    for (const a of [...(config?.agents ?? []), ...(config?.judge ? [config.judge] : [])]) {
      const id = `config:${a.id}`;
      configured.set(id, a);
      // An agent written in the config file runs a tool found here: it offers that tool's models and
      // efforts, so a model can still be chosen per run.
      const like = a.type === 'custom' ? undefined : d.providers.find((p) => p.type === a.type);
      const own = a.model && a.model !== 'auto' ? a.model : '';
      const models = like ? [...like.models] : [{ id: own, label: own || 'Default' }];
      if (own && !models.some((m) => m.id === own)) models.push({ id: own, label: own });
      providers.push({
        id, label: agentLabel(a), type: a.type, command: a.command ?? like?.command ?? a.type, version: like?.version ?? '', source: CONFIG_FILE,
        models, defaultModel: a.model === 'auto' ? 'auto' : own || like?.defaultModel || '', efforts: like?.efforts ?? [], verified: a.type !== 'custom',
        tiers: a.tiers ?? like?.tiers, note: like?.note,
      });
    }
    return { providers, configured };
  }

  open(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    this.adopt(vscode.window.createWebviewPanel('agentArena', 'Agent Arena', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media],
    }));
  }

  /**
   * Put the page in a panel and listen to it: a panel made here, or one VS Code kept from before
   * the window was reloaded or the extensions restarted (an update does that), which would
   * otherwise stay on screen with nobody listening to it.
   */
  adopt(panel: vscode.WebviewPanel): void {
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    this.panel = panel;
    this.panel.webview.options = { enableScripts: true, localResourceRoots: [media] };
    // The tab shows the mark in its colours; the bottom node and the lines change with the theme.
    this.panel.iconPath = { light: vscode.Uri.joinPath(media, 'icon-light.svg'), dark: vscode.Uri.joinPath(media, 'icon-dark.svg') };
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const src = (f: string): string => this.panel!.webview.asWebviewUri(vscode.Uri.joinPath(media, f)).toString();
    const csp = `default-src 'none'; style-src ${this.panel.webview.cspSource}; script-src 'nonce-${nonce}'; font-src ${this.panel.webview.cspSource};`;
    this.panel.webview.html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${src('style.css')}">
<title>Agent Arena</title></head>
<body><div id="app"></div><script nonce="${nonce}" src="${src('main.js')}"></script></body></html>`;
    this.panel.webview.onDidReceiveMessage((m: FromView) => {
      this.receive(m).catch((e: Error) => this.notice('error', e.message));
    });
    this.panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) this.hub.focused(this);
      if (e.webviewPanel.visible) void this.hub.refresh();
    });
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.hub.closed(this);
    });
    this.hub.focused(this);
    this.retitle();
  }

  private post(message: unknown): void {
    void this.panel?.webview.postMessage(message);
  }

  /** The tools' models changed while the page is open: it gets the new lists, and nothing else on it moves. */
  offers(d: Detection, fresh: string[]): void {
    this.post({ type: 'offers', providers: this.providers(d, this.config().config).providers, unsupported: d.unsupported });
    if (fresh.length) this.post({ type: 'notice', level: 'info', text: `New: ${fresh.join(', ')}. Pick ${fresh.length === 1 ? 'it' : 'one'} from an agent's model menu.` });
  }

  private notice(level: 'info' | 'error', text: string): void {
    this.post({ type: 'notice', level, text });
    if (level === 'error') void vscode.window.showErrorMessage(`Agent Arena: ${text}`);
  }

  private sendInit(): void {
    void this.sendInitAsync();
  }

  private async sendInitAsync(): Promise<void> {
    this.retitle();
    const { config, error } = this.config();
    const transcripts: Record<string, StreamItem[]> = {};
    if (this.shown) for (const a of this.shown.agents) transcripts[a.id] = readTranscript(this.shown.runDir, a.id);
    const d = await this.detected();
    const { providers } = this.providers(d, config);
    // Who took part last time in this workspace; else the config's agents; else one per tool found.
    const stored = this.context.workspaceState.get<{ agents: RosterEntry[]; judge: RosterEntry | null }>(ROSTER_KEY);
    const known = (e: RosterEntry | null): boolean => e !== null && providers.some((p) => p.id === e.provider);
    let roster = stored && stored.agents.every(known) && (stored.judge === null || known(stored.judge)) && stored.agents.length ? stored : undefined;
    if (!roster && config?.agents.length) {
      roster = {
        agents: config.agents.filter((a) => a.enabled !== false).map((a) => ({ provider: `config:${a.id}`, model: providers.find((p) => p.id === `config:${a.id}`)?.defaultModel ?? '', effort: a.effort ?? '' })),
        judge: config.judge ? { provider: `config:${config.judge.id}`, model: providers.find((p) => p.id === `config:${config.judge!.id}`)?.defaultModel ?? '', effort: config.judge.effort ?? '' } : config.judge === null ? null : autoRoster(d).judge,
      };
    }
    roster ??= autoRoster(d);
    // The skills on this machine, for the "/" menu of the message boxes: every agent gets the ones picked.
    const seen = new Set<string>();
    const skills = [...installedSkills(this.workspace() ?? os.homedir()).values()]
      .filter((k) => !seen.has(k.file) && seen.add(k.file))
      .map((k) => ({ name: k.name, description: k.description }))
      .sort((a, b) => a.name.localeCompare(b.name));
    this.post({
      type: 'init',
      workspace: this.workspace() ?? '',
      skills,
      configError: error,
      providers,
      unsupported: d.unsupported,
      roster,
      // One row per conversation: what it began with, and how its last message stands.
      history: this.conversations().slice(0, 40).map((runs) => {
        const first = runs[0];
        const r = runs[runs.length - 1];
        return {
          id: r.id, title: first.title ?? '', prompt: first.prompt.replace(/\s+/g, ' ').slice(0, 200), last: runs.length > 1 ? r.prompt.replace(/\s+/g, ' ').slice(0, 200) : '',
          messages: runs.length, status: conversationStatus(runs), mode: r.mode, startedAt: r.startedAt,
          winner: r.verdict?.winner ?? '', agents: r.agents.filter((a) => a.role === 'contestant').map((a) => a.label),
        };
      }),
      followUp: this.followUp && { id: this.followUp.id, prompt: this.followUp.prompt.replace(/\s+/g, ' ').slice(0, 200), winner: this.followUp.verdict?.winner ?? '', attached: carried(this.followUp).map((a) => a.name) },
      config: config && { mode: config.mode, maxRounds: config.maxRounds, test: config.test.command, ask: config.ask, routing: config.routing, writeup: config.writeup, branch: config.branch, apply: config.apply, discussion: config.discussion, watch: config.watch, watchEverySec: config.watchEverySec, grace: config.grace, peerVote: config.peerVote, subagents: config.subagents, liveTalk: config.liveTalk, minds: config.minds, style: config.style, lead: config.lead },
      last: this.context.workspaceState.get<{ how?: string; access?: string }>(LAST_KEY) ?? null,
      jobs: JOBS.map((id) => ({ id, label: JOB_LABEL[id] })),
      state: this.shown ?? null,
      // The earlier exchanges of the conversation the run on screen belongs to.
      thread: this.shown?.parent ? this.chain(this.shown).slice(0, -1).map(exchange) : [],
      runOptions: this.shown ? this.optionsOf(this.shown) : null,
      transcripts,
      live: this.arena?.state.status === 'running' && this.shown === this.arena.state,
      busy: this.arena?.state.status === 'running',
    });
  }

  /** Stream items arrive in bursts; the view gets them in batches. */
  private queue(e: ArenaEvent): void {
    if (e.type === 'stream') this.pendingStreams.push({ agentId: e.agentId, item: e.item });
    else this.pendingState = e.state;

    this.flushTimer ??= setTimeout(() => this.flush(), 120);
  }

  /** Things to do on a run's events whether or not its page is open. */
  private watch(e: ArenaEvent): void {
    if (e.type !== 'state') return;
    this.setStatus();
    // The run is waiting on the user: say so once, wherever they are looking.
    if (e.state.pending && e.state.pending.askedAt !== this.notifiedQuestion) {
      this.notifiedQuestion = e.state.pending.askedAt;
      const n = e.state.pending.questions.length;
      void vscode.window.showInformationMessage(`Agent Arena: the judge has ${n === 1 ? 'a question' : n + ' questions'} for you. The run waits for your answer.`, 'Answer').then((pick) => {
        if (pick) this.openRun(e.state.id);
      });
    }
    // An agent's tool would not run a command: the user can let it, from wherever they are.
    for (const r of e.state.refusals ?? []) {
      const key = `${e.state.id}/${r.id}`;
      if (r.status !== 'open' || this.notifiedRefusals.has(key)) continue;
      this.notifiedRefusals.add(key);
      const who = e.state.agents.find((a) => a.id === r.agentId)?.label.split(' · ')[0] ?? r.agentId;
      void vscode.window.showWarningMessage(`Agent Arena: ${who} was not allowed to run: ${clip(r.what.replace(/\s+/g, ' '), 140)}`, 'Let it run', 'Show').then((pick) => {
        if (pick === 'Let it run') this.hub.running().find((a) => a.state.id === e.state.id)?.allow(r.id, true);
        else if (pick) this.openRun(e.state.id);
      });
    }
    if (e.state.title && this.shown === e.state && this.panel && !this.panel.title.includes(e.state.title.slice(0, 12))) this.retitle();
  }

  private flush(): void {
    this.flushTimer = undefined;
    if (this.pendingStreams.length) {
      this.post({ type: 'streams', items: this.pendingStreams });
      this.pendingStreams = [];
    }
    if (this.pendingState) {
      this.post({ type: 'state', state: this.pendingState });
      this.pendingState = undefined;
    }
  }

  // ------------------------------------------------------------------ actions

  private async receive(m: FromView): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.sendInit();
        return;
      case 'start':
        await this.start(m);
        return;
      case 'stop':
        this.stop();
        return;
      case 'newRun':
        // A run going here stays on screen: the new task gets a tab of its own.
        if (this.live()) {
          this.hub.newTab();
          return;
        }
        this.shown = undefined;
        this.followUp = undefined;
        this.sendInit();
        return;
      case 'newTab':
        this.hub.newTab();
        return;
      case 'openConfig':
        await this.initConfig();
        return;
      case 'openRun':
        if (this.live() && this.live()!.state.id !== m.id) this.hub.openRun(m.id, this);
        else this.openRun(m.id);
        return;
      case 'deleteRun': {
        const run = this.listRuns().find((r) => r.id === m.id);
        if (run) await this.deleteRun(run);
        this.sendInit();
        return;
      }
      case 'deleteConversation': {
        const runs = this.conversations().find((c) => c.some((r) => r.id === m.id));
        if (runs) await this.deleteConversation(runs);
        this.sendInit();
        return;
      }
      case 'continue':
        await this.continueRun(m.id, m.text, m.attachments, m.talk === true, m.to);
        return;
      case 'options':
        this.setOptions(m.id, m.options);
        return;
      case 'wrapUp':
        if (!(this.arena && this.shown === this.arena.state && this.arena.wrapUp())) this.notice('error', 'The agents are not talking right now, so there is nothing to wrap up.');
        return;
      case 'card':
        if (!(this.arena && this.shown === this.arena.state && this.arena.putCard(m.text))) this.notice('error', 'A card can be put up while the agents work together.');
        return;
      case 'allow':
        this.hub.running().find((a) => a.state.id === m.run)?.allow(m.id, m.yes);
        return;
      case 'retry':
        if (!this.hub.running().find((a) => a.state.id === m.run)?.retry(m.agent)) this.notice('info', 'It is not stopped any more, so there is nothing to try again.');
        return;
      case 'applyThen': {
        const run = this.shown;
        const c = run?.candidates.find((x) => x.id === m.candidateId);
        if (run && c && (await this.apply(run, c, false)) && run.after) await this.finish(run.id);
        return;
      }
      case 'finish':
        await this.finish(m.id);
        return;
      case 'followUp':
        this.followUp = this.load(path.join(this.runsRoot(), m.id));
        this.shown = undefined;
        this.sendInit();
        return;
      case 'rescan':
        await this.detected(true);
        this.sendInit();
        return;
      case 'answer':
        if (this.arena && this.shown === this.arena.state) this.arena.answer(m.answers);
        return;
      case 'copy':
        await vscode.env.clipboard.writeText(m.text);
        this.notice('info', `${m.what ?? 'Text'} copied.`);
        return;
      case 'attach':
      case 'attachUris':
      case 'attachData':
        await this.attach(m);
        return;
      case 'setModel':
        await this.setModel(m.id, m.agent, m.model, m.effort ?? '', m.provider);
        return;
      case 'say':
        if (!(this.arena && this.shown === this.arena.state && this.arena.say(m.text, m.to, attachmentsOf(m.attachments)))) {
          this.notice('error', 'This run is over, so the message was not sent. Use Follow up to continue from it.');
        }
        return;
      default:
        await this.candidateAction(m.type, m.candidateId);
    }
  }

  newRun(): void {
    this.open();
    if (this.arena?.state.status === 'running') {
      this.shown = this.arena.state;
    } else {
      this.shown = undefined;
    }
    this.sendInit();
  }

  openRun(id: string): void {
    const state = this.load(path.join(this.runsRoot(), id));
    if (!state) {
      void vscode.window.showWarningMessage('Agent Arena: that run is no longer on disk.');
      this.tree.refresh();
      return;
    }
    this.open();
    this.shown = state;
    this.sendInit();
  }

  /** The user adds something to the task: picked files, the file in the editor, a selection, a pasted image. */
  private async attach(m: Extract<FromView, { type: 'attach' | 'attachUris' | 'attachData' }>): Promise<void> {
    const ws = this.workspace();
    const named = (file: string): Attachment => {
      const rel = ws ? path.relative(ws, file) : '';
      return { name: rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(file), path: file };
    };
    const items: Attachment[] = [];
    if (m.type === 'attachUris') {
      for (const u of m.uris) {
        try {
          const uri = vscode.Uri.parse(u, true);
          if (uri.scheme === 'file' && fs.existsSync(uri.fsPath)) items.push(named(uri.fsPath));
        } catch {
          /* not a link to a file */
        }
      }
      if (!items.length) this.notice('error', 'Only files and folders on this machine can be attached.');
    } else if (m.type === 'attachData') {
      // A pasted or dropped picture has no path: keep it with the runs so the agents can read it.
      const bytes = Buffer.from(m.data, 'base64');
      if (!bytes.length || bytes.length > 25 * 1024 * 1024) {
        this.notice('error', `${m.name} is empty or larger than 25 MB, so it was not attached.`);
        return;
      }
      const dir = path.join(path.dirname(this.runsRoot()), 'attachments');
      fs.mkdirSync(dir, { recursive: true });
      const safe = path.basename(m.name).replace(/[^A-Za-z0-9._-]+/g, '-') || 'file';
      const file = path.join(dir, `${Date.now().toString(36)}-${safe}`);
      fs.writeFileSync(file, bytes);
      items.push({ name: m.name, path: file });
    } else if (m.what === 'files' || m.what === 'folder') {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: true, canSelectFiles: m.what === 'files', canSelectFolders: m.what === 'folder',
        openLabel: 'Attach', title: m.what === 'files' ? 'Attach files to the task' : 'Attach a folder to the task',
        defaultUri: ws ? vscode.Uri.file(ws) : undefined,
      });
      for (const u of picked ?? []) items.push(named(u.fsPath));
    } else {
      const open = (e: vscode.TextEditor | undefined): e is vscode.TextEditor => !!e && !e.document.isClosed && e.document.uri.scheme === 'file';
      const last = this.hub.lastEditor;
      const editor = open(last) ? last : vscode.window.visibleTextEditors.find(open);
      if (!editor) {
        this.notice('error', 'No file is open in the editor.');
        return;
      }
      const file = editor.document.uri.fsPath;
      if (m.what === 'active') {
        items.push(named(file));
        if (editor.document.isDirty) this.notice('info', `${path.basename(file)} has unsaved changes. The agents get the saved file.`);
      } else {
        const sel = editor.selection;
        const text = editor.document.getText(sel);
        if (!text.trim()) {
          this.notice('error', `Nothing is selected in ${path.basename(file)}.`);
          return;
        }
        const first = sel.start.line + 1;
        const last = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
        items.push({
          name: `${path.basename(file)}:${first}${last > first ? '-' + last : ''}`, text,
          from: `${named(file).name}, ${last > first ? `lines ${first} to ${last}` : `line ${first}`}`,
        });
      }
    }
    if (items.length) this.post({ type: 'attached', items });
  }

  /** The runs of one conversation, oldest first, ending with `run`. */
  private chain(run: RunState): RunState[] {
    const out = [run];
    for (let at = run; at.parent && out.length < 200; ) {
      const before = this.load(path.join(this.runsRoot(), at.parent));
      if (!before || out.includes(before)) break;
      out.unshift(before);
      at = before;
    }
    return out;
  }

  /**
   * A follow-up sent from under a finished run: it starts at once, with the team and settings that
   * run had, and stays in the same conversation.
   */
  private async continueRun(id: string, text: string, attachments?: Attachment[], talk = false, to?: string, act = false): Promise<void> {
    const parent = this.load(path.join(this.runsRoot(), id));
    if (!parent) {
      this.notice('error', 'That run is no longer on disk, so it cannot be continued.');
      return;
    }
    let how: StartMessage | undefined;
    for (const run of this.chain(parent).reverse()) {
      try {
        how = JSON.parse(fs.readFileSync(path.join(run.runDir, 'start.json'), 'utf8')) as StartMessage;
        break;
      } catch {
        // an older run: no record of how it was started
      }
    }
    if (!how) {
      // Rebuilt from what the run recorded about its seats.
      const seat = (a: RunState['agents'][number]): RosterEntry => ({ provider: a.provider, model: a.auto ? 'auto' : a.model, effort: a.auto ? '' : a.effort });
      const judge = parent.agents.find((a) => a.role === 'judge');
      how = {
        type: 'start', prompt: '', agents: parent.agents.filter((a) => a.role === 'contestant').map(seat), judge: judge ? seat(judge) : null,
        mode: parent.mode, rounds: this.config().config?.maxRounds ?? 2, test: parent.testCommand, ask: judge ? 'always' : 'never', access: 'full',
      };
    }
    await this.start({ ...how, type: 'start', prompt: text, followUp: parent.id, attachments, talk, to, act, how: undefined });
  }

  /** What the user asked for that waits for the result to be in the project (commit it, push it): an agent does it now. */
  private async finish(id: string): Promise<void> {
    const run = this.load(path.join(this.runsRoot(), id));
    if (!run?.after) return;
    const winner = run.candidates.find((c) => c.id === run.verdict?.winner);
    await this.continueRun(id, run.after, undefined, false, winner?.author, true);
    if (this.arena?.state.parent !== id) return;
    run.afterStarted = true;
    fs.writeFileSync(path.join(run.runDir, 'state.json'), JSON.stringify(run, null, 1));
  }

  private async start(m: StartMessage): Promise<void> {
    if (this.arena?.state.status === 'running') {
      this.notice('error', 'A run is already in progress. Stop it or wait for it to finish.');
      return;
    }
    const ws = this.workspace();
    const { config, error } = this.config();
    if (!ws || !config) {
      this.notice('error', error ?? 'No folder is open.');
      return;
    }
    const { providers, configured } = this.providers(await this.detected(), config);
    const taken = new Set<string>();
    const build = (e: RosterEntry, role: 'agent' | 'judge'): AgentConfig | undefined => {
      const fromConfig = configured.get(e.provider);
      const p = providers.find((x) => x.id === e.provider);
      if (fromConfig) {
        let id = fromConfig.id;
        for (let n = 2; taken.has(id); n++) id = `${fromConfig.id}-${n}`;
        taken.add(id);
        // The model and effort picked in the panel for this run win over the file's.
        const agent: AgentConfig = { ...fromConfig, id, enabled: true, access: fromConfig.access ?? m.access };
        const changed = (e.model || '') !== (fromConfig.model ?? '') || (e.effort || '') !== (fromConfig.effort ?? '');
        if (changed && p) {
          agent.model = e.model || undefined;
          agent.effort = e.model === 'auto' ? undefined : e.effort || undefined;
          agent.tiers = e.model === 'auto' ? p.tiers : undefined;
          if (e.model === 'auto' && !p.tiers) agent.model = fromConfig.model;
        }
        if (p) {
          // A default this account cannot use becomes the model that works; a refused model has a stand-in.
          if (agent.model !== 'auto' && p.models.find((x) => x.id === (agent.model ?? ''))?.unusable && p.defaultModel !== 'auto') agent.model = p.defaultModel || undefined;
          agent.tiers ??= p.tiers;
        }
        if (changed && p) {
          const modelLabel = e.model === 'auto' ? 'Auto' : (p.models.find((x) => x.id === e.model)?.label ?? e.model);
          agent.label = [agentLabel(fromConfig), e.model ? modelLabel : '', agent.effort].filter(Boolean).join(' · ');
        }
        return agent;
      }
      return p ? { ...agentFor(p, e, taken, role), access: m.access } : undefined;
    };
    const picked = m.agents.map((e) => build(e, 'agent')).filter((a): a is AgentConfig => a !== undefined);
    if (!picked.length) {
      this.notice('error', 'Add at least one agent.');
      return;
    }
    if (m.talk && picked.length < 2) {
      this.notice('error', 'A discussion needs at least two agents. This conversation has one.');
      return;
    }
    config.agents = picked;
    config.judge = (m.judge && build(m.judge, 'judge')) || null;
    config.ask = m.ask;
    await this.context.workspaceState.update(ROSTER_KEY, { agents: m.agents, judge: m.judge });
    if (m.how) await this.context.workspaceState.update(LAST_KEY, { how: m.how, access: m.access });
    if (m.style === 'together' || m.style === 'compete') config.style = m.style;
    if (typeof m.minds === 'boolean') config.minds = m.minds;
    config.mode = m.mode;
    config.maxRounds = Math.max(0, Math.min(10, Math.round(m.rounds)));
    config.test.command = m.test.trim();
    if (m.lead) config.lead = m.lead;
    if (!['auto', 'best', 'judge'].includes(config.lead) && !picked.some((a) => a.id === config.lead)) config.lead = 'auto';
    for (const job of JOBS) {
      const tier = m.routing?.[job];
      if (tier && TIERS.includes(tier)) config.routing[job] = tier;
    }
    if (typeof m.writeup === 'boolean') config.writeup = m.writeup;
    if (typeof m.branch === 'boolean') config.branch = m.branch;
    if (m.discussion === 'unlimited') config.discussion = 'unlimited';
    else if (typeof m.discussion === 'number' && Number.isFinite(m.discussion)) config.discussion = Math.max(0, Math.min(100, Math.round(m.discussion)));
    if (m.watch === 'off' || m.watch === 'peers') config.watch = m.watch;
    if (typeof m.subagents === 'boolean') config.subagents = m.subagents;
    if (typeof m.liveTalk === 'boolean') config.liveTalk = m.liveTalk;
    if (typeof m.grace === 'number' && Number.isFinite(m.grace)) config.grace = Math.max(0, Math.min(100, m.grace));
    if (typeof m.peerVote === 'boolean') config.peerVote = m.peerVote;
    if (m.apply === 'auto' || m.apply === 'approve' || m.apply === 'manual') config.apply = m.apply;

    const runId = newRunId();
    let arena: Arena;
    /** The latest result of this conversation, while it is not in the project: something done there may need it first. */
    let waiting: { run: RunState; c: Candidate } | undefined;
    try {
      const parent = m.followUp ? this.load(path.join(this.runsRoot(), m.followUp)) : undefined;
      const chain = parent ? this.chain(parent) : [];
      // What the earlier runs of this conversation left: a discussion carries on in the same copies and sessions.
      const carry = { copies: {} as Record<string, string>, sessions: {} as Record<string, string>, sessionTotals: {} as NonNullable<RunState['sessionTotals']> };
      for (const run of chain) {
        Object.assign(carry.copies, run.copies ?? {});
        Object.assign(carry.sessions, run.sessions ?? {});
        Object.assign(carry.sessionTotals, run.sessionTotals ?? {});
      }
      const latest = [...chain].reverse().map((run) => ({ run, c: run.candidates.find((c) => c.id === run.verdict?.winner && c.patchFile && c.changedFiles.length) })).find((x) => x.c);
      if (latest?.c && latest.run.applied !== latest.c.id) waiting = { run: latest.run, c: latest.c };
      // Stopped before its result (Stop, a reload, a crash): the agents carry on with what they had done.
      const carryOn = !!parent && unfinished(parent) && m.talk !== true;
      if (carryOn) carry.copies = carryOnCopies(chain);
      arena = new Arena({
        workspace: ws, runDir: path.join(this.runsRoot(), runId), config, prompt: m.prompt, runId, interactive: true, limitsFile: defaultLimitsFile(),
        parent: parent?.id, context: parent && earlier(chain), talk: m.talk === true, to: parent ? m.to : undefined, carry, carryOn, act: parent !== undefined && m.act === true, pending: waiting?.c.patchFile,
        // A follow-up keeps what the run before it was given, so "the image" still means something.
        attachments: [...(parent ? carried(parent) : []), ...attachmentsOf(m.attachments)]
          .filter((a, i, all) => all.findIndex((x) => x.path === a.path && x.text === a.text && x.from === a.from) === i),
      });
      this.followUp = undefined;
    } catch (e) {
      this.notice('error', (e as Error).message);
      return;
    }
    // How this run was started, so a follow-up can go to the same team with the same settings.
    try {
      fs.writeFileSync(path.join(arena.state.runDir, 'start.json'), JSON.stringify({ ...m, prompt: '', attachments: undefined, followUp: undefined, talk: undefined, to: undefined, act: undefined, how: undefined }));
    } catch {
      // the follow-up then rebuilds the team from the run's record
    }
    this.arena = arena;
    this.shown = arena.state;
    arena.on('event', (e: ArenaEvent) => {
      this.watch(e);
      if (this.shown === arena.state) this.queue(e);
    });
    this.sendInit();
    this.setStatus();
    this.tree.refresh();
    void arena.run().then((state) => {
      // Only the latest copies are kept: older ones would fill the disk.
      void pruneCopies(this.runsRoot()).catch(() => []);
      this.flush();
      this.setStatus();
      // Its tab was closed while it went on: nothing is left to show it in.
      if (!this.panel) this.hub.forget(this);
      // It put the result of the run before into the project, because what was asked needed it.
      if (state.broughtIn && waiting) {
        waiting.run.applied = waiting.c.id;
        this.save(waiting.run);
      }
      this.tree.refresh();
      if (this.shown === state) this.sendInit();
      const v = state.verdict;
      const winner = v && state.candidates.find((c) => c.id === v.winner);
      const changes = state.status === 'done' && state.mode === 'solve' && winner?.patchFile && winner.changedFiles.length ? winner : undefined;
      const tell = (text: string, ...actions: string[]): void => {
        void vscode.window.showInformationMessage(text, ...actions, 'Show').then((pick) => {
          if (pick === 'Apply to my project' && changes) void this.apply(state, changes, false);
          else if (pick === 'Undo' && changes) void this.undo(state, changes);
          else if (pick) this.hub.openRun(state.id, this);
        });
      };
      if (state.status === 'done' && state.reply) return tell(state.route?.handle === 'do' ? `Agent Arena: ${state.agents.find((a) => a.id === state.reply!.by)?.label.split(' · ')[0] ?? 'the agent'} did it in your project.` : 'Agent Arena: the judge has your answer.');
      if (state.status === 'done' && state.kind === 'talk') return tell(state.outcome ? 'Agent Arena: the agents finished discussing, and the judge summed it up.' : 'Agent Arena: the agents finished discussing.');
      if (state.status !== 'done') return tell(`Agent Arena ${state.status}${state.error ? ': ' + state.error : ''}`);
      // Read now, not at the start: it can be changed while the run goes on.
      if (config.apply === 'manual' && !v && state.mode === 'solve') return tell('Agent Arena finished: the results are ready for you to pick one.');
      if (!changes) return tell('Agent Arena finished.');
      const what = this.nameOf(state, changes);
      if (config.apply !== 'auto') return tell(`Agent Arena finished and picked ${what}.`, 'Apply to my project');
      // Results are applied by themselves when the user chose so; Undo takes one out again.
      void this.apply(state, changes, false).then((ok) => {
        if (ok && state.after) {
          // The rest of what was asked for (commit it, push it) could only follow once it was in.
          tell(`Agent Arena: ${what} is in your project. Now doing the rest of what you asked for there.`);
          void this.finish(state.id);
        } else if (ok) tell(`Agent Arena finished: ${what} is in your project.`, 'Undo');
        else tell(`Agent Arena finished and picked ${what}, but it could not be applied by itself.`);
      });
    });
  }

  stop(): void {
    if (this.arena?.state.status === 'running') this.arena.stop();
  }

  private async candidateAction(action: 'diff' | 'patch' | 'testLog' | 'openCopy' | 'apply' | 'choose' | 'undo', candidateId: string): Promise<void> {
    const run = this.shown;
    const c = run?.candidates.find((x) => x.id === candidateId);
    if (!run || !c) return;
    const openFile = async (file: string | undefined, what: string): Promise<void> => {
      if (!file || !fs.existsSync(file)) {
        this.notice('error', `${what} is not on disk.`);
        return;
      }
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
    };
    switch (action) {
      case 'patch':
        await openFile(c.patchFile, 'The patch');
        return;
      case 'testLog':
        await openFile(c.test?.logFile, 'The test log');
        return;
      case 'openCopy':
        if (!fs.existsSync(c.sandbox)) {
          this.notice('error', 'That copy was deleted. The patch is still available.');
          return;
        }
        if (isShared(c.sandbox)) {
          this.notice('info', 'This agent worked in the project folder itself, so there is no copy to open. "Changes" shows everything it did.');
          return;
        }
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(c.sandbox), { forceNewWindow: true });
        return;
      case 'diff':
        await this.showDiff(c);
        return;
      case 'apply':
        await this.apply(run, c);
        return;
      case 'choose':
        await this.choose(run, c);
        return;
      case 'undo':
        await this.undo(run, c);
        return;
    }
  }

  private save(run: RunState): void {
    fs.writeFileSync(path.join(run.runDir, 'state.json'), JSON.stringify(run, null, 1));
    if (this.shown === run) this.post({ type: 'state', state: run });
  }

  /** How a result is named to the user: whose it is, never its internal id. */
  private nameOf(run: RunState, c: Candidate): string {
    return c.kind === 'merged' ? 'the combined result' : (c.by?.length ?? 0) > 1 ? `what ${together(run, c).replace(/ together$/, '')} made` : `the result of ${run.agents.find((a) => a.id === c.author)?.label ?? c.author}`;
  }

  /** The user picks the result themselves (nobody picked for them): it becomes the outcome of the run, gets its branch, and is applied. */
  private async choose(run: RunState, c: Candidate): Promise<void> {
    if (!run.verdict) {
      run.verdict = { winner: c.id, decidedBy: 'user', consensus: false, reasons: 'You picked it yourself.', risks: [], followups: [] };
      let wanted = true;
      try {
        wanted = (JSON.parse(fs.readFileSync(path.join(run.runDir, 'start.json'), 'utf8')) as StartMessage).branch !== false;
      } catch {
        // no record of how the run was started: the default applies
      }
      if (wanted && run.mode === 'solve' && c.patchFile && c.changedFiles.length && sandboxExists(c.sandbox)) {
        const asked = run.prompt.trim().split('\n')[0].trim();
        const message = (asked.length > 72 ? asked.slice(0, 69).trimEnd() + '...' : asked) || 'Agent Arena result';
        try {
          const made = await resultBranch({ workspace: run.workspace, sandbox: c.sandbox, patchFile: c.patchFile, message, name: 'arena/' + branchSlug(message, run.id) });
          if (!('skipped' in made)) run.branch = made;
        } catch {
          // the result can still be applied; the branch is an extra
        }
      }
      this.save(run);
    }
    await this.apply(run, c);
  }

  /** Take an applied result out of the project again. */
  private async undo(run: RunState, c: Candidate): Promise<void> {
    if (run.applied !== c.id || !c.patchFile) return;
    const r = await applyToWorkspace(run.workspace, c.patchFile, true);
    if (!r.ok) {
      this.notice('error', `Could not take ${this.nameOf(run, c)} out again: ${r.error}`);
      return;
    }
    run.applied = undefined;
    this.save(run);
    this.notice('info', `Taken out of your project again: ${r.how}.`);
  }

  private async showDiff(c: Candidate): Promise<void> {
    if (!c.changedFiles.length) {
      this.notice('info', `${c.id} changed no files.`);
      return;
    }
    if (!c.commit || !sandboxExists(c.sandbox)) {
      // The copy is gone; the patch file is the record.
      if (c.patchFile) await vscode.window.showTextDocument(vscode.Uri.file(c.patchFile));
      return;
    }
    const all = '$(diff-multiple) All changes';
    const pick =
      c.changedFiles.length === 1
        ? c.changedFiles[0]
        : await vscode.window.showQuickPick([all, ...c.changedFiles], { placeHolder: `${c.id}: ${c.changedFiles.length} changed files` });
    if (!pick) return;
    const pair = (file: string): [vscode.Uri, vscode.Uri, vscode.Uri] => [
      vscode.Uri.file(path.join(c.sandbox, file)),
      snapshotUri(c.sandbox, file, undefined, 'base'),
      snapshotUri(c.sandbox, file, c.commit, c.id),
    ];
    if (pick === all) {
      await vscode.commands.executeCommand('vscode.changes', `${c.id}: changes against the base`, c.changedFiles.map(pair));
      return;
    }
    const [, left, right] = pair(pick);
    await vscode.commands.executeCommand('vscode.diff', left, right, `${pick} (base ↔ ${c.id})`, { preview: true });
  }

  /** Put a result into the project. `ask`: confirm first; false when the user already said so (auto mode, or a button that says Apply). */
  private async apply(run: RunState, c: Candidate, ask = true): Promise<boolean> {
    if (!c.patchFile || !c.changedFiles.length) {
      if (ask) this.notice('info', 'This result changes no files, so there is nothing to apply.');
      return false;
    }
    if (run.applied && run.applied !== c.id) {
      this.notice('error', 'Another result of this run is already in your project. Undo that one first.');
      return false;
    }
    if (run.applied === c.id) return true;
    if (ask) {
      const ok = await vscode.window.showWarningMessage(
        `Apply ${this.nameOf(run, c)} to your project?`,
        {
          modal: true,
          detail: `${c.changedFiles.length} file(s), +${c.insertions} -${c.deletions}, will be changed in ${run.workspace}. Nothing is committed, and Undo takes it out again.`,
        },
        'Apply',
      );
      if (ok !== 'Apply') return false;
    }
    const r = await applyToWorkspace(run.workspace, c.patchFile);
    if (!r.ok) {
      this.notice('error', `Could not apply ${this.nameOf(run, c)}: ${r.error}`);
      return false;
    }
    run.applied = c.id;
    this.save(run);
    this.notice('info', `Applied to your project: ${r.how}.`);
    return true;
  }

  async initConfig(): Promise<void> {
    const ws = this.workspace();
    if (!ws) {
      void vscode.window.showWarningMessage('Agent Arena: open a folder first.');
      return;
    }
    const file = path.join(ws, CONFIG_FILE);
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(SAMPLE_CONFIG, null, 2) + '\n');
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }

  async deleteRun(run: RunState): Promise<void> {
    if (this.hub.running().some((a) => a.state.id === run.id)) {
      void vscode.window.showWarningMessage('Agent Arena: stop the run before deleting it.');
      return;
    }
    await removeSandboxes(run.sandboxRoot);
    await fs.promises.rm(run.runDir, { recursive: true, force: true });
    for (const t of this.hub.tabs) t.dropped(run.id);
    this.dropped(run.id);
    this.tree.refresh();
  }

  /**
   * The settings that can change at any time, as they stand for a run: what it was started with and
   * changed since. For a run that is going, what it goes by now.
   */
  private optionsOf(run: RunState): LiveOptions {
    const live = this.hub.running().find((a) => a.state.id === run.id);
    let how: Partial<StartMessage> = {};
    try {
      how = JSON.parse(fs.readFileSync(path.join(run.runDir, 'start.json'), 'utf8')) as StartMessage;
    } catch {
      // an older run: the project's settings
    }
    const c: LiveOptions = live?.options() ?? this.config().config ?? DEFAULT_CONFIG;
    const pick = <K extends keyof LiveOptions>(k: K): LiveOptions[K] => (live ? c[k] : (how[k as keyof StartMessage] as LiveOptions[K]) ?? c[k]);
    return { ask: pick('ask'), discussion: pick('discussion'), watch: pick('watch'), grace: pick('grace'), peerVote: pick('peerVote'), subagents: pick('subagents'), liveTalk: pick('liveTalk'), minds: pick('minds'), apply: pick('apply'), writeup: pick('writeup'), branch: pick('branch'), access: live ? c.access : how.access ?? 'full' };
  }

  /**
   * Another model for a seat while its run goes on. The run uses it from the seat's next step, and the
   * run's record keeps it, so the next message in the conversation starts on it too.
   */
  private async setModel(id: string, agentId: string, model: string, effort: string, tool?: string): Promise<void> {
    const arena = this.hub.running().find((a) => a.state.id === id);
    const seat = arena?.state.agents.find((a) => a.id === agentId);
    if (!arena || !seat) return this.notice('error', 'This run is over: pick the model for the next message under the box.');
    const had = seat.provider;
    const { providers, configured } = this.providers(await this.detected(), this.config().config ?? DEFAULT_CONFIG);
    const p = providers.find((x) => x.id === (tool || had));
    const known = p?.models.find((x) => x.id === model);
    if (!p || (model !== 'auto' && !known) || known?.unusable) return this.notice('error', 'That model cannot be used here.');
    const efforts = known?.efforts ?? p.efforts;
    if (effort && (model === 'auto' || !efforts.includes(effort))) effort = '';
    const name = [p.label.replace(/ (Code|CLI|Agent)$/, ''), model === 'auto' ? 'Auto' : model ? known!.label : '', effort].filter(Boolean).join(' · ');
    const label = seat.role === 'judge' ? `Judge (${name})` : name;
    // Another tool in the seat: built as a seat of that tool would be at the start, then put in this one.
    let other: AgentConfig | undefined;
    if (p.id !== had) {
      const entry: RosterEntry = { provider: p.id, model, effort };
      const own = configured.get(p.id);
      other = own
        ? { ...own, model: model || own.model, effort: model === 'auto' ? undefined : effort || own.effort, tiers: model === 'auto' ? p.tiers ?? own.tiers : own.tiers ?? p.tiers }
        : agentFor(p, entry, new Set(), seat.role === 'judge' ? 'judge' : 'agent');
    }
    const why = arena.setModel(agentId, model, effort, label, other);
    if (why) return this.notice('error', why);
    // The run's record, so a follow-up starts on the new model: seats are recorded in the order they run in.
    const entry: RosterEntry = { provider: p.id, model, effort, seat: seat.role === 'judge' ? undefined : agentId };
    const at = arena.state.agents.filter((a) => a.role === 'contestant').findIndex((a) => a.id === agentId);
    const put = (how: { agents: RosterEntry[]; judge: RosterEntry | null }): boolean => {
      if (seat.role === 'judge') {
        if (!how.judge || how.judge.provider !== had) return false;
        how.judge = entry;
        return true;
      }
      if (at < 0 || how.agents[at]?.provider !== had) return false;
      how.agents[at] = entry;
      return true;
    };
    const file = path.join(arena.state.runDir, 'start.json');
    try {
      const how = JSON.parse(fs.readFileSync(file, 'utf8')) as StartMessage;
      if (put(how)) fs.writeFileSync(file, JSON.stringify(how));
    } catch {
      // an older run with no record of how it started
    }
    const roster = this.context.workspaceState.get<{ agents: RosterEntry[]; judge: RosterEntry | null }>(ROSTER_KEY);
    if (roster && put(roster)) await this.context.workspaceState.update(ROSTER_KEY, roster);
  }

  /** Settings changed from under a run: the run takes them if it is going, and a follow-up from it starts with them. */
  private setOptions(id: string, raw: LiveOptions): void {
    const run = this.listRuns().find((r) => r.id === id);
    if (!run) return;
    const o: LiveOptions = {};
    if (raw.ask === 'never' || raw.ask === 'start' || raw.ask === 'always') o.ask = raw.ask;
    if (raw.discussion === 'unlimited' || (typeof raw.discussion === 'number' && Number.isInteger(raw.discussion) && raw.discussion >= 0 && raw.discussion <= 100)) o.discussion = raw.discussion;
    if (raw.watch === 'off' || raw.watch === 'peers') o.watch = raw.watch;
    if (typeof raw.grace === 'number' && raw.grace >= 0 && raw.grace <= 100) o.grace = raw.grace;
    if (raw.apply === 'auto' || raw.apply === 'approve' || raw.apply === 'manual') o.apply = raw.apply;
    for (const k of ['peerVote', 'subagents', 'liveTalk', 'minds', 'writeup', 'branch'] as const) if (typeof raw[k] === 'boolean') o[k] = raw[k];
    if (raw.access === 'full' || raw.access === 'unchecked' || raw.access === 'restricted') o.access = raw.access;
    this.hub.running().find((a) => a.state.id === id)?.setOptions(o);
    const file = path.join(run.runDir, 'start.json');
    try {
      const how = JSON.parse(fs.readFileSync(file, 'utf8')) as StartMessage;
      fs.writeFileSync(file, JSON.stringify({ ...how, ...o }));
    } catch {
      // an older run with no record of how it started: a follow-up from it uses the project's settings
    }
    this.post({ type: 'options', id, options: this.optionsOf(run) });
  }

  /** A whole conversation: every run of it, asked first when there is more than one. */
  async deleteConversation(runs: RunState[]): Promise<void> {
    if (runs.some((r) => this.hub.running().some((a) => a.state.id === r.id))) {
      void vscode.window.showWarningMessage('Agent Arena: stop the run before deleting its conversation.');
      return;
    }
    if (runs.length > 1) {
      const ok = await vscode.window.showWarningMessage(
        `Delete this conversation and its ${runs.length} messages?`,
        { modal: true, detail: `"${runs[0].prompt.replace(/\s+/g, ' ').slice(0, 120)}". Every run of it goes, with its copies, patches and transcripts.` },
        'Delete',
      );
      if (ok !== 'Delete') return;
    }
    for (const r of runs) await this.deleteRun(r);
  }

  /** A run was deleted: a tab showing it goes back to the start screen. */
  dropped(id: string): void {
    if (this.shown?.id !== id) return;
    this.shown = undefined;
    if (this.panel) this.sendInit();
  }

  async cleanSandboxes(): Promise<void> {
    const runs = this.listRuns().filter((r) => r.status !== 'running' && fs.existsSync(r.sandboxRoot));
    if (!runs.length) {
      void vscode.window.showInformationMessage('Agent Arena: there are no sandboxes to delete.');
      return;
    }
    const ok = await vscode.window.showWarningMessage(
      `Delete the project copies of ${runs.length} finished run(s)?`,
      { modal: true, detail: 'Patches, reports and test logs are kept, so every candidate can still be read and applied.' },
      'Delete',
    );
    if (ok !== 'Delete') return;
    for (const r of runs) await removeSandboxes(r.sandboxRoot);
    void vscode.window.showInformationMessage(`Agent Arena: deleted the copies of ${runs.length} run(s).`);
  }

  onConfigSaved(doc: vscode.TextDocument): void {
    const ws = this.workspace();
    if (ws && doc.uri.fsPath === path.join(ws, CONFIG_FILE) && this.panel) this.sendInit();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const hub = new Hub(context);
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(FILE_SCHEME, new SnapshotFiles()),
    vscode.window.registerTreeDataProvider('agentArena.runs', hub.tree),
    vscode.window.registerWebviewPanelSerializer('agentArena', { deserializeWebviewPanel: async (panel) => hub.restore(panel) }),
    vscode.commands.registerCommand('agentArena.open', () => hub.open()),
    vscode.commands.registerCommand('agentArena.newRun', () => hub.newRun()),
    vscode.commands.registerCommand('agentArena.newTab', () => hub.newTab()),
    vscode.commands.registerCommand('agentArena.stop', () => hub.stop()),
    vscode.commands.registerCommand('agentArena.initConfig', () => hub.current().initConfig()),
    vscode.commands.registerCommand('agentArena.cleanSandboxes', () => hub.current().cleanSandboxes()),
    vscode.commands.registerCommand('agentArena.refreshRuns', () => hub.tree.refresh()),
    vscode.commands.registerCommand('agentArena.openRun', (id: string) => hub.openRun(id)),
    vscode.commands.registerCommand('agentArena.deleteRun', (item: RunItem) => (item.conversation ? hub.current().deleteConversation(item.conversation) : hub.current().deleteRun(item.run))),
    vscode.workspace.onDidSaveTextDocument((doc) => hub.configSaved(doc)),
    { dispose: () => hub.stopAll() },
  );
}

export function deactivate(): void {
  killAll();
}
