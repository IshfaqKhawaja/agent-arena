import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Limits of one model ("You've hit your Fable limit · resets Dec 21, 2:30pm (Asia/Kolkata)"),
 * remembered between runs. Without this every new run would start on that model, meet the same
 * refusal, and only then move to another one.
 */
export interface KnownLimit {
  /** The account, as the engine names it. */
  account: string;
  /** The model, lower case: `fable`. */
  name: string;
  /** Until when, in ms. */
  until: number;
  /** What the tool said. */
  said: string;
}

export function defaultLimitsFile(home = path.join(os.homedir(), '.agent-arena')): string {
  return path.join(home, 'limits.json');
}

function readAll(file: string): KnownLimit[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(list) ? (list as KnownLimit[]).filter((l) => l && typeof l.name === 'string' && typeof l.until === 'number') : [];
  } catch {
    return [];
  }
}

/** The limits of `account` that have not reset yet. */
export function knownLimits(file: string, account: string, now = Date.now()): KnownLimit[] {
  return readAll(file).filter((l) => l.account === account && l.until > now);
}

export function rememberLimit(file: string, limit: Omit<KnownLimit, 'until'> & { until?: number }, now = Date.now()): KnownLimit {
  const until = limit.until ?? resetOf(limit.said, now) ?? now + 5 * 60 * 60 * 1000;
  const entry: KnownLimit = { account: limit.account, name: limit.name, until, said: limit.said };
  const rest = readAll(file).filter((l) => l.until > now && !(l.account === entry.account && l.name === entry.name));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...rest, entry], null, 1) + '\n');
    fs.renameSync(tmp, file);
  } catch {
    /* remembered for this run only */
  }
  return entry;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** How far `timeZone` is ahead of UTC at `at`, in ms. */
function offsetOf(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(at));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second')) - Math.floor(at / 1000) * 1000;
}

/**
 * When a limit resets, from what the tool said: "resets Dec 21, 2:30pm (Asia/Kolkata)", "resets
 * 7pm (Europe/Berlin)", "resets 14:30". A time without a zone is read in this machine's zone.
 * undefined when the message names no time.
 */
export function resetOf(said: string, now = Date.now()): number | undefined {
  const m = /\bresets?\s+(?:at\s+)?(?:(?:on\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?:\s*\(([^)]+)\))?/i.exec(said);
  if (!m) return undefined;
  let hour = Number(m[3]);
  const minute = Number(m[4] ?? 0);
  const ampm = m[5]?.toLowerCase().replace(/\./g, '');
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return undefined;
  const month = m[1] ? MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) : -1;
  if (m[1] && month < 0) return undefined;
  let zone: string | undefined = m[6]?.trim();
  try {
    if (zone) new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    zone = undefined;
  }
  const at = (year: number, mon: number, day: number): number => {
    const guess = Date.UTC(year, mon, day, hour, minute);
    if (!zone) return new Date(year, mon, day, hour, minute).getTime();
    // Twice, so an hour that a clock change moves still lands right.
    const first = guess - offsetOf(zone, guess);
    return guess - offsetOf(zone, first);
  };
  const today = new Date(now);
  const year = today.getFullYear();
  let t: number;
  if (month >= 0) {
    t = at(year, month, Number(m[2]));
    if (t < now - 24 * 60 * 60 * 1000) t = at(year + 1, month, Number(m[2]));
  } else {
    // Only a time: the next time the clock shows it.
    t = at(year, today.getMonth(), today.getDate());
    for (let i = 0; t <= now && i < 3; i++) t += 24 * 60 * 60 * 1000;
  }
  // Nothing resets more than five weeks out: a reading that far is a wrong reading.
  return t > now && t < now + 35 * 24 * 60 * 60 * 1000 ? t : undefined;
}
