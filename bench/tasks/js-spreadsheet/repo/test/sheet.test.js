'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Sheet } = require('../src');

const value = (s, a) => s.get(a).value;

test('numbers, text and booleans', () => {
  const s = new Sheet();
  s.set('A1', '42');
  s.set('A2', 'hello');
  s.set('A3', 'TRUE');
  assert.deepStrictEqual(s.get('A1'), { type: 'number', value: 42, display: '42' });
  assert.deepStrictEqual(s.get('A2'), { type: 'text', value: 'hello', display: 'hello' });
  assert.deepStrictEqual(s.get('A3'), { type: 'boolean', value: true, display: 'TRUE' });
  assert.deepStrictEqual(s.get('B9'), { type: 'blank', value: null, display: '' });
  assert.strictEqual(s.input('A1'), '42');
});

test('arithmetic', () => {
  const s = new Sheet();
  s.set('A1', '=1+2*3');
  s.set('A2', '=(1+2)*3');
  s.set('A3', '=10/4-1');
  assert.strictEqual(value(s, 'A1'), 7);
  assert.strictEqual(value(s, 'A2'), 9);
  assert.strictEqual(value(s, 'A3'), 1.5);
});

test('references and SUM over a range', () => {
  const s = new Sheet();
  s.set('A1', '1');
  s.set('A2', '2');
  s.set('A3', '3');
  s.set('B1', '=SUM(A1:A3)');
  s.set('B2', '=A1+A2*10');
  assert.strictEqual(value(s, 'B1'), 6);
  assert.strictEqual(value(s, 'B2'), 21);
});

test('a change shows in the cells that use it', () => {
  const s = new Sheet();
  s.set('A1', '5');
  s.set('A2', '=A1*2');
  assert.strictEqual(value(s, 'A2'), 10);
  s.set('A1', '7');
  assert.strictEqual(value(s, 'A2'), 14);
});

test('IF and comparisons', () => {
  const s = new Sheet();
  s.set('A1', '15');
  s.set('A2', '=IF(A1>10,"big","small")');
  assert.strictEqual(value(s, 'A2'), 'big');
  s.set('A1', '3');
  assert.strictEqual(value(s, 'A2'), 'small');
});

test('division by zero', () => {
  const s = new Sheet();
  s.set('A1', '=1/0');
  assert.deepStrictEqual(s.get('A1'), { type: 'error', value: '#DIV/0!', display: '#DIV/0!' });
});

test('a cycle', () => {
  const s = new Sheet();
  s.set('A1', '=B1');
  s.set('B1', '=A1');
  assert.strictEqual(value(s, 'A1'), '#CYCLE!');
  assert.strictEqual(value(s, 'B1'), '#CYCLE!');
});

test('copy shifts relative references', () => {
  const s = new Sheet();
  s.set('A1', '1');
  s.set('A2', '2');
  s.set('B1', '=A1*10');
  s.copy('B1', 'B2');
  assert.strictEqual(s.input('B2'), '=A2*10');
  assert.strictEqual(value(s, 'B2'), 20);
});

test('insertRow moves cells and references', () => {
  const s = new Sheet();
  s.set('A1', '1');
  s.set('A2', '2');
  s.set('B1', '=A2');
  s.insertRow(2);
  assert.deepStrictEqual(s.get('A3'), { type: 'number', value: 2, display: '2' });
  assert.strictEqual(s.input('B1'), '=A3');
  assert.strictEqual(value(s, 'B1'), 2);
});

test('COUNTIF and SUMIF', () => {
  const s = new Sheet();
  s.set('A1', '1');
  s.set('A2', '5');
  s.set('A3', '8');
  s.set('B1', '=COUNTIF(A1:A3,">2")');
  s.set('B2', '=SUMIF(A1:A3,">2")');
  assert.strictEqual(value(s, 'B1'), 2);
  assert.strictEqual(value(s, 'B2'), 13);
});
