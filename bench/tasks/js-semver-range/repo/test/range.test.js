'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { satisfies } = require('../src/range');
const { maxSatisfying } = require('../src/resolve');

test('exact version and plain comparators', () => {
  assert.strictEqual(satisfies('1.2.3', '1.2.3'), true);
  assert.strictEqual(satisfies('1.2.4', '>=1.2.3'), true);
  assert.strictEqual(satisfies('1.2.2', '>=1.2.3'), false);
});

test('caret on a 1.x version', () => {
  assert.strictEqual(satisfies('1.9.0', '^1.2.3'), true);
  assert.strictEqual(satisfies('2.0.0', '^1.2.3'), false);
});

test('alternatives with ||', () => {
  assert.strictEqual(satisfies('3.1.0', '^1.0.0 || >=3.0.0'), true);
  assert.strictEqual(satisfies('2.1.0', '^1.0.0 || >=3.0.0'), false);
});

test('maxSatisfying picks the highest match', () => {
  assert.strictEqual(maxSatisfying(['1.0.0', '1.4.0', '2.0.0'], '^1.0.0'), '1.4.0');
});
