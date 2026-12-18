'use strict';
// Randomised checks against a reference implementation of the specification (seeded, so every run
// checks the same expressions).
const test = require('node:test');
const assert = require('node:assert');
const { compile, format, FilterSyntaxError } = require('../src');
const { refCompile, refFormat, RefSyntaxError } = require('./ref/reference');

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
  const ws = () => pick([' ', ' ', ' ', '  ', '\t', '\n', ' \r\n ']);
  const kw = (w) => (chance(0.7) ? w : [...w].map((c) => (chance(0.5) ? c.toUpperCase() : c)).join(''));
  const PATHS = ['a', 'b', 'n', 's', 'tags', 'nums', 'obj.x', 'obj.y.z', 'missing.q', '_k1', 'B'];
  const NUMBERS = ['0', '1', '2', '-1', '-1.5', '2.5', '10', '007', '10.50', '-0'];
  const STRINGS = ['', 'a', 'A', 'ab', 'b', 'abc', "it's", 'x"y', 'tab\tz', 'é', 'line\nnext', 'back\\slash', '10', 'Ab', 'and or'];
  const encode = (v) => {
    const q = pick(['"', "'"]);
    let out = q;
    for (const c of v) {
      if (c === '\\') out += '\\\\';
      else if (c === q) out += '\\' + q;
      else if (c === '\n') out += '\\n';
      else if (c === '\t') out += pick(['\\t', '\t']);
      else if (c === '"' || c === "'") out += pick([c, '\\' + c]);
      else if (c === 'é') out += pick(['é', '\\u00e9', '\\u00E9']);
      else if (c === 'a') out += pick(['a', 'a', '\\u0061']);
      else out += c;
    }
    return out + q;
  };
  const literal = () => {
    const k = r();
    if (k < 0.35) return pick(NUMBERS);
    if (k < 0.75) return encode(pick(STRINGS));
    return kw(pick(['true', 'false', 'null']));
  };
  const operand = () => (chance(0.6) ? pick(PATHS) : literal());
  const list = () => {
    const n = Math.floor(r() * 4);
    const items = Array.from({ length: n }, literal);
    return '[' + (chance(0.5) ? '' : ws()) + items.join(',' + (chance(0.6) ? ' ' : '')) + ']';
  };
  const cond = () => {
    const k = r();
    if (k < 0.55) return [operand(), pick(['=', '!=', '<', '<=', '>', '>=']), operand()].join(chance(0.7) ? ' ' : '');
    if (k < 0.7) return `${operand()} ${kw('in')} ${list()}`;
    if (k < 0.8) return `${operand()} ${kw('not')}${ws()}${kw('in')} ${list()}`;
    return `${operand()} ${kw('contains')} ${operand()}`;
  };
  const expr = (d) => {
    const k = r();
    if (d <= 0 || k < 0.3) return cond();
    if (k < 0.45) return `${kw('not')}${ws()}${expr(d - 1)}`;
    if (k < 0.6) return `(${chance(0.3) ? ws() : ''}${expr(d - 1)}${chance(0.3) ? ws() : ''})`;
    return `${expr(d - 1)}${ws()}${kw(pick(['and', 'or']))}${ws()}${expr(d - 1)}`;
  };
  const value = (depth = 0) => {
    const k = r();
    if (k < 0.12) return null;
    if (k < 0.35) return pick([0, 1, 2, -1, -1.5, 2.5, 10, 7]);
    if (k < 0.6) return pick(STRINGS);
    if (k < 0.7) return pick([true, false]);
    if (k < 0.85 && depth < 2) return Array.from({ length: Math.floor(r() * 4) }, () => value(depth + 1));
    if (depth < 2) return { x: value(depth + 1), y: { z: value(depth + 1) } };
    return 'deep';
  };
  const record = () => {
    const rec = {};
    for (const key of ['a', 'b', 'n', 's', 'tags', 'nums', 'obj', 'missing', '_k1', 'B']) {
      if (chance(0.15)) continue;
      rec[key] = key === 'obj' ? pick([{ x: value(1), y: { z: value(1) } }, { x: value(1), y: value(1) }, null, 'str', [1]]) : value();
      if (chance(0.03)) rec[key] = undefined;
    }
    return rec;
  };
  const MUTATION_CHARS = ['#', '&', '!', '.', '-', '=', '<', '>', '(', ')', '[', ']', ',', '"', "'", '\\', ' ', 'x', '1', 'and', 'not', 'in'];
  const mutate = (s) => {
    const i = Math.floor(r() * (s.length + 1));
    const k = r();
    if (k < 0.35) return s.slice(0, i) + s.slice(i + 1);
    if (k < 0.75) return s.slice(0, i) + pick(MUTATION_CHARS) + s.slice(i);
    if (k < 0.9) return s.slice(0, i);
    return s.slice(0, i) + s.slice(i + 2);
  };
  return { expr, record, mutate };
}

function outcome(make, expr, records) {
  let pred;
  try {
    pred = make(expr);
  } catch (e) {
    if (e instanceof FilterSyntaxError || e instanceof RefSyntaxError) return { error: e.position };
    return { crash: String(e && e.message) };
  }
  try {
    return { results: records.map((rec) => pred(rec)) };
  } catch (e) {
    return { crash: String(e && e.message) };
  }
}

function check(seed, count, { mutated }) {
  const g = generator(seed);
  let checked = 0;
  for (let k = 0; k < count; k++) {
    let expr = g.expr(3);
    if (mutated) expr = g.mutate(expr);
    const records = Array.from({ length: 6 }, () => g.record());
    const want = outcome(refCompile, expr, records);
    const got = outcome(compile, expr, records);
    assert.deepStrictEqual(got, want, `expression ${JSON.stringify(expr)}\nrecords ${JSON.stringify(records)}`);
    checked++;
  }
  return checked;
}

function checkFormat(seed, count) {
  const g = generator(seed);
  for (let k = 0; k < count; k++) {
    const expr = g.expr(4);
    let got;
    try {
      got = format(expr);
    } catch (e) {
      got = `threw ${e && e.message}`;
    }
    assert.strictEqual(got, refFormat(expr), `format(${JSON.stringify(expr)})`);
  }
}

test('random expressions format canonically (1)', () => checkFormat(505, 600));
test('random expressions format canonically (2)', () => checkFormat(606, 600));
test('random valid expressions evaluate as specified (1)', () => check(101, 700, { mutated: false }));
test('random valid expressions evaluate as specified (2)', () => check(202, 700, { mutated: false }));
test('random broken expressions fail at the specified position (1)', () => check(303, 700, { mutated: true }));
test('random broken expressions fail at the specified position (2)', () => check(404, 700, { mutated: true }));
