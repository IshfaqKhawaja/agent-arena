'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { formatTables } = require('../src');

const fmt = (lines) => formatTables(lines.join('\n'));
const eq = (input, want) => assert.strictEqual(fmt(input), want.join('\n'));

test('alignments from the delimiter row', () => {
  eq(['| l | r | c | n |', '|:--|--:|:-:|---|', '| apple | 1 | mid | x |'], [
    '| l     |   r |  c  | n   |',
    '| :---- | --: | :-: | --- |',
    '| apple |   1 | mid | x   |',
  ]);
});

test('center padding puts the extra space after', () => {
  eq(['|c|', '|:-:|', '|ab|', '|abcdef|'], ['|   c    |', '| :----: |', '|   ab   |', '| abcdef |']);
});

test('delimiter rows without outer pipes and with spaces', () => {
  eq(['a | b', ' :--- |  ---: ', '1 | 2'], ['| a   |   b |', '| :-- | --: |', '| 1   |   2 |']);
});

test('escaped pipes stay in the cell', () => {
  eq(['| expr | means |', '|---|---|', '| a \\| b | or |'], ['| expr   | means |', '| ------ | ----- |', '| a \\| b | or    |']);
});

test('an escaped backslash before a pipe does not escape it', () => {
  eq(['| a | b |', '|---|---|', '| x\\\\| y |'], ['| a   | b   |', '| --- | --- |', '| x\\\\ | y   |']);
});

test('pipes inside code spans are not separators', () => {
  eq(['| code | note |', '|---|---|', '| `a|b` | ok |', '| ``x`|`y`` | two |'], [
    '| code      | note |',
    '| --------- | ---- |',
    '| `a|b`     | ok   |',
    '| ``x`|`y`` | two  |',
  ]);
});

test('a backtick run without a closing run is plain text', () => {
  eq(['| a | b |', '|---|---|', '| `x | y |', '| ``z` | w |', '| `p | `q` |'], [
    '| a        | b   |',
    '| -------- | --- |',
    '| `x       | y   |',
    '| ``z`     | w   |',
    '| `p | `q` |     |',
  ]);
  eq(['| a | b |', '|---|---|', '| `x | y` |'], ['| a       | b   |', '| ------- | --- |', '| `x | y` |     |']);
});

test('wide and zero-width characters', () => {
  eq(['| k | v |', '|---|---|', '| 中文 | x |', '| 한국어 | y |', '| ！ | 😀 |', '| e\u0301 | a\u200db |'], [
    '| k      | v   |',
    '| ------ | --- |',
    '| 中文   | x   |',
    '| 한국어 | y   |',
    '| ！     | 😀  |',
    '| e\u0301      | a\u200db  |',
  ]);
});

test('right alignment with wide characters', () => {
  eq(['|n|', '|--:|', '|日本|', '|x|'], ['|    n |', '| ---: |', '| 日本 |', '|    x |']);
});

test('missing cells are padded', () => {
  eq(['| a | b | c |', '|---|---|---|', '| 1 |', '| 1 | 2'], ['| a   | b   | c   |', '| --- | --- | --- |', '| 1   |     |     |', '| 1   | 2   |     |']);
});

test('extra cells widen the table', () => {
  eq(['| a | b |', '|:-|-:|', '| 1 | 2 | three |'], ['| a   |   b |       |', '| :-- | --: | ----- |', '| 1   |   2 | three |']);
});

test('empty cells and a one-column table', () => {
  eq(['||', '|-|', '| x |'], ['|     |', '| --- |', '| x   |']);
  eq(['Name', '|---|', '|Bo|'], ['| Name |', '| ---- |', '| Bo   |']);
});

test('tables inside fenced code are untouched', () => {
  const doc = ['```md', '|a|b|', '|-|-|', '```', '', '~~~~', '|a|', '|-|', '~~~', '|still|', '|-|', '~~~~', '|a|', '|-|'];
  const want = [...doc.slice(0, 12), '| a   |', '| --- |'];
  eq(doc, want);
});

test('an unclosed fence runs to the end', () => {
  const doc = ['   ```', '|a|b|', '|-|-|', '``', '|a|b|', '|-|-|'];
  eq(doc, doc);
});

test('a fence needs at most three spaces of indentation', () => {
  eq(['    ```', '|a|', '|-|'], ['    ```', '| a   |', '| --- |']);
});

test('line endings and text outside tables are kept byte for byte', () => {
  const doc = 'Intro  \r\n\t tab line\r\n|a|b|\r\n|-|-|\r\n|1|2|\n\nend   ';
  assert.strictEqual(formatTables(doc), 'Intro  \r\n\t tab line\r\n| a   | b   |\r\n| --- | --- |\r\n| 1   | 2   |\n\nend   ');
  assert.strictEqual(formatTables('|a|\n|-|'), '| a   |\n| --- |');
  assert.strictEqual(formatTables('x\n\n\n'), 'x\n\n\n');
  assert.strictEqual(formatTables(''), '');
});

test('header and delimiter with different cell counts are not a table', () => {
  const doc = ['| a | b |', '|---|', '| 1 | 2 |'];
  eq(doc, doc);
});

test('where a table ends', () => {
  eq(['|a|', '|-|', '|1|', 'no pipe here', '|2|'], ['| a   |', '| --- |', '| 1   |', 'no pipe here', '|2|']);
  eq(['|a|', '|-|', '|1|', '   ', '|2|'], ['| a   |', '| --- |', '| 1   |', '   ', '|2|']);
  eq(['|a|', '|-|', '|1|', '    |2|'], ['| a   |', '| --- |', '| 1   |', '    |2|']);
  eq(['|a|', '|-|', '|1|', '```', '|2|'], ['| a   |', '| --- |', '| 1   |', '```', '|2|']);
});

