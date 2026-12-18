'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { filter, compile } = require('../src');

const people = [
  { name: 'Ana', age: 34, status: 'open' },
  { name: 'Ben', age: 27, status: 'closed' },
  { name: 'Cy', age: 41, status: 'open' },
];
const names = (rs) => rs.map((r) => r.name);

test('equality on a string field', () => {
  assert.deepStrictEqual(names(filter(people, 'status = "open"')), ['Ana', 'Cy']);
});

test('and', () => {
  assert.deepStrictEqual(names(filter(people, 'age > 30 and status = "open"')), ['Ana', 'Cy']);
  assert.deepStrictEqual(names(filter(people, 'age > 35 and status = "open"')), ['Cy']);
});

test('parentheses', () => {
  assert.deepStrictEqual(names(filter(people, '(name = "Ben" or name = "Cy")')), ['Ben', 'Cy']);
});

test('compile gives a predicate', () => {
  const p = compile('age < 30');
  assert.strictEqual(p(people[1]), true);
  assert.strictEqual(p(people[0]), false);
});

test('format writes an expression out again', () => {
  const { format } = require('../src');
  assert.strictEqual(typeof format('age < 30'), 'string');
});
