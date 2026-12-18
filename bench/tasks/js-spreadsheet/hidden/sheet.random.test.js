'use strict';
// Randomised sheets and edits compared with a reference implementation of the specification
// (seeded, so every run checks the same cases).
const test = require('node:test');
const assert = require('node:assert');
const { Sheet } = require('../src');
const { Sheet: RefSheet } = require('./ref');

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLS = ['A', 'B', 'C', 'D'];
const ROWS = 6;
const CHECK_COLS = ['A', 'B', 'C', 'D', 'E'];
const CHECK_ROWS = 8;

function generator(seed) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const chance = (p) => r() < p;
  const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const sp = () => (chance(0.8) ? '' : pick([' ', '  ']));
  const cased = (w) => (chance(0.75) ? w : chance(0.5) ? w.toLowerCase() : [...w].map((c) => (chance(0.5) ? c.toLowerCase() : c)).join(''));

  const addr = () => `${pick(COLS)}${int(1, ROWS)}`;
  const ref = () => {
    const c = cased(pick(COLS));
    const row = int(1, ROWS);
    return `${chance(0.2) ? '$' : ''}${c}${chance(0.2) ? '$' : ''}${row}`;
  };
  const range = () => `${ref()}${chance(0.85) ? ':' : pick([' : ', ': '])}${ref()}`;
  const NUMBERS = ['0', '1', '2', '3', '0.5', '10', '1e3', '.5', '3.', '0.1', '0.2', '7', '100', '2.675', '1e308', '1.005'];
  const STRINGS = ['"a"', '"B"', '""', '"3"', '" 2 "', '"true"', '"FALSE"', '"x""y"', '"ab"', '"1e1"', '"é"'];
  const leaf = () => {
    const k = r();
    if (k < 0.42) return ref();
    if (k < 0.65) return pick(NUMBERS);
    if (k < 0.8) return pick(STRINGS);
    if (k < 0.9) return cased(pick(['TRUE', 'FALSE']));
    if (k < 0.95) return pick(['#REF!', '#DIV/0!', '#NUM!', '#VALUE!', '#NAME?']);
    return pick(['foo', 'A0', 'x1y']);
  };
  const AGG = ['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'AND', 'OR', 'CONCAT'];
  const OPS = ['+', '-', '*', '/', '^', '&', '=', '<>', '<', '>', '<=', '>=', '+', '-', '*', '&'];
  const expr = (d) => {
    const k = r();
    if (d <= 0 || k < 0.3) return leaf();
    if (k < 0.55) return `${expr(d - 1)}${sp()}${pick(OPS)}${sp()}${expr(d - 1)}`;
    if (k < 0.62) return `${pick(['-', '-', '+', '--'])}${expr(d - 1)}`;
    if (k < 0.68) return `(${sp()}${expr(d - 1)}${sp()})`;
    return call(d - 1);
  };
  const aggArg = (d) => {
    const k = r();
    if (k < 0.45) return range();
    if (k < 0.65) return ref();
    if (k < 0.72) return `(${ref()})`;
    return expr(d);
  };
  const call = (d) => {
    const k = r();
    const name = (n) => cased(n);
    if (k < 0.12) {
      const crit = chance(0.75)
        ? pick(['">1"', '"<>"', '""', '"a*"', '"<=2"', '"<>3"', '"?"', '"=b"', '"TRUE"', '">=a"', '"<>a?"', '"~*"', '1', 'TRUE', '"> 0.5"', '"*b"', '"<"'])
        : expr(d);
      const rng = chance(0.85) ? range() : chance(0.5) ? ref() : expr(d);
      if (chance(0.5)) return `${name('COUNTIF')}(${rng},${sp()}${crit})`;
      return `${name('SUMIF')}(${rng},${crit}${chance(0.6) ? ',' + (chance(0.5) ? ref() : chance(0.9) ? range() : expr(d)) : ''})`;
    }
    if (k < 0.5) {
      const n = int(1, 3);
      return `${name(pick(AGG))}(${Array.from({ length: n }, () => aggArg(d)).join(',' + sp())})`;
    }
    if (k < 0.62) return `${name('IF')}(${expr(d)},${sp()}${expr(d)}${chance(0.6) ? ',' + expr(d) : ''})`;
    if (k < 0.72) return `${name('IFERROR')}(${expr(d)},${expr(d)})`;
    if (k < 0.8) return `${name('ROUND')}(${expr(d)},${chance(0.6) ? pick(['0', '1', '2', '-1', '-2', '1.5', '-0.5']) : expr(d)})`;
    if (k < 0.86) return `${name('NOT')}(${expr(d)})`;
    if (k < 0.93) return `${name('LEN')}(${expr(d)})`;
    if (k < 0.96) return `${name('FOO')}(${expr(d)})`;
    return `${name(pick(['SUM', 'IF', 'ROUND', 'NOT']))}(${Array.from({ length: int(1, 4) }, () => expr(0)).join(',')})`; // maybe a wrong arity
  };
  const CONSTANTS = ['1', '2', '-3', '0.5', '0', '-0', ' 7 ', '1e2', "'5", 'abc', 'TRUE', 'false', 'x y', "'", '3.', 'Abc', "'=A1", '2.5', '1,5', ' TRUE ', 'b', 'a*', 'B', 'ab', '>1'];
  const mutate = (s) => {
    const i = int(1, s.length);
    const k = r();
    if (k < 0.4) return s.slice(0, i) + s.slice(i + 1);
    if (k < 0.8) return s.slice(0, i) + pick(['(', ')', ',', ':', '$', '"', ' ', '#', '+', 'A', '1']) + s.slice(i);
    return s.slice(0, i);
  };
  const input = () => {
    const k = r();
    if (k < 0.32) return pick(CONSTANTS);
    let f = `=${sp()}${expr(3)}`;
    if (chance(0.06)) f = mutate(f);
    return f;
  };
  const op = () => {
    const k = r();
    if (k < 0.66) return ['set', chance(0.95) ? addr() : `E${int(1, 7)}`, input()];
    if (k < 0.74) return ['set', addr(), ''];
    if (k < 0.86) {
      const to = chance(0.5) ? addr() : `${addr()}:${addr()}`;
      return ['copy', addr(), to];
    }
    if (k < 0.88) return ['insertRow', int(1, 7)];
    if (k < 0.92) return ['deleteRow', int(1, 7)];
    return ['move', chance(0.5) ? addr() : `${addr()}:${addr()}`, chance(0.97) ? addr() : `${pick(['A', 'B'])}1048576`];
  };
  return { input, op, int };
}

