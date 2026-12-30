import type { AgentConfig, AgentType, Job, ModelChoice, Tier } from './types';

/**
 * Which model does which step. A seat set to `auto` does not keep one model for the whole run: every
 * step names the strength it needs, and the seat's tool supplies its model of that strength.
 */

export const TIERS: Tier[] = ['strong', 'balanced', 'cheap'];
export const JOBS: Job[] = ['ask', 'propose', 'watch', 'review', 'plan', 'merge', 'vote', 'judge', 'writeup'];

/** What each step is, for people. */
export const JOB_LABEL: Record<Job, string> = {
  ask: 'Deciding what to ask you',
  propose: 'Researching and solving',
  watch: 'Looking at what the others are doing',
  review: 'Reviewing the others',
  plan: 'Deciding whether to merge, and who does it',
  merge: 'Writing the common solution',
  vote: 'Voting on it',
  judge: 'Judging',
  writeup: 'Commit message and PR text',
};

/** Thinking and building get the strong model, reading and checking the middle one, clerical work the cheapest. */
export const DEFAULT_ROUTING: Record<Job, Tier> = {
  ask: 'balanced',
  propose: 'strong',
  watch: 'cheap',
  review: 'balanced',
  plan: 'balanced',
  merge: 'strong',
  vote: 'balanced',
  judge: 'strong',
  writeup: 'cheap',
};

export type Tiers = Partial<Record<Tier, ModelChoice>>;

/**
 * Claude Code takes a family name and runs that family's newest model. What each family name runs
 * is asked of Claude Code itself (`detect`), which writes it here; these are only the names used
 * until it has answered, or when it cannot.
 */
export const CLAUDE_NAMES: Record<string, string> = {
  fable: 'Fable 5.2',
  opus: 'Opus 5.6',
  sonnet: 'Sonnet 5.6',
  haiku: 'Haiku 5.5',
};

/** A model as its tool offers it. */
export interface Offered {
  id: string;
  label: string;
  note?: string;
  efforts?: string[];
  older?: boolean;
}

const familyOf = (m: Offered): string => (m.id in CLAUDE_NAMES ? m.id : m.label.split(' ')[0].toLowerCase());

/**
 * Claude's models by strength, from what Claude Code offers now. Family names follow the newest model
 * of the family by themselves. A family that is new here takes the strong place when Claude Code says
 * it is the one for the hardest work; one this account does not have gives its place to the next.
 */
function claudeTiers(offered: Offered[] = []): Tiers {
  const now = offered.filter((m) => m.id && !m.older);
  const has = (family: string): boolean => !now.length || now.some((m) => familyOf(m) === family);
  const of = (family: string, effort: string): ModelChoice => ({ model: family, effort, label: CLAUDE_NAMES[family] });
  const top = now.find((m) => !(familyOf(m) in CLAUDE_NAMES) && /tough|hardest|most (?:capable|powerful|intelligent|advanced)/i.test(m.note ?? ''));
  return {
    strong: top ? { model: top.id, effort: !top.efforts || top.efforts.includes('high') ? 'high' : undefined, label: top.label } : of(has('fable') ? 'fable' : 'opus', 'high'),
    balanced: of(has('sonnet') ? 'sonnet' : 'opus', 'medium'),
    cheap: of(has('haiku') ? 'haiku' : has('sonnet') ? 'sonnet' : 'opus', 'low'),
  };
}

/**
 * A tool's model for each strength.
 * Claude Code: its three model families. Codex: one model at three reasoning efforts, because its
 * catalog does not say which of several models is the stronger or the cheaper one.
 */
export function tiersFor(type: AgentType, model = '', efforts: string[] = [], label?: string, offered?: Offered[]): Tiers | undefined {
  if (type === 'claude') return claudeTiers(offered);
  if (type === 'codex') {
    const has = (e: string): boolean => !efforts.length || efforts.includes(e);
    if (!has('high') || !has('low')) return undefined;
    return {
      strong: { model, effort: 'high', label },
      balanced: { model, effort: has('medium') ? 'medium' : 'high', label },
      cheap: { model, effort: 'low', label },
    };
  }
  return undefined;
}

export function isAuto(a: AgentConfig): boolean {
  return a.model === 'auto' && a.tiers !== undefined && TIERS.some((t) => a.tiers![t]);
}

export function sameChoice(a: ModelChoice, b: ModelChoice): boolean {
  return a.model === b.model && (a.effort ?? '') === (b.effort ?? '');
}

/** `Fable 5.2 · high`, `default model · low`. */
export function describeChoice(c: ModelChoice): string {
  return [c.label || CLAUDE_NAMES[c.model] || c.model || 'default model', c.effort].filter(Boolean).join(' · ');
}

