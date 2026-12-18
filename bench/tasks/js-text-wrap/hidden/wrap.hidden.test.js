'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { wrap } = require('../src/wrap');
const { displayWidth } = require('../src/width');

const w = (text, width) => wrap(text, width);

test('displayWidth: ASCII, CJK, Hangul and fullwidth forms', () => {
  assert.strictEqual(displayWidth('abc'), 3);
  assert.strictEqual(displayWidth('中文'), 4);
  assert.strictEqual(displayWidth('한국어'), 6);
  assert.strictEqual(displayWidth('ＡＢ'), 4);
  assert.strictEqual(displayWidth('ひらがな'), 8);
  assert.strictEqual(displayWidth(''), 0);
});

test('displayWidth: halfwidth katakana is narrow', () => {
  assert.strictEqual(displayWidth('ｶﾀｶﾅ'), 4);
});

test('displayWidth counts code points, not UTF-16 units', () => {
  assert.strictEqual(displayWidth('𠀀'), 2); // U+20000
  assert.strictEqual(displayWidth('😀'), 2); // U+1F600
  assert.strictEqual(displayWidth('🤖'), 2); // U+1F916
  assert.strictEqual(displayWidth('𝐀'), 1); // U+1D400, outside every wide range
  assert.strictEqual(displayWidth('🚀'), 1); // U+1F680, outside every wide range
});

test('displayWidth: combining marks take no column', () => {
  assert.strictEqual(displayWidth('e\u0301'), 1);
  assert.strictEqual(displayWidth('n\u0303\u0301'), 1);
  assert.strictEqual(displayWidth('a\u20d7b\u1ab0c\ufe20'), 3);
});

test('displayWidth: edges of the wide ranges', () => {
  assert.strictEqual(displayWidth('\u115f'), 2);
  assert.strictEqual(displayWidth('\u1160'), 1);
  assert.strictEqual(displayWidth('\u303e'), 2);
  assert.strictEqual(displayWidth('\u303f'), 1);
  assert.strictEqual(displayWidth('\u3040'), 1);
  assert.strictEqual(displayWidth('\uff60'), 2);
  assert.strictEqual(displayWidth('\uff61'), 1);
  assert.strictEqual(displayWidth('\ud7a3'), 2);
  assert.strictEqual(displayWidth('\ud7a4'), 1);
  assert.strictEqual(displayWidth('\u{2fffd}'), 2);
  assert.strictEqual(displayWidth('\u{2fffe}'), 1);
});

test('greedy filling; a line may be exactly the width', () => {
  assert.strictEqual(w('aaa bbb ccc ddd', 7), 'aaa bbb\nccc ddd');
  assert.strictEqual(w('aaa bbb ccc ddd', 6), 'aaa\nbbb\nccc\nddd');
});

test('spaces inside a line are kept; a break drops the whole run of spaces', () => {
  assert.strictEqual(w('a  b   c', 10), 'a  b   c');
  assert.strictEqual(w('aaaa    bbbb', 6), 'aaaa\nbbbb');
  assert.strictEqual(w('aa  bb', 5), 'aa\nbb');
});

test('a word wider than the width is split at the width', () => {
  assert.strictEqual(w('abcdefghij', 4), 'abcd\nefgh\nij');
  assert.strictEqual(w('abcdefghij k', 4), 'abcd\nefgh\nij k');
});

test('a long word starts on a new line', () => {
  assert.strictEqual(w('ab cdefgh', 4), 'ab\ncdef\ngh');
});

test('wide characters are never split and never overflow the width', () => {
  assert.strictEqual(w('中文字符', 5), '中文\n字符');
  assert.strictEqual(w('ab 中文', 5), 'ab\n中文');
  assert.strictEqual(w('a中文', 4), 'a中\n文');
  // on a width-1 line a wide character sits alone
  assert.strictEqual(w('中a', 1), '中\na');
});

test('surrogate pairs are never split', () => {
  assert.strictEqual(w('😀😀😀', 4), '😀😀\n😀');
  assert.strictEqual(w('𝐀𝐀𝐀', 2), '𝐀𝐀\n𝐀');
});

test('combining marks stay with their base character', () => {
  assert.strictEqual(w('e\u0301e\u0301e\u0301', 2), 'e\u0301e\u0301\ne\u0301');
  assert.strictEqual(w('ab\u0301c d', 3), 'ab\u0301c\nd');
});

test('only U+0020 breaks: no-break space and ideographic space are ordinary characters', () => {
  assert.strictEqual(w('a\u00a0b c', 3), 'a\u00a0b\nc');
  assert.strictEqual(w('中\u3000文', 4), '中\u3000\n文');
});

test('tabs expand to the next multiple of 4 columns', () => {
  assert.strictEqual(w('a\tb', 20), 'a   b');
  assert.strictEqual(w('abcd\tx', 20), 'abcd    x');
  assert.strictEqual(w('a\t\tb', 20), 'a       b');
});

