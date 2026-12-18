'use strict';
// Randomised documents compared with a reference implementation of the rules (seeded).
const test = require('node:test');
const assert = require('node:assert');
const { formatTables } = require('../src');
const { refFormatTables } = require('./ref/reference');

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generator(seed) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const chance = (p) => r() < p;
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const CELLS = [
    '', 'a', 'apple', 'x y', '12', '中文', '日本語テキスト', '한국어', 'ｆｕｌｌ', '😀', '🤖 bot', 'e\u0301', 'a\u200db', 'ﬁ',
    'a \\| b', '\\|', 'x\\\\', '`a|b`', '``c`|d``', '`open', '``z`', 'tab\there', '**bold**', '-', ':--', '---', '𠀋',
    'ＡＢ', '\u3000', 'a\ufe0f', 'end\\',
  ];
  const sp = () => pick(['', ' ', ' ', '  ', '\t']);
  const indent = () => (chance(0.85) ? '' : pick([' ', '  ', '   ', '    ']));
  const row = (cells) => {
    const lead = chance(0.8);
    const trail = chance(0.75);
    let s = (lead ? '|' : '') + cells.map((c) => sp() + c + sp()).join('|') + (trail ? '|' : '');
    if (!lead && !trail && cells.length === 1) s = '|' + s;
    return indent() + s + (chance(0.2) ? pick([' ', '  ', '\t']) : '');
  };
  const delim = (n) => {
    const cells = Array.from({ length: n }, () => {
      const d = '-'.repeat(int(1, 5));
      return pick(['', ':']) + d + pick(['', ':']);
    });
    return row(cells);
  };
  const table = () => {
    const n = int(1, 4);
    const lines = [row(Array.from({ length: n }, () => pick(CELLS)))];
    lines.push(delim(chance(0.9) ? n : n + pick([-1, 1]) || 1));
    for (let k = int(0, 4); k > 0; k--) lines.push(row(Array.from({ length: Math.max(1, n + int(-2, 1)) }, () => pick(CELLS))));
    return lines;
  };
  const para = () => pick([
    'Some text.', 'A line with a | pipe', 'trailing spaces   ', '\tindented by tab', '# Heading', '- item | with pipe',
    'x \\| y', '`p|q`', '    | code | block |', '---', '***', 'Name', '中文 段落', '', '> quoted | text', '> ```', '>> |q|',
  ]);
  const fence = () => {
    const ch = pick(['`', '~']);
    const len = int(3, 5);
    const lines = [indent().replace('    ', '   ') + ch.repeat(len) + pick(['', 'js', ' md'])];
    for (let k = int(0, 3); k > 0; k--) lines.push(...(chance(0.5) ? table() : [para()]));
    if (chance(0.15)) lines.push(ch.repeat(Math.max(1, len - 1)));
    lines.push(pick(['', ' ', '  ']) + ch.repeat(len + int(0, 2)) + pick(['', ' ', '\t']));
    return lines;
  };
  const quote = () => pick(['>', '> ', ' > ', '>>', '> > ', '>  ', '   >']);
  const block = () => {
    const t = r();
    if (t < 0.4) return table();
    if (t < 0.52) return fence();
    if (t < 0.6) return [pick(['<!-- mdfmt-ignore -->', ' <!-- mdfmt-ignore -->\t', '<!-- mdfmt-ignore-->']), ...(chance(0.7) ? table() : [para()])];
    if (t < 0.85) return [para()];
    return [pick(['', ' ', '\t'])];
  };
  const doc = () => {
    const lines = [];
    if (chance(0.15)) lines.push('---', pick(['title: a | b', '|a|', 'x: 1']), ...(chance(0.5) ? ['|-|'] : []), pick(['---', '...', '--- ']));
    for (let k = int(1, 8); k > 0; k--) {
      const b = block();
      if (chance(0.3)) {
        const q = quote();
        lines.push(...b.map((l) => (chance(0.9) ? q : quote()) + l));
      } else lines.push(...b);
    }
    if (chance(0.05)) lines.push('```', '|a|', '|-|');
    const crlf = chance(0.3);
    let out = '';
    lines.forEach((l, i) => {
      const last = i === lines.length - 1;
      const eol = crlf || chance(0.1) ? '\r\n' : '\n';
      out += l + (last && chance(0.3) ? '' : eol);
    });
    return out;
  };
  return { doc };
}

function check(seed, count) {
  const g = generator(seed);
  for (let k = 0; k < count; k++) {
    const doc = g.doc();
    const want = refFormatTables(doc);
    let got;
    try {
      got = formatTables(doc);
    } catch (e) {
      got = `threw ${e && e.message}`;
    }
    assert.strictEqual(got, want, `document ${JSON.stringify(doc)}`);
  }
}

test('random documents (1)', () => check(11, 400));
test('random documents (2)', () => check(22, 400));
test('random documents (3)', () => check(33, 400));
