'use strict';
const { displayWidth, units } = require('./width');

const RESET = '\x1b[0m';

function expandTabs(line) {
  let out = '';
  let col = 0;
  for (const u of units(line)) {
    if (u.text === '\t') {
      const n = 4 - (col % 4);
      out += ' '.repeat(n);
      col += n;
    } else {
      out += u.text;
      col += u.width;
    }
  }
  return out;
}

/** Split a unit wider than the line into chunks of at most `width` columns. */
function chunks(unit, width) {
  const out = [];
  let cur = '';
  let cw = 0;
  for (const u of units(unit)) {
    if (u.width > 0 && cw > 0 && cw + u.width > width) {
      out.push(cur);
      cur = '';
      cw = 0;
    }
    cur += u.text;
    cw += u.width;
  }
  out.push(cur);
  return out;
}

/** The output lines of one input line, before trimming and styling. */
function fill(line, width) {
  const indent = /^ */.exec(line)[0];
  const tokens = line.slice(indent.length).match(/ +|[^ ]+/g) || [];
  const lines = [];
  let cur = '';
  let hasWord = false;
  let gap = '';
  const place = (unit, before) => {
    if (hasWord) {
      if (displayWidth(cur) + displayWidth(before) + displayWidth(unit) <= width) {
        cur += before + unit;
        return;
      }
      lines.push(cur);
      cur = '';
      hasWord = false;
    }
    if (displayWidth(unit) <= width) cur = unit;
    else {
      const parts = chunks(unit, width);
      lines.push(...parts.slice(0, -1));
      cur = parts[parts.length - 1];
    }
    hasWord = true;
  };
  let first = true;
  for (const tok of tokens) {
    if (tok[0] === ' ') {
      gap = tok;
      continue;
    }
    place(first ? indent + tok : tok, gap);
    first = false;
    gap = '';
  }
  lines.push(hasWord ? cur : '');
  return lines;
}

function wrapLine(raw, width) {
  const lines = fill(expandTabs(raw), width);
  let active = [];
  let prefix = '';
  return lines
    .map((content, i) => {
      for (const u of units(content)) {
        if (!u.sgr) continue;
        if (u.text === '\x1b[0m' || u.text === '\x1b[m') active = [];
        else active.push(u.text);
      }
      let out = prefix + content.replace(/ +$/, '');
      prefix = '';
      if (i < lines.length - 1 && active.length) {
        out += RESET;
        prefix = active.join('');
      }
      return out;
    })
    .join('\n');
}

/** Wrap text to at most `width` columns per line. */
function wrap(text, width) {
  if (!Number.isInteger(width) || width < 1) throw new RangeError('width must be a whole number >= 1');
  return text
    .split(/\r?\n/)
    .map((line) => wrapLine(line, width))
    .join('\n');
}

module.exports = { wrap };
