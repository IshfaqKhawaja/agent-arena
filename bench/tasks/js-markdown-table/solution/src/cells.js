'use strict';

/**
 * Indexes of the cell separators in a row: pipes that are not escaped by a backslash and not
 * inside a code span. A backslash escapes the character after it. A run of N backticks opens a
 * code span that ends at the next run of exactly N backticks; with no such run the backticks are
 * plain text.
 */
function separators(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      i += 2;
    } else if (c === '`') {
      let n = 0;
      while (s[i + n] === '`') n++;
      const close = findRun(s, i + n, n);
      i = close < 0 ? i + n : close + n;
    } else {
      if (c === '|') out.push(i);
      i++;
    }
  }
  return out;
}

/** Index of the next run of exactly n backticks at or after `from`, or -1. */
function findRun(s, from, n) {
  let i = from;
  while (i < s.length) {
    if (s[i] !== '`') {
      i++;
      continue;
    }
    let m = 0;
    while (s[i + m] === '`') m++;
    if (m === n) return i;
    i += m;
  }
  return -1;
}

const trim = (s) => s.replace(/^[ \t]+|[ \t]+$/g, '');

/** True when the line has at least one cell separator. */
function hasSeparator(line) {
  return separators(trim(line)).length > 0;
}

/** The cells of a table row, trimmed. */
function splitRow(line) {
  let s = trim(line);
  if (s.startsWith('|')) s = s.slice(1);
  const seps = separators(s);
  if (seps.length && seps[seps.length - 1] === s.length - 1) {
    s = s.slice(0, -1);
    seps.pop();
  }
  const cells = [];
  let start = 0;
  for (const p of seps) {
    cells.push(trim(s.slice(start, p)));
    start = p + 1;
  }
  cells.push(trim(s.slice(start)));
  return cells;
}

/** The alignments of a delimiter row ('left' | 'right' | 'center' | null), or null if it is not one. */
function parseDelimiter(line) {
  if (!hasSeparator(line)) return null;
  const cells = splitRow(line);
  const out = [];
  for (const c of cells) {
    const m = /^(:?)-+(:?)$/.exec(c);
    if (!m) return null;
    out.push(m[1] && m[2] ? 'center' : m[1] ? 'left' : m[2] ? 'right' : null);
  }
  return out;
}

module.exports = { separators, splitRow, parseDelimiter, hasSeparator, trim };