test('only escaped or code pipes do not continue a table', () => {
  eq(['|a|', '|-|', 'x \\| y', '`p|q`'], ['| a   |', '| --- |', 'x \\| y', '`p|q`']);
});

test('indentation up to three spaces is allowed and removed', () => {
  eq(['   | a |', '  |---|', ' | 1 |'], ['| a   |', '| --- |', '| 1   |']);
  const doc = ['    | a |', '    |---|'];
  eq(doc, doc);
});

test('a line in a table that looks like a delimiter is a body row', () => {
  eq(['|a|b|', '|-|-|', '|x|y|', '|--|:-:|'], ['| a   | b   |', '| --- | --- |', '| x   | y   |', '| --  | :-: |']);
});

test('two tables', () => {
  eq(['|a|', '|-|', '', 'b|c', '-|-'], ['| a   |', '| --- |', '', '| b   | c   |', '| --- | --- |']);
});

test('formatting is stable', () => {
  const doc = 'x\n\n|a|bb|ccc|\n|:-:|--:|:--|\n|中|`|`|\\||\n';
  const once = formatTables(doc);
  assert.strictEqual(formatTables(once), once);
});

test('regression: the CLI --check and --write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdfmt-'));
  const f = path.join(dir, 'a.md');
  fs.writeFileSync(f, '|a|\n|-|\n');
  const cli = path.join(__dirname, '..', 'src', 'cli.js');
  assert.strictEqual(spawnSync(process.execPath, [cli, '--check', f]).status, 1);
  assert.strictEqual(spawnSync(process.execPath, [cli, '--write', f]).status, 0);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '| a   |\n| --- |\n');
  assert.strictEqual(spawnSync(process.execPath, [cli, '--check', f]).status, 0);
});

// --- block quotes, front matter, ignore directive ---

test('a table inside a block quote keeps each line\'s prefix', () => {
  eq(['> |a|b|', '>|-|-|', '>  | 1 | 2 |'], ['> | a   | b   |', '>| --- | --- |', '> | 1   | 2   |']);
  eq(['> > |a|', '> >|:-:|', '> > |1|', '>', '> > |x|'], ['> > |  a  |', '> >| :-: |', '> > |  1  |', '>', '> > |x|']);
});

test('a change of quote depth ends a table', () => {
  eq(['> |a|b|', '> |-|-|', '> |1|2|', '|3|4|', '> > |5|6|'], ['> | a   | b   |', '> | --- | --- |', '> | 1   | 2   |', '|3|4|', '> > |5|6|']);
  eq(['|a|', '> |-|'], ['|a|', '> |-|']);
});

test('fences inside block quotes', () => {
  eq(['> ```', '> |a|', '> |-|', '> ```', '> |b|', '> |-|'], ['> ```', '> |a|', '> |-|', '> ```', '> | b   |', '> | --- |']);
  eq(['> ~~~', '> |a|', '> |-|', '|c|', '|-|', '> |d|', '> |-|'], ['> ~~~', '> |a|', '> |-|', '| c   |', '| --- |', '> | d   |', '> | --- |']);
});

test('a fence continues on more deeply quoted lines', () => {
  const doc = ['```', '> |a|', '> |-|', '> ```', '```', '|b|', '|-|'];
  eq(doc, [...doc.slice(0, 5), '| b   |', '| --- |']);
  const q = ['> ```', '> > |a|', '> > |-|', '> > ```', '> ```', '> |b|', '> |-|'];
  eq(q, [...q.slice(0, 5), '> | b   |', '> | --- |']);
});

test('quote prefixes with indentation', () => {
  eq(['   > |a|', '   > |-|'], ['   > | a   |', '   > | --- |']);
  eq(['    > |a|', '    > |-|'], ['    > |a|', '    > |-|']);
});

test('front matter is left alone', () => {
  eq(['---', 'title: a|b', '|x|', '|-|', '...', '|a|', '|-|'], ['---', 'title: a|b', '|x|', '|-|', '...', '| a   |', '| --- |']);
  eq(['---', '|a|', '|-|'], ['---', '| a   |', '| --- |']);
  eq(['', '---', '|a|', '|-|', '---'], ['', '---', '| a   |', '| --- |', '---']);
});

test('mdfmt-ignore leaves the next table alone', () => {
  eq(['<!-- mdfmt-ignore -->', '|a|', '|-|', '|1|', '', '|b|', '|-|'], ['<!-- mdfmt-ignore -->', '|a|', '|-|', '|1|', '', '| b   |', '| --- |']);
  eq(['  <!-- mdfmt-ignore -->  ', '|a|', '|-|'], ['  <!-- mdfmt-ignore -->  ', '|a|', '|-|']);
  eq(['<!-- mdfmt-ignore -->', '', '|a|', '|-|'], ['<!-- mdfmt-ignore -->', '', '| a   |', '| --- |']);
  eq(['> <!-- mdfmt-ignore -->', '> |a|', '> |-|'], ['> <!-- mdfmt-ignore -->', '> |a|', '> |-|']);
  eq(['<!-- mdfmt-ignore -->', '```', '|a|', '|-|', '```', '|b|', '|-|'], ['<!-- mdfmt-ignore -->', '```', '|a|', '|-|', '```', '| b   |', '| --- |']);
});
