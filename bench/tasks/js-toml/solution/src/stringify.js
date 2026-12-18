'use strict';

// Writes a table as TOML text in the standard layout (rules 41-50).

const DATE_TYPES = new Set(['offset-datetime', 'local-datetime', 'local-date', 'local-time']);
const MAX_INT = 2n ** 63n - 1n;
const MIN_INT = -(2n ** 63n);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const isPlain = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const isDateValue = (v) =>
  isPlain(v) && Object.keys(v).length === 2 && hasOwn(v, 'type') && hasOwn(v, 'value') && DATE_TYPES.has(v.type) && typeof v.value === 'string';
const isTable = (v) => isPlain(v) && !isDateValue(v);
const isArrayOfTables = (v) => Array.isArray(v) && v.length > 0 && v.every(isTable);

function checkSurrogates(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) throw new TypeError('a string with an unpaired surrogate');
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new TypeError('a string with an unpaired surrogate');
  }
}

const CONTROL_BUT_TAB = /[\u0000-\u0008\u000a-\u001f\u007f]/;
const ESC = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r' };

function formatString(s) {
  checkSurrogates(s);
  if (/["\\]/.test(s) && !s.includes("'") && !CONTROL_BUT_TAB.test(s)) return `'${s}'`;
  let out = '"';
  for (const ch of s) {
    if (hasOwn(ESC, ch)) out += ESC[ch];
    else if (CONTROL_BUT_TAB.test(ch)) out += '\\u' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

const formatKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : formatString(k));

function formatNumber(n) {
  if (Number.isNaN(n)) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Object.is(n, -0)) return '-0.0';
  if (Number.isInteger(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return String(n);
  const s = String(n);
  return /[.e]/.test(s) ? s : `${s}.0`;
}

function inline(v) {
  if (typeof v === 'string') return formatString(v);
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'bigint') {
    if (v > MAX_INT || v < MIN_INT) throw new TypeError('integer out of range');
    return String(v);
  }
  if (Array.isArray(v)) return `[${v.map(inline).join(', ')}]`;
  if (isDateValue(v)) return v.value;
  if (isTable(v)) {
    const keys = Object.keys(v);
    return keys.length ? `{ ${keys.map((k) => `${formatKey(k)} = ${inline(v[k])}`).join(', ')} }` : '{}';
  }
  throw new TypeError(`cannot write ${v === null ? 'null' : typeof v}`);
}

function stringify(root) {
  if (!isTable(root)) throw new TypeError('stringify expects a table');
  const lines = [];
  const header = (text) => {
    if (lines.length) lines.push('');
    lines.push(text);
  };
  const write = (t, path, element) => {
    const keys = Object.keys(t);
    const pairs = keys.filter((k) => !isTable(t[k]) && !isArrayOfTables(t[k]));
    const sections = keys.filter((k) => isTable(t[k]) || isArrayOfTables(t[k]));
    const p = path.map(formatKey).join('.');
    if (element) header(`[[${p}]]`);
    else if (path.length && (pairs.length || !sections.length)) header(`[${p}]`);
    for (const k of pairs) lines.push(`${formatKey(k)} = ${inline(t[k])}`);
    for (const k of sections) {
      const v = t[k];
      if (isTable(v)) write(v, [...path, k], false);
      else for (const el of v) write(el, [...path, k], true);
    }
  };
  write(root, [], false);
  return lines.length ? lines.join('\n') + '\n' : '';
}

module.exports = { stringify };
