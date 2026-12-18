'use strict';
// Randomised checks against a reference implementation of the specification (seeded, so every run
// checks the same documents).
const test = require('node:test');
const assert = require('node:assert');
const { parse, stringify, TomlError } = require('../src');
const { refParse, refStringify, RefTomlError } = require('./ref/reference');
const { generator } = require('./ref/generate');

function outcome(fn, text) {
  try {
    return { value: fn(text) };
  } catch (e) {
    if (e instanceof TomlError || e instanceof RefTomlError) return { error: 'TomlError', line: e.line };
    return { crash: String(e && e.stack) };
  }
}

function check(seed, count, { mutated }) {
  const g = generator(seed);
  for (let k = 0; k < count; k++) {
    let text = g.doc();
    if (mutated) text = g.mutate(text);
    assert.deepStrictEqual(outcome(parse, text), outcome(refParse, text), `parse(${JSON.stringify(text)})`);
  }
}

test('random documents parse as specified (1)', () => check(101, 600, { mutated: false }));
test('random documents parse as specified (2)', () => check(202, 600, { mutated: false }));
test('random broken documents fail at the specified line (1)', () => check(303, 600, { mutated: true }));
test('random broken documents fail at the specified line (2)', () => check(404, 600, { mutated: true }));

function written(fn, value) {
  try {
    return { text: fn(value) };
  } catch (e) {
    return e instanceof TypeError ? { error: 'TypeError' } : { crash: String(e && e.stack) };
  }
}
const show = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? `${x}n` : typeof x === 'number' && !Number.isFinite(x) ? String(x) : Object.is(x, -0) ? '-0' : x === undefined ? '<undefined>' : x));

function checkWriteParsed(seed, count) {
  const g = generator(seed);
  let n = 0;
  while (n < count) {
    let value;
    try {
      value = refParse(g.doc());
    } catch {
      continue;
    }
    n++;
    assert.deepStrictEqual(written(stringify, value), written(refStringify, value), `stringify(${show(value)})`);
  }
}

function checkWriteValues(seed, count) {
  const g = generator(seed);
  for (let k = 0; k < count; k++) {
    const value = g.jsTable();
    assert.deepStrictEqual(written(stringify, value), written(refStringify, value), `stringify(${show(value)})`);
  }
}

test('random parsed documents are written as specified', () => checkWriteParsed(505, 500));
test('random values are written as specified (1)', () => checkWriteValues(606, 600));
test('random values are written as specified (2)', () => checkWriteValues(707, 600));
