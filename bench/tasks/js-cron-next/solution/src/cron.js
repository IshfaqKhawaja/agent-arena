'use strict';
const { FIELDS } = require('./fields');

function bad(expression, why) {
  return new Error(`invalid cron expression "${expression}": ${why}`);
}

function value(text, field, expression) {
  if (/^\d+$/.test(text)) {
    const v = Number(text);
    if (v < field.min || v > field.max) throw bad(expression, `${text} is out of range for ${field.name}`);
    return v;
  }
  const i = field.names ? field.names.indexOf(text.toUpperCase()) : -1;
  if (i < 0) throw bad(expression, `"${text}" is not a ${field.name}`);
  return field.first + i;
}

const sunday = (d) => (d === 7 ? 0 : d);

/** One field: the plain values it allows, plus the special day items (L, d#n, dL). */
function parseField(text, field, expression) {
  const out = { values: new Set(), last: false, nth: [], lastWeekday: [] };
  for (const item of text.split(',')) {
    if (field.name === 'dayOfMonth' && /^L$/i.test(item)) {
      out.last = true;
      continue;
    }
    if (field.name === 'dayOfWeek') {
      const hash = /^([^#]+)#(\d+)$/.exec(item);
      if (hash) {
        const n = Number(hash[2]);
        if (n < 1 || n > 5) throw bad(expression, `"${item}": the week must be 1-5`);
        out.nth.push([sunday(value(hash[1], field, expression)), n]);
        continue;
      }
      const lastW = /^(\d+|[A-Za-z]{3})L$/i.exec(item);
      if (lastW) {
        out.lastWeekday.push(sunday(value(lastW[1], field, expression)));
        continue;
      }
    }
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(item);
    if (!m) throw bad(expression, `bad item "${item}" in ${field.name}`);
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1) throw bad(expression, `step must be at least 1 in ${field.name}`);
    let lo;
    let hi;
    if (m[1] === '*') {
      lo = field.min;
      hi = field.max;
    } else if (m[1].includes('-')) {
      const ends = m[1].split('-');
      if (ends.length !== 2) throw bad(expression, `bad range "${m[1]}"`);
      lo = value(ends[0], field, expression);
      hi = value(ends[1], field, expression);
      if (lo > hi) throw bad(expression, `range "${m[1]}" runs backwards`);
    } else {
      lo = value(m[1], field, expression);
      hi = m[2] === undefined ? lo : field.max;
    }
    for (let v = lo; v <= hi; v += step) out.values.add(field.name === 'dayOfWeek' ? sunday(v) : v);
  }
  return out;
}

function parse(expression) {
  if (typeof expression !== 'string') throw bad(expression, 'not a string');
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] === '') throw bad(expression, 'expected 5 fields');
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts.map((p, i) => parseField(p, FIELDS[i], expression));
  return {
    minute: minute.values,
    hour: hour.values,
    dayOfMonth,
    month: month.values,
    dayOfWeek,
    // Vixie cron: when both day fields are restricted, either one may match.
    dayOr: !parts[2].startsWith('*') && !parts[4].startsWith('*'),
  };
}

const daysIn = (y, mo) => new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();

/** d is a Date whose UTC fields hold the wall-clock date. */
function dayMatches(c, d) {
  const day = d.getUTCDate();
  const wd = d.getUTCDay();
  const dim = daysIn(d.getUTCFullYear(), d.getUTCMonth());
  const D = c.dayOfMonth;
  const W = c.dayOfWeek;
  const dom = D.values.has(day) || (D.last && day === dim);
  const dow =
    W.values.has(wd) ||
    W.nth.some(([w, n]) => w === wd && Math.ceil(day / 7) === n) ||
    W.lastWeekday.some((w) => w === wd && day + 7 > dim);
  return c.dayOr ? dom || dow : dom && dow;
}

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

function zone(tz) {
  if (tz === undefined || tz === 'UTC') return null;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  /** The zone's offset from UTC at an instant, in ms (wall clock = instant + offset). */
  const offset = (t) => {
    const p = {};
    for (const { type, value: v } of fmt.formatToParts(new Date(t))) p[type] = Number(v);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return wall - Math.floor(t / 1000) * 1000;
  };
  /** The instants at which the wall clock shows `wall`, earliest first: none in a gap, two in an overlap. */
  const instants = (wall) => {
    const out = new Set();
    for (const o of new Set([offset(wall - DAY), offset(wall), offset(wall + DAY)])) {
      if (offset(wall - o) === o) out.add(wall - o);
    }
    return [...out].sort((a, b) => a - b);
  };
  return { offset, instants };
}

/** The next time (a Date) after `after` that matches the cron expression, or null if none ever does. */
function next(expression, after, { tz } = {}) {
  const c = parse(expression);
  const z = zone(tz);
  const afterMs = after.getTime();
  // Search in wall-clock time, held in the UTC fields of a Date.
  const wallAfter = z ? afterMs + z.offset(afterMs) : afterMs;
  const limit = new Date(wallAfter);
  limit.setUTCFullYear(limit.getUTCFullYear() + 100);
  let t = Math.floor(wallAfter / MINUTE) * MINUTE + MINUTE;
  while (t <= limit.getTime()) {
    const d = new Date(t);
    const y = d.getUTCFullYear();
    const mo = d.getUTCMonth();
    const day = d.getUTCDate();
    const h = d.getUTCHours();
    if (!c.month.has(mo + 1)) t = Date.UTC(y, mo + 1, 1);
    else if (!dayMatches(c, d)) t = Date.UTC(y, mo, day + 1);
    else if (!c.hour.has(h)) t = Date.UTC(y, mo, day, h + 1);
    else if (!c.minute.has(d.getUTCMinutes())) t += MINUTE;
    else {
      if (!z) return d;
      // A wall time that does not exist never runs; one that happens twice runs at the first.
      const first = z.instants(t)[0];
      if (first !== undefined && first > afterMs) return new Date(first);
      t += MINUTE;
    }
  }
  return null;
}

module.exports = { parse, next };