test('tab stops are measured in display columns', () => {
  assert.strictEqual(w('中\tx', 20), '中  x');
  assert.strictEqual(w('e\u0301\tx', 20), 'e\u0301   x');
  assert.strictEqual(w('中文a\tx', 20), '中文a   x');
});

test('expanded tabs are spaces for wrapping', () => {
  assert.strictEqual(w('aaaa\tbbbb', 8), 'aaaa\nbbbb');
  assert.strictEqual(w('ab\tcd', 6), 'ab  cd');
});

test('indentation is kept on the first line only', () => {
  assert.strictEqual(w('  hello world', 8), '  hello\nworld');
  assert.strictEqual(w('\tfoo bar', 8), '    foo\nbar');
});

test('indentation is glued to the first word', () => {
  assert.strictEqual(w('    abcdef', 8), '    abcd\nef');
});

test('line breaks: \\n and \\r\\n are kept as \\n, including empty and trailing lines', () => {
  assert.strictEqual(w('a\n\nb', 10), 'a\n\nb');
  assert.strictEqual(w('a\n', 10), 'a\n');
  assert.strictEqual(w('a\r\nb\r\n', 10), 'a\nb\n');
  assert.strictEqual(w('aaa bbb\nccc', 4), 'aaa\nbbb\nccc');
  assert.strictEqual(w('', 5), '');
});

test('trailing spaces are removed from every line', () => {
  assert.strictEqual(w('abc   ', 10), 'abc');
  assert.strictEqual(w('   ', 10), '');
  assert.strictEqual(w('abc   \ndef  ', 10), 'abc\ndef');
  assert.strictEqual(w('ab\t', 10), 'ab');
});

test('width must be a whole number of at least 1', () => {
  for (const bad of [0, -1, 2.5, NaN, Infinity, '10']) assert.throws(() => wrap('abc', bad), RangeError, String(bad));
});

const E = '\x1b';

test('displayWidth: SGR escape sequences take no column', () => {
  assert.strictEqual(displayWidth(`${E}[31mred${E}[0m`), 3);
  assert.strictEqual(displayWidth(`${E}[1;4;38;5;196m中${E}[m`), 2);
  assert.strictEqual(displayWidth(`${E}x`), 2);
});

test('SGR sequences are not counted when filling lines', () => {
  assert.strictEqual(w(`${E}[1mab${E}[0m ${E}[4mcd${E}[0m`, 5), `${E}[1mab${E}[0m ${E}[4mcd${E}[0m`);
  assert.strictEqual(w(`a\t${E}[2mb`, 20), `a   ${E}[2mb`);
});

test('a style active at a wrap is closed and reopened on the next line', () => {
  assert.strictEqual(w(`${E}[31maaa bbb${E}[0m`, 4), `${E}[31maaa${E}[0m\n${E}[31mbbb${E}[0m`);
  assert.strictEqual(w(`aaa ${E}[31mbbb${E}[0m ccc`, 4), `aaa\n${E}[31mbbb${E}[0m\nccc`);
});

test('every active sequence since the last reset is reopened, in order', () => {
  assert.strictEqual(w(`${E}[1m${E}[32mabcdef`, 3), `${E}[1m${E}[32mabc${E}[0m\n${E}[1m${E}[32mdef`);
  // only 0m and m are resets
  assert.strictEqual(w(`${E}[1maa${E}[22m bb`, 2), `${E}[1maa${E}[22m${E}[0m\n${E}[1m${E}[22mbb`);
  assert.strictEqual(w(`${E}[1maa${E}[0m${E}[4m bb cc`, 2), `${E}[1maa${E}[0m${E}[4m${E}[0m\n${E}[4mbb${E}[0m\n${E}[4mcc`);
});

test('an SGR sequence stays in the chunk before it and is never split', () => {
  assert.strictEqual(w(`ab${E}[31mcd`, 2), `ab${E}[31m${E}[0m\n${E}[31mcd`);
  assert.strictEqual(w(`${E}[31m中a`, 1), `${E}[31m中${E}[0m\n${E}[31ma`);
  assert.strictEqual(w(`${E}[38;5;196mxyz`, 1), `${E}[38;5;196mx${E}[0m\n${E}[38;5;196my${E}[0m\n${E}[38;5;196mz`);
});

test('styles do not carry across input lines', () => {
  assert.strictEqual(w(`${E}[31maaa\nbbb ccc`, 4), `${E}[31maaa\nbbb\nccc`);
});

test('a sequence between spaces is a word of width 0', () => {
  assert.strictEqual(w(`${E}[7m      ab`, 4), `${E}[7m${E}[0m\n${E}[7mab`);
  assert.strictEqual(w(`ab ${E}[7m cd`, 5), `ab ${E}[7m${E}[0m\n${E}[7mcd`);
});
