import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { run } from './proc';
import { CLAUDE_NAMES, tiersFor, type Tiers } from './routing';
import type { AgentConfig, AgentType } from './types';

/**
 * Finds the agent tools installed on this machine: command-line agents on PATH, and the ones that
 * VS Code extensions bring with them. Each becomes a provider the user can put in a run any number
 * of times, with a different model or effort each time.
 */

export interface ModelOption {
  /** Passed to the CLI. Empty: the CLI's own default. */
  id: string;
  label: string;
  efforts?: string[];
  /** A few words shown next to the label where the model is picked. */
  note?: string;
  /** Known not to work for this account: shown, but not selectable. */
  unusable?: boolean;
  /** An earlier model: it still runs, and is listed apart from the current ones. */
  older?: boolean;
}

export interface Provider {
  id: string;
  label: string;
  type: AgentType;
  command: string;
  version: string;
  /** Where it was found: `PATH`, or the VS Code extension that carries it. */
  source: string;
  models: ModelOption[];
  /** The model to preselect. Empty: the CLI's default. */
  defaultModel: string;
  efforts: string[];
  /** false: built from the tool's documentation, never run against the real tool here. */
  verified: boolean;
  note?: string;
  /** For `custom` providers: how to call it. */
  template?: Pick<AgentConfig, 'args' | 'promptVia' | 'env'>;
  /** For `custom` providers: the flag that selects a model, if any. */
  modelFlag?: string;
  /** Set when a seat of this tool can be put on `auto`: its model for each strength. */
  tiers?: Tiers;
}

export interface UnsupportedExtension {
  id: string;
  label: string;
  reason: string;
}

export interface Detection {
  providers: Provider[];
  /** Agent extensions that are installed but cannot be driven from outside. */
  unsupported: UnsupportedExtension[];
}

export interface InstalledExtension {
  id: string;
  dir: string;
}

const SHORT = 'Read the file {promptFile} and follow the instructions in it exactly.';

interface Known {
  id: string;
  label: string;
  type: AgentType;
  bins: string[];
  /** Extension id that ships the binary, and where in it. */
  extension?: { id: string; find: (dir: string) => string | undefined };
  verified: boolean;
  template?: Provider['template'];
  modelFlag?: string;
  note?: string;
}

function firstExisting(dir: string, candidates: string[]): string | undefined {
  return candidates.map((c) => path.join(dir, c)).find((p) => fs.existsSync(p));
}

function findIn(dir: string, sub: string, name: string): string | undefined {
  const root = path.join(dir, sub);
  try {
    for (const entry of fs.readdirSync(root)) {
      const hit = firstExisting(path.join(root, entry), [name, name + '.exe']);
      if (hit) return hit;
    }
  } catch {
    /* no such folder in this version of the extension */
  }
  return firstExisting(root, [name, name + '.exe']);
}

const KNOWN: Known[] = [
  {
    id: 'claude', label: 'Claude Code', type: 'claude', bins: ['claude'], verified: true,
    extension: { id: 'anthropic.claude-code', find: (d) => firstExisting(d, ['resources/native-binary/claude', 'resources/native-binary/claude.exe']) },
  },
  {
    id: 'codex', label: 'Codex', type: 'codex', bins: ['codex'], verified: true,
    extension: { id: 'openai.chatgpt', find: (d) => findIn(d, 'bin', 'codex') },
  },
  {
    id: 'gemini', label: 'Gemini CLI', type: 'custom', bins: ['gemini'], verified: false, modelFlag: '-m',
    template: { args: ['--yolo', '-p', SHORT], promptVia: 'file' },
  },
  {
    id: 'cursor', label: 'Cursor Agent', type: 'custom', bins: ['cursor-agent'], verified: false, modelFlag: '--model',
    template: { args: ['-p', '--force', '--output-format', 'text', SHORT], promptVia: 'file' },
  },
  {
    id: 'opencode', label: 'OpenCode', type: 'custom', bins: ['opencode'], verified: false, modelFlag: '--model',
    template: { args: ['run', SHORT], promptVia: 'file' }, note: 'Models are written provider/model.',
  },
  {
    id: 'copilot', label: 'GitHub Copilot CLI', type: 'custom', bins: ['copilot'], verified: false, modelFlag: '--model',
    template: { args: ['--allow-all-tools', '-p', SHORT], promptVia: 'file' },
  },
  {
    id: 'aider', label: 'Aider', type: 'custom', bins: ['aider'], verified: false, modelFlag: '--model',
    template: { args: ['--yes-always', '--no-auto-commits', '--message-file', '{promptFile}'], promptVia: 'file' },
  },
];

