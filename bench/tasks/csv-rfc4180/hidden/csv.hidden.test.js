'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parse } = require('../src/csv');
const { columnTotal } = require('../src/report');

test('plain', () => assert.deepStrictEqual(parse('a,b\n1,2'), [['a', 'b'], ['1', '2']]));
test('doubled quote inside quotes', () => assert.deepStrictEqual(parse('"say ""hi""",x'), [['say "hi"', 'x']]));
test('line break inside quotes', () => assert.deepStrictEqual(parse('"line1\nline2",b\nc,d'), [['line1\nline2', 'b'], ['c', 'd']]));
test('CRLF line breaks', () => assert.deepStrictEqual(parse('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]));
test('CRLF inside quotes is kept', () => assert.deepStrictEqual(parse('"x\r\ny",z'), [['x\r\ny', 'z']]));
test('trailing line break adds no record', () => assert.deepStrictEqual(parse('a\nb\n'), [['a'], ['b']]));
test('empty text', () => assert.deepStrictEqual(parse(''), []));
test('empty fields are kept', () => {
  assert.deepStrictEqual(parse('a,,b'), [['a', '', 'b']]);
  assert.deepStrictEqual(parse('a,b,'), [['a', 'b', '']]);
  assert.deepStrictEqual(parse(',\n,'), [['', ''], ['', '']]);
});
test('a quoted empty field', () => assert.deepStrictEqual(parse('"",a'), [['', 'a']]));
test('spaces are kept', () => assert.deepStrictEqual(parse(' a , b '), [[' a ', ' b ']]));
test('an empty line in the middle is a record with one empty field', () => assert.deepStrictEqual(parse('a\n\nb'), [['a'], [''], ['b']]));
test('unterminated quote names the line it started on', () => {
  assert.throws(() => parse('a,b\nc,d\n"open,e\nf'), (e) => /unterminated quote/.test(e.message) && /\b3\b/.test(e.message));
});
test('a quote inside an unquoted field is an ordinary character', () => assert.deepStrictEqual(parse('a"b,c'), [['a"b', 'c']]));
test('report still totals a column', () => assert.strictEqual(columnTotal('item,price\n"Pen, blue",2\nInk,3\n', 'price'), 5));
