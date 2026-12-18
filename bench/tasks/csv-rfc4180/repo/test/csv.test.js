'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parse } = require('../src/csv');

test('plain fields and records', () => {
  assert.deepStrictEqual(parse('a,b,c\n1,2,3'), [['a', 'b', 'c'], ['1', '2', '3']]);
});

test('a quoted field may hold a comma', () => {
  assert.deepStrictEqual(parse('name,city\n"Smith, J",Paris'), [['name', 'city'], ['Smith, J', 'Paris']]);
});