/** Agent extensions with no command line: nothing outside the extension can start a task in them. */
const NOT_DRIVABLE: Record<string, string> = {
  'github.copilot-chat': 'GitHub Copilot Chat',
  'saoudrizwan.claude-dev': 'Cline',
  'rooveterinaryinc.roo-cline': 'Roo Code',
  'kilocode.kilo-code': 'Kilo Code',
  'continue.continue': 'Continue',
  'sourcegraph.cody-ai': 'Cody',
  'codeium.codeium': 'Windsurf (Codeium)',
  'augment.vscode-augment': 'Augment',
  'google.geminicodeassist': 'Gemini Code Assist',
  'amazonwebservices.amazon-q-vscode': 'Amazon Q',
};

const KNOWN_CLAUDE_MODELS: ModelOption[] = [
  { id: '', label: 'Default', note: 'your Claude Code setting' },
  { id: 'fable', label: CLAUDE_NAMES.fable, note: 'most capable' },
  { id: 'opus', label: CLAUDE_NAMES.opus },
  { id: 'sonnet', label: CLAUDE_NAMES.sonnet, note: 'balanced' },
  { id: 'haiku', label: CLAUDE_NAMES.haiku, note: 'fastest, cheapest' },
];
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** One model as Claude Code describes it when it is asked what it offers. */
interface ClaudeOffer {
  value?: unknown;
  displayName?: unknown;
  description?: unknown;
  /** An older model: Claude Code keeps it at the end of its own list. */
  overflow?: unknown;
  supportsEffort?: unknown;
  supportedEffortLevels?: unknown;
}

/**
 * The models this Claude Code offers this account, asked of it directly: the first message of its
 * stream protocol is answered with them, at once and without using a model. So a new model is here
 * the day Claude Code has it. undefined when it does not answer (an old version, or no login).
 */
async function claudeOffers(command: string, useKey: boolean): Promise<ClaudeOffer[] | undefined> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!useKey) delete env.ANTHROPIC_API_KEY;
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];
  let offers: ClaudeOffer[] | undefined;
  const got = new AbortController();
  await run(command, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], {
    env, cwd: os.tmpdir(), timeoutMs: 10000, signal: got.signal,
    input: JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }) + '\n',
    stdin: () => undefined,
    onStdout: (line) => {
      if (!line.includes('"control_response"')) return;
      try {
        const list = (JSON.parse(line) as { response?: { response?: { models?: unknown } } }).response?.response?.models;
        if (Array.isArray(list)) offers = list as ClaudeOffer[];
      } catch {
        /* not the answer */
      }
      got.abort();
    },
  });
  return offers?.length ? offers : undefined;
}

/** "Opus 5.6 · For complex work" is a name and a few words about it. */
function nameAndNote(o: ClaudeOffer): { name: string; note: string } {
  const text = typeof o.description === 'string' ? o.description : '';
  const shown = typeof o.displayName === 'string' ? o.displayName : '';
  const [first, ...rest] = text.split(' · ');
  const named = /^[A-Z][A-Za-z]* \d+(?:\.\d+)*(?: |$)/;
  // The family entries are shown as "Opus"; which Opus it is stands in the description.
  const name = named.test(shown) ? shown : named.test(first) ? first : shown || first;
  const note = named.test(first) ? rest.join(' · ') : text;
  return { name: name.trim(), note: note.trim() };
}

/** A tool's own words about a model, as a note beside its name: "Our most capable model." reads "most capable model". */
function aside(text: string): string | undefined {
  const t = text.trim().replace(/^Our /, '').replace(/\.$/, '');
  return t ? t[0].toLowerCase() + t.slice(1) : undefined;
}

