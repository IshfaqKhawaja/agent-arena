'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { formatTables } = require('../src');

test('a simple table is aligned', () => {
  const doc = ['| name | qty |', '|---|---|', '| apple | 3 |', '| kiwi | 12 |'].join('\n');
  assert.strictEqual(formatTables(doc), ['| name  | qty |', '| ----- | --- |', '| apple | 3   |', '| kiwi  | 12  |'].join('\n'));
});

test('text around a table is kept', () => {
  const doc = '# Fruit\n\nSome text.\n\n|a|b|\n|-|-|\n|1|2|\n\nMore text.\n';
  assert.strictEqual(formatTables(doc), '# Fruit\n\nSome text.\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\nMore text.\n');
});

test('a document without tables is unchanged', () => {
  const doc = 'Just a paragraph.\n\n- a list\n- of items\n';
  assert.strictEqual(formatTables(doc), doc);
});
