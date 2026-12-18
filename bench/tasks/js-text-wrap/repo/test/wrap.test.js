'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { wrap } = require('../src/wrap');
const { box } = require('../src/box');

test('breaks at spaces', () => {
  assert.strictEqual(wrap('the quick brown fox jumps', 10), 'the quick\nbrown fox\njumps');
});

test('keeps existing line breaks', () => {
  assert.strictEqual(wrap('one two\nthree', 20), 'one two\nthree');
});

test('box pads every line', () => {
  assert.strictEqual(box('hello world', 11), '+---------+\n| hello   |\n| world   |\n+---------+');
});
