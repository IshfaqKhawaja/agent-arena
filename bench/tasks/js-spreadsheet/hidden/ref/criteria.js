'use strict';
// COUNTIF / SUMIF criteria.
const V = require('./values');

function wildcardRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '~' && i + 1 < pattern.length) re += escape(pattern[++i]);
    else if (c === '*') re += '[\\s\\S]*';
    else if (c === '?') re += '[\\s\\S]';
    else re += escape(c);
  }
  return new RegExp(`^${re}$`);
}
const escape = (c) => c.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** A predicate on cell values for a criterion value (not an error). */
function criterion(c) {
  let op = '=';
  let operand;
  if (c.t === 'text') {
    const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c.v);
    op = m[1] || '=';
    const rest = m[2];
    const n = V.parseNumberText(rest);
    const b = V.parseBoolText(rest);
    operand = n !== null ? V.num(n) : b !== null ? V.bool(b) : V.text(rest);
  } else if (c.t === 'blank') operand = V.text('');
  else operand = c;

  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const test = (d) => ({ '=': d === 0, '<>': d !== 0, '<': d < 0, '>': d > 0, '<=': d <= 0, '>=': d >= 0 }[op]);

  if (operand.t === 'number') return (v) => (v.t === 'number' ? test(cmp(v.v, operand.v)) : op === '<>');
  if (operand.t === 'boolean') return (v) => (v.t === 'boolean' ? test(cmp(+v.v, +operand.v)) : op === '<>');
  const s = operand.v;
  if (op === '=' || op === '<>') {
    const re = wildcardRegex(s.toLowerCase());
    const eq = (v) => (s === '' ? v.t === 'blank' || (v.t === 'text' && v.v === '') : v.t === 'text' && re.test(v.v.toLowerCase()));
    return (v) => (op === '=' ? eq(v) : !eq(v));
  }
  return (v) => v.t === 'text' && test(cmp(v.v.toLowerCase(), s.toLowerCase()));
}

module.exports = { criterion };