/** Read Claude Code's answer into the models to pick from, and note what each family name runs now. */
export function readClaudeOffers(offers: ClaudeOffer[], set?: string): ModelOption[] {
  const out: ModelOption[] = [];
  for (const o of offers) {
    if (typeof o.value !== 'string' || !o.value) continue;
    const { name, note } = nameAndNote(o);
    const levels = Array.isArray(o.supportedEffortLevels) ? o.supportedEffortLevels.filter((e): e is string => typeof e === 'string') : undefined;
    const efforts = o.supportsEffort === false ? [] : levels;
    if (o.value === 'default') {
      out.unshift({ id: '', label: 'Default', note: set ? `your Claude Code setting, ${CLAUDE_NAMES[set] ?? set}` : name && name !== 'Default (recommended)' ? `Claude Code's choice, ${name}` : undefined, efforts });
      continue;
    }
    if (o.value in CLAUDE_NAMES && /\d/.test(name)) CLAUDE_NAMES[o.value] = name;
    out.push({ id: o.value, label: name || o.value, note: o.overflow === true ? undefined : aside(note), efforts, older: o.overflow === true || undefined });
  }
  // The note on Default was written before the family names were read: say it with what they run now.
  if (set && out[0]?.id === '') out[0].note = `your Claude Code setting, ${CLAUDE_NAMES[set] ?? out.find((m) => m.id === set)?.label ?? set}`;
  return out;
}

/** Claude's models, Default naming the model set in Claude Code's own settings. */
async function claudeModels(command: string): Promise<ModelOption[]> {
  let set: string | undefined;
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const m = (JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as { model?: unknown }).model;
    if (typeof m === 'string' && m) set = m;
  } catch {
    set = undefined;
  }
  // An API key set on the machine hides what the claude.ai login offers (older models too), so the
  // login is asked beside it, and the longer list is shown: a model the paying one lacks has a stand-in.
  const lists = await Promise.all((process.env.ANTHROPIC_API_KEY ? [false, true] : [false]).map((k) => claudeOffers(command, k).catch(() => undefined)));
  const offers = lists.filter((l): l is ClaudeOffer[] => l !== undefined).sort((a, b) => b.length - a.length)[0];
  const live = offers && readClaudeOffers(offers, set);
  if (live && live.length > 1) return live[0].id === '' ? live : [{ id: '', label: 'Default' }, ...live];
  return KNOWN_CLAUDE_MODELS.map((m) => (m.id === '' && set ? { ...m, note: `your Claude Code setting, ${CLAUDE_NAMES[set] ?? set}` } : m));
}

/** VS Code started from the desktop often lacks the shell's PATH, so the usual install folders are searched too. */
function searchDirs(): string[] {
  const home = os.homedir();
  const extra = [
    path.join(home, '.local', 'bin'), path.join(home, 'bin'), path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'), path.join(home, '.cargo', 'bin'), path.join(home, '.volta', 'bin'),
    '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin',
  ];
  const fromPath = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return [...new Set([...fromPath, ...extra])];
}

function onPath(bin: string): string | undefined {
  const names = process.platform === 'win32' ? [bin + '.exe', bin + '.cmd', bin] : [bin];
  for (const dir of searchDirs()) {
    for (const name of names) {
      const p = path.join(dir, name);
      try {
        if (fs.statSync(p).isFile()) {
          fs.accessSync(p, fs.constants.X_OK);
          return p;
        }
      } catch {
        /* not here */
      }
    }
  }
  return undefined;
}

/** A real install answers `--version` with a version number. Placeholder launchers do not. */
async function versionOf(command: string): Promise<string | undefined> {
  const r = await run(command, ['--version'], { timeoutMs: 15000 });
  if (r.error || r.code !== 0) return undefined;
  const m = /\d+\.\d+(\.\d+)?/.exec(`${r.stdout}\n${r.stderr}`);
  return m ? m[0] : undefined;
}

/** The newest installed copy of an extension (several versions can sit side by side). */
function extensionDir(extensions: InstalledExtension[], id: string): string | undefined {
  return extensions
    .filter((e) => e.id.toLowerCase() === id)
    .map((e) => e.dir)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
}

/** Extensions on disk, for use outside VS Code. */
export function scanExtensionFolders(): InstalledExtension[] {
  const out: InstalledExtension[] = [];
  for (const root of ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscode-server'].map((d) => path.join(os.homedir(), d, 'extensions'))) {
    try {
      for (const name of fs.readdirSync(root)) {
        const m = /^([a-z0-9-]+\.[a-z0-9-]+)-\d/i.exec(name);
        if (m) out.push({ id: m[1].toLowerCase(), dir: path.join(root, name) });
      }
    } catch {
      /* editor not installed */
    }
  }
  return out;
}

