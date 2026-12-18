'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LRUCache } = require('../src/lru');
const { memoize } = require('../src/memoize');

test('stores and returns values', () => {
  const c = new LRUCache({ maxSize: 3 });
  c.set('a', 1);
  c.set('b', 2);
  assert.strictEqual(c.get('a'), 1);
  assert.strictEqual(c.get('b'), 2);
  assert.strictEqual(c.get('zzz'), undefined);
});

test('evicts the least recently used entry', () => {
  const c = new LRUCache({ maxSize: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.get('a');
  c.set('c', 3);
  assert.strictEqual(c.get('b'), undefined);
  assert.strictEqual(c.get('a'), 1);
  assert.strictEqual(c.get('c'), 3);
});

test('memoize calls the function once per argument', () => {
  let calls = 0;
  const sq = memoize((x) => (calls++, x * x), { maxSize: 10 });
  assert.strictEqual(sq(3), 9);
  assert.strictEqual(sq(3), 9);
  assert.strictEqual(calls, 1);
});