/**
 * The model a seat uses for a step: the strength the step asks for, else the nearest one the seat
 * has, cheaper before stronger. `refused` holds models the account turned down during this run.
 * undefined: the seat is not on auto and keeps its own model.
 */
export function chooseFor(a: AgentConfig, job: Job, routing: Record<Job, Tier>, refused: ModelChoice[] = []): { tier: Tier; choice: ModelChoice } | undefined {
  if (!isAuto(a)) return undefined;
  return nearest(a, job, routing, refused);
}

/**
 * For a seat with a fixed model that the account refuses: the nearest model of the same tool that
 * is not refused. The seat keeps the effort it was given.
 */
export function fallbackFor(a: AgentConfig, job: Job, routing: Record<Job, Tier>, refused: ModelChoice[]): { tier: Tier; choice: ModelChoice } | undefined {
  if (isAuto(a) || !a.tiers) return undefined;
  const found = nearest(a, job, routing, refused);
  return found && a.effort ? { tier: found.tier, choice: { ...found.choice, effort: a.effort } } : found;
}

/**
 * The model that stands in for one the account refuses, before a weaker strength is taken: a seat
 * whose strong model is Fable gets Opus while Fable is at its limit, not Sonnet.
 */
const standIn = (model: string, tier: Tier): ModelChoice | undefined =>
  (tier === 'strong' && !['opus', 'sonnet', 'haiku'].includes(model) ? { model: 'opus', label: CLAUDE_NAMES.opus } : undefined);

function nearest(a: AgentConfig, job: Job, routing: Record<Job, Tier>, refused: ModelChoice[]): { tier: Tier; choice: ModelChoice } | undefined {
  const want = TIERS.indexOf(routing[job] ?? DEFAULT_ROUTING[job]);
  const order = [...TIERS.slice(want), ...TIERS.slice(0, want).reverse()];
  const free = (c: ModelChoice): boolean => !refused.some((r) => r.model === c.model);
  for (const tier of order) {
    const choice = a.tiers![tier];
    if (!choice) continue;
    if (free(choice)) return { tier, choice };
    const stand = standIn(choice.model, tier);
    if (a.type === 'claude' && stand && free(stand)) return { tier, choice: { ...stand, effort: choice.effort } };
  }
  return undefined;
}

/**
 * A failure that means "the account has used up what its plan allows for now": Claude's "You've hit
 * your 5-hour limit", Codex's "You've hit your usage limit" and "Your workspace is out of credits".
 * Asking again gets the same answer until the limit resets or somebody pays. A rate limit is not this: it passes in seconds.
 */
export function limitReached(error: string): boolean {
  return /\b(?:hit|reached|exceeded) your (?:(?!rate\b|context\b|token\b)[\w-]+ ){0,2}limit\b|\busage limit (?:reached|exceeded)\b|\byour (?:workspace|account|organization|plan) is out of credits\b|^\W*you(?:'|’)?re out of credits\b|\b(?:hit|reached|exceeded) your spend cap\b/i.test(error);
}

/**
 * For a usage limit that is one model's ("You've hit your Fable limit ... Switch to another model"):
 * the name of that model, lower case. undefined: the limit is the account's, for every model.
 * `using` is the model the step ran on, named when the message names no model but says to switch.
 */
export function modelLimit(error: string, using?: ModelChoice): string | undefined {
  if (!limitReached(error)) return undefined;
  const named = /\b(?:hit|reached|exceeded) your ((?:[\w.-]+ ){0,2}?)limit\b/i.exec(error)?.[1].trim().toLowerCase() ?? '';
  const known = [...Object.keys(CLAUDE_NAMES), ...Object.values(CLAUDE_NAMES).map((n) => n.toLowerCase())];
  const mine = using ? [using.model, using.label ?? '', CLAUDE_NAMES[using.model] ?? ''].map((x) => x.toLowerCase()).filter(Boolean) : [];
  if (named && (known.some((k) => k === named || k.startsWith(named + ' ')) || mine.some((m) => m.includes(named)))) return named.split(' ')[0];
  if (/switch to another model/i.test(error) && using?.model) return using.model.toLowerCase();
  return undefined;
}

/** Whether a model is the one a limit names. */
export function limitNames(name: string, c: ModelChoice): boolean {
  return [c.model, c.label ?? '', CLAUDE_NAMES[c.model] ?? ''].some((x) => x && x.toLowerCase().includes(name));
}

/** A failure that means "this account cannot use this model", as opposed to the work going wrong. */
export function modelRefused(error: string): boolean {
  return /model/i.test(error) && /(not (found|supported|available|allowed|exist)|does not exist|invalid|unknown|no access|not have access|unsupported|permission)/i.test(error);
}