function snapshot(s) {
  const out = {};
  for (let row = 1; row <= CHECK_ROWS; row++) {
    for (const c of CHECK_COLS) {
      const a = `${c}${row}`;
      let g;
      try {
        g = s.get(a);
        g = { type: g.type, value: g.value, display: g.display };
      } catch (e) {
        g = { crash: String(e && e.message) };
      }
      let i;
      try {
        i = s.input(a);
      } catch (e) {
        i = { crash: String(e && e.message) };
      }
      out[a] = { get: g, input: i };
    }
  }
  return out;
}

function apply(s, [kind, ...args]) {
  try {
    s[kind](...args);
    return null;
  } catch (e) {
    return String(e && e.message);
  }
}

function check(seed, sheets, opsPerSheet) {
  const g = generator(seed);
  for (let k = 0; k < sheets; k++) {
    const mine = new Sheet();
    const ref = new RefSheet();
    const history = [];
    const n = g.int(4, 12);
    for (let i = 0; i < n; i++) {
      const o = ['set', `${['A', 'B', 'C', 'D'][g.int(0, 3)]}${g.int(1, ROWS)}`, g.input()];
      history.push(o);
      apply(mine, o);
      apply(ref, o);
    }
    for (let i = 0; i <= opsPerSheet; i++) {
      if (i > 0) {
        const o = g.op();
        history.push(o);
        const e1 = apply(mine, o);
        const e2 = apply(ref, o);
        assert.strictEqual(e1 === null, e2 === null, `${JSON.stringify(o)} threw ${e1 ?? e2}\nafter ${JSON.stringify(history.slice(0, -1))}`);
      }
      const want = snapshot(ref);
      const got = snapshot(mine);
      for (const a of Object.keys(want)) {
        assert.deepStrictEqual(got[a], want[a], `cell ${a} after ${JSON.stringify(history)}`);
      }
    }
  }
}

test('random sheets and edits match the specification (1)', () => check(11, 120, 8));
test('random sheets and edits match the specification (2)', () => check(22, 120, 8));
test('random sheets and edits match the specification (3)', () => check(33, 120, 8));
test('random sheets and edits match the specification (4)', () => check(44, 120, 8));