async function codexModels(command: string): Promise<{ models: ModelOption[]; defaultModel: string; note?: string }> {
  const models: ModelOption[] = [{ id: '', label: 'Default', note: 'your Codex setting' }];
  let defaultModel = '';
  let note: string | undefined;
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  // The catalog as this Codex sees it for this account. An older Codex has no `debug models`: the
  // catalog it last fetched is in its cache.
  let list: Record<string, unknown>[] = [];
  const r = await run(command, ['debug', 'models'], { timeoutMs: 20000, maxBuffer: 16 * 1024 * 1024 });
  const read = (text: string): Record<string, unknown>[] => {
    const data = JSON.parse(text) as { models?: unknown[] } | unknown[];
    return (Array.isArray(data) ? data : (data.models ?? [])) as Record<string, unknown>[];
  };
  try {
    if (r.code === 0) list = read(r.stdout);
  } catch {
    list = [];
  }
  if (!list.length) {
    try {
      list = read(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
    } catch {
      list = [];
    }
  }
  try {
    const slugs = new Set<string>();
    const listed: ModelOption[] = [];
    const more: ModelOption[] = [];
    const sorted = [...list].sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0));
    for (const m of sorted) {
      const slug = typeof m.slug === 'string' ? m.slug : undefined;
      if (!slug) continue;
      slugs.add(slug);
      // Codex's own helpers (the reviewer that approves commands): not a model to work with.
      if (/^codex-auto-/.test(slug)) continue;
      const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
      const efforts = levels
        .map((l) => (typeof l === 'string' ? l : (l as { effort?: string }).effort))
        .filter((e): e is string => typeof e === 'string');
      const label = typeof m.display_name === 'string' ? m.display_name : slug;
      if (m.visibility === 'list') listed.push({ id: slug, label, efforts, note: typeof m.description === 'string' ? aside(m.description) : undefined });
      // Codex leaves these out of its own picker (older or preview models), yet runs them when named.
      else if (m.supported_in_api !== false) more.push({ id: slug, label, efforts, note: 'not in Codex\'s own list', older: true });
    }
    models.push(...listed, ...more);
    // A default the account cannot use fails every non-interactive run: preselect one that is offered.
    let configured: string | undefined;
    try {
      configured = /^model\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'))?.[1];
    } catch {
      configured = undefined;
    }
    if (configured && slugs.size && !slugs.has(configured) && models.length > 1) {
      models[0] = { id: '', label: 'Default', note: `your Codex setting, ${configured}, does not work with this account`, unusable: true };
      defaultModel = models[1].id;
      note = `The default model in the Codex config (${configured}) is not in this account's model list, so ${models[1].label} is preselected.`;
    } else if (configured) {
      models[0] = { id: '', label: 'Default', note: `your Codex setting, ${configured}` };
    }
  } catch {
    /* an unreadable catalog leaves the default only */
  }
  return { models, defaultModel, note };
}

export async function detect(extensions: InstalledExtension[] = scanExtensionFolders()): Promise<Detection> {
  const found = await Promise.all(
    KNOWN.map(async (k): Promise<Provider | undefined> => {
      const candidates: { command: string; source: string }[] = [];
      for (const bin of k.bins) {
        const p = onPath(bin);
        if (p) candidates.push({ command: p, source: 'PATH' });
      }
      const dir = k.extension && extensionDir(extensions, k.extension.id);
      const bundled = dir && k.extension?.find(dir);
      if (bundled) candidates.push({ command: bundled, source: `VS Code extension ${k.extension!.id}` });
      // The newest copy wins: an old command on the PATH next to a current one bundled with the
      // editor's extension would offer only the models of its day.
      const working: { command: string; source: string; version: string }[] = [];
      for (const c of candidates) {
        const version = await versionOf(c.command);
        if (version) working.push({ ...c, version });
      }
      const newer = (a: string, b: string): number => b.localeCompare(a, undefined, { numeric: true });
      working.sort((a, b) => newer(a.version, b.version));
      for (const c of working.slice(0, 1)) {
        const version = c.version;
        const passed = working.find((w) => w.source === 'PATH' && w.command !== c.command && newer(w.version, version) > 0);
        const base: Provider = {
          id: k.id, label: k.label, type: k.type, command: c.command, version, source: c.source,
          models: [{ id: '', label: 'Default' }], defaultModel: '', efforts: [], verified: k.verified,
          note: passed ? [k.note, `Using the copy bundled with the VS Code extension (${version}): the ${path.basename(passed.command)} on your PATH is older (${passed.version}).`].filter(Boolean).join(' ') : k.note,
          template: k.template, modelFlag: k.modelFlag,
        };
        if (k.type === 'claude') {
          const models = await claudeModels(c.command);
          return { ...base, models, efforts: CLAUDE_EFFORTS, tiers: tiersFor('claude', '', [], undefined, models) };
        }
        if (k.type === 'codex') {
          const m = await codexModels(c.command);
          const efforts = [...new Set(m.models.flatMap((x) => x.efforts ?? []))];
          // Auto varies the effort of the model a plain Codex seat would use.
          const own = m.models.find((x) => x.id === m.defaultModel)?.efforts ?? efforts;
          const name = m.models.find((x) => x.id === m.defaultModel && x.id)?.label;
          return { ...base, models: m.models, defaultModel: m.defaultModel, efforts, note: [base.note, m.note].filter(Boolean).join(' ') || undefined, tiers: tiersFor('codex', m.defaultModel, own, name) };
        }
        return base;
      }
      return undefined;
    }),
  );
  const unsupported: UnsupportedExtension[] = [];
  const seen = new Set<string>();
  for (const e of extensions) {
    const label = NOT_DRIVABLE[e.id.toLowerCase()];
    if (label && !seen.has(label)) {
      seen.add(label);
      unsupported.push({ id: e.id, label, reason: 'It has no command line, so nothing outside the extension can give it a task.' });
    }
  }
  return { providers: found.filter((p): p is Provider => p !== undefined), unsupported };
}

