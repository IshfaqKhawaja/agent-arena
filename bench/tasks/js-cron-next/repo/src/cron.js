'use strict';
const { FIELDS } = require('./fields');

/** The set of values one field allows: "*", "5", "1-5" or a list of those. */
function parseField(text, { min, max }) {
  const values = new Set();
  for (const part of text.split(',')) {
    if (part === '*') {
      for (let v = min; v <= max; v++) values.add(v);
    } else if (part.includes('-')) {
      const [a, b] = part.split('-').map(Number);
      for (let v = a; v <= b; v++) values.add(v);
    } else {
      values.add(Number(part));
    }
  }
  return values;
}

function parse(expression) {
  const parts = expression.split(' ');
  if (parts.length !== 5) throw new Error(`expected 5 fields: ${expression}`);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts.map((p, i) => parseField(p, FIELDS[i]));
  return { minute, hour, dayOfMonth, month, dayOfWeek };
}

/** The next time (a Date, UTC) after `after` that matches the cron expression. */
function next(expression, after) {
  const c = parse(expression);
  const t = new Date(after.getTime());
  t.setUTCSeconds(0, 0);
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (
      c.minute.has(t.getUTCMinutes()) &&
      c.hour.has(t.getUTCHours()) &&
      c.dayOfMonth.has(t.getUTCDate()) &&
      c.month.has(t.getUTCMonth() + 1) &&
      c.dayOfWeek.has(t.getUTCDay())
    ) {
      return t;
    }
    t.setUTCMinutes(t.getUTCMinutes() + 1);
  }
  return null;
}

module.exports = { parse, next };