export interface RosterEntry {
  provider: string;
  model: string;
  effort: string;
  /** The id the seat had: kept when its model was changed during a run, so its work and session carry on. */
  seat?: string;
}

/** Turn "this provider, this model, this effort" into a runnable agent. Ids are unique within `taken`. */
export function agentFor(p: Provider, entry: RosterEntry, taken: Set<string>, role: 'agent' | 'judge' = 'agent'): AgentConfig {
  const auto = entry.model === 'auto' && p.tiers !== undefined;
  // `auto` on a tool that has no strengths to choose from is the tool's default model.
  if (entry.model === 'auto' && !auto) entry = { ...entry, model: p.defaultModel };
  if (auto) entry = { ...entry, effort: '' };
  // A choice known not to work here (a default the account cannot use) becomes the one that does.
  if (!auto && p.models.find((m) => m.id === entry.model)?.unusable && p.defaultModel !== entry.model) entry = { ...entry, model: p.defaultModel, effort: '' };
  const modelLabel = auto ? 'Auto' : (p.models.find((m) => m.id === entry.model)?.label ?? entry.model);
  const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const stem = role === 'judge' ? 'judge' : [p.id, slug(entry.model), entry.effort].filter(Boolean).join('-').slice(0, 28) || p.id;
  let id = entry.seat && role === 'agent' && !taken.has(entry.seat) ? entry.seat : stem;
  for (let n = 2; taken.has(id); n++) id = `${stem}-${n}`;
  taken.add(id);
  const label = [p.label.replace(/ (Code|CLI|Agent)$/, ''), entry.model ? modelLabel : '', entry.effort].filter(Boolean).join(' · ');
  const agent: AgentConfig = {
    id, type: p.type, provider: p.id, label: role === 'judge' ? `Judge (${label})` : label, command: p.command,
    model: entry.model || undefined, effort: entry.effort || undefined,
  };
  // On auto these are the seat's models; with a fixed model, what it falls back to if that one is refused.
  if (p.tiers) agent.tiers = p.tiers;
  if (p.type === 'custom') {
    const args = [...(p.template?.args ?? [])];
    if (entry.model && p.modelFlag) args.unshift(p.modelFlag, entry.model);
    // `opencode run`, `aider ...`: a leading sub-command must stay first.
    if (entry.model && p.modelFlag && p.template?.args?.[0] === 'run') {
      args.splice(0, 3, 'run', p.modelFlag, entry.model);
    }
    agent.args = args;
    agent.promptVia = p.template?.promptVia;
    agent.env = p.template?.env;
  }
  return agent;
}

/** One agent per tool found, on auto where the tool can choose a model per step; the first one also judges. */
export function autoRoster(d: Detection): { agents: RosterEntry[]; judge: RosterEntry | null } {
  const usable = d.providers.filter((p) => p.verified);
  const pick = usable.length ? usable : d.providers;
  // Each agent as you run it yourself: the model and effort set in the tool. The judge, which is
  // Agent Arena's own, picks a model for each of its steps.
  const agents = pick.map((p) => ({ provider: p.id, model: p.defaultModel, effort: '' }));
  const first = pick[0];
  return { agents, judge: first ? { provider: first.id, model: first.tiers ? 'auto' : first.defaultModel, effort: '' } : null };
}
