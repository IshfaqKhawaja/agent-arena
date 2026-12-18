'use strict';
// One test per rule of the task (the rule number is in each test's name).
const test = require('node:test');
const assert = require('node:assert');
const { Sheet } = require('../src');

function sheet(cells = {}) {
  const s = new Sheet();
  for (const [a, t] of Object.entries(cells)) s.set(a, t);
  return s;
}
const N = (v, display = String(v)) => ({ type: 'number', value: v, display });
const T = (v) => ({ type: 'text', value: v, display: v });
const B = (v) => ({ type: 'boolean', value: v, display: v ? 'TRUE' : 'FALSE' });
const E = (code) => ({ type: 'error', value: code, display: code });
const BLANK = { type: 'blank', value: null, display: '' };

/** Each [formula, expected] evaluated in cell Z100 of a sheet holding `cells`. */
function table(rows, cells = {}) {
  for (const [formula, want] of rows) {
    const s = sheet(cells);
    s.set('Z100', formula);
    assert.deepStrictEqual(s.get('Z100'), want, `${formula} with ${JSON.stringify(cells)}`);
  }
}

test('1: get reflects every change, no recalculation step', () => {
  const s = sheet({ A1: '1', A2: '=A1*10' });
  assert.deepStrictEqual(s.get('A2'), N(10));
  s.set('A1', '4');
  assert.deepStrictEqual(s.get('A2'), N(40));
  s.set('A1', '');
  assert.deepStrictEqual(s.get('A2'), N(0));
});

test('2: addresses are case-insensitive A..ZZZ, 1..1048576; others throw', () => {
  const s = new Sheet();
  s.set('b7', 'x');
  assert.deepStrictEqual(s.get('B7'), T('x'));
  assert.strictEqual(s.input('b7'), 'x');
  s.set('ZZZ1048576', '5');
  assert.deepStrictEqual(s.get('zzz1048576'), N(5));
  s.set('AA10', '=ZZZ1048576+1');
  assert.deepStrictEqual(s.get('aa10'), N(6));
  for (const bad of ['A0', 'A01', '$A$1', 'AAAA1', 'A1048577', '1A', 'A 1', ' A1', '', 'A', 'A1:B2', 'A-1', 'A1.5']) {
    assert.throws(() => s.get(bad), Error, `get(${bad})`);
    assert.throws(() => s.set(bad, '1'), Error, `set(${bad})`);
    assert.throws(() => s.input(bad), Error, `input(${bad})`);
  }
  for (const bad of [0, -1, 1.5, 1048577, '2', NaN]) {
    assert.throws(() => s.insertRow(bad), Error, `insertRow(${bad})`);
    assert.throws(() => s.deleteRow(bad), Error, `deleteRow(${bad})`);
  }
  assert.throws(() => s.copy('A1', 'B1:C2:D3'), Error);
  assert.throws(() => s.copy('A1:A2', 'B1'), Error);
  assert.throws(() => s.copy('A1', 'B0'), Error);
});

test('3: get gives type, value and display; never -0; blank cells', () => {
  const s = sheet({ A1: '-0', A2: '=-0', A3: '=0*-1', A4: '=-A9', A5: 'hi', A6: 'true', A7: '=1/0', A8: '=ROUND(-0.4,0)' });
  for (const a of ['A1', 'A2', 'A3', 'A4', 'A8']) {
    const g = s.get(a);
    assert.deepStrictEqual(g, N(0), a);
    assert.ok(Object.is(g.value, 0), `${a} is -0`);
  }
  assert.deepStrictEqual(s.get('A5'), T('hi'));
  assert.deepStrictEqual(s.get('A6'), B(true));
  assert.deepStrictEqual(s.get('A7'), E('#DIV/0!'));
  assert.deepStrictEqual(s.get('A9'), BLANK);
  assert.deepStrictEqual(s.get('Q55'), BLANK);
});

test('4: how cell input is read', () => {
  const s = sheet({
    A1: '42', A2: "'42", A3: "'", A4: "'=1", A5: ' TrUe ', A6: 'false', A7: '  hello ', A8: 'TRUE!', A9: '=1+1',
  });
  assert.deepStrictEqual(s.get('A1'), N(42));
  assert.deepStrictEqual(s.get('A2'), T('42'));
  assert.deepStrictEqual(s.get('A3'), T(''));
  assert.deepStrictEqual(s.get('A4'), T('=1'));
  assert.deepStrictEqual(s.get('A5'), B(true));
  assert.deepStrictEqual(s.get('A6'), B(false));
  assert.deepStrictEqual(s.get('A7'), T('  hello '));
  assert.deepStrictEqual(s.get('A8'), T('TRUE!'));
  assert.deepStrictEqual(s.get('A9'), N(2));
  assert.strictEqual(s.input('A2'), "'42");
  assert.strictEqual(s.input('A5'), ' TrUe ');
  assert.strictEqual(s.input('A7'), '  hello ');
  assert.strictEqual(s.input('B1'), '');
  s.set('A1', '');
  assert.deepStrictEqual(s.get('A1'), BLANK);
  assert.strictEqual(s.input('A1'), '');
  s.set('B1', '=COUNTA(A3)');
  assert.deepStrictEqual(s.get('B1'), N(1));
});

test('5: numeric text', () => {
  const yes = { '42': 42, ' 42 ': 42, '-1.5e3': -1500, '.5': 0.5, '5.': 5, '+7': 7, '1E2': 100, '2e-1': 0.2, '007': 7, '-.25': -0.25 };
  for (const [t, v] of Object.entries(yes)) {
    const s = sheet({ A1: t });
    assert.deepStrictEqual(s.get('A1'), N(v), JSON.stringify(t));
  }
  for (const t of ['1,000', '$5', '0x10', '1e400', 'Infinity', '1e', '.', '+', '1.2.3', '\t5', '5\n', '- 5', '1 000', 'e5']) {
    const s = sheet({ A1: t });
    assert.deepStrictEqual(s.get('A1'), T(t), JSON.stringify(t));
  }
  table([['=A1+1', N(13)], ['=A2*2', E('#VALUE!')], ['=A3+0', N(1000)], ['=A4+1', E('#VALUE!')]], { A1: "' 12 ", A2: "'", A3: "'1e3", A4: "'1,000" });
});

test('6: numbers display with 15 significant digits', () => {
  table([
    ['=0.1+0.2', N(0.1 + 0.2, '0.3')],
    ['=1/3', N(1 / 3, '0.333333333333333')],
    ['=2/3', N(2 / 3, '0.666666666666667')],
    ['=10^21', N(1e21, '1e+21')],
    ['=1/10^7', N(1e-7, '1e-7')],
    ['=123456789012345678', N(123456789012345678, '123456789012346000')],
    ['=1.5', N(1.5, '1.5')],
    ['=100000*3', N(300000, '300000')],
    ['=-1/3', N(-1 / 3, '-0.333333333333333')],
  ]);
  const s = sheet({ A1: '0.30000000000000004' });
  assert.deepStrictEqual(s.get('A1'), N(0.30000000000000004, '0.3'));
  s.set('A2', '=A1=0.3');
  assert.deepStrictEqual(s.get('A2'), B(false));
});

test('7: unreadable formulas are #ERROR!, kept as typed, refer to nothing', () => {
  for (const f of ['=', '=1+', '=(1', '=1 2', '=1\t+2', '=1)', '=a1+', '=SUM(1,,2)', '=SUM()', '="abc', '=A1 B1', '=$foo', '=A$', '=1+#N/A', '=#ref!', '=1e+', '=@A1', '=foo()', '=TRUE()']) {
    const s = sheet({ A1: '1' });
    s.set('C3', f);
    assert.deepStrictEqual(s.get('C3'), E('#ERROR!'), f);
    assert.strictEqual(s.input('C3'), f, f);
  }
  table([['= 1 + 2 ', N(3)], ['=  A1', N(5)]], { A1: '5' });
  // an unreadable formula refers to no cell: no cycle with it, and it is not rewritten
  const s = sheet({ A1: '=a1+', A2: '=A1' });
  assert.deepStrictEqual(s.get('A1'), E('#ERROR!'));
  assert.deepStrictEqual(s.get('A2'), E('#ERROR!'));
  s.insertRow(1);
  assert.strictEqual(s.input('A2'), '=a1+');
  assert.strictEqual(s.input('A3'), '=A2');
  s.copy('A2', 'B5');
  assert.strictEqual(s.input('B5'), '=a1+');
});

test('8: tokens: numbers, strings, error literals, operators', () => {
  table([
    ['=1e3', N(1000)], ['=1.', N(1)], ['=.5*2', N(1)], ['=2E-1', N(0.2)], ['=1e400', E('#NUM!')], ['=1e400*0', E('#NUM!')],
    ['="say ""hi"""', T('say "hi"')], ['=""""', T('"')], ['=""', T('')], ['="a b"&"c"', T('a bc')],
    ['=#DIV/0!', E('#DIV/0!')], ['=#VALUE!', E('#VALUE!')], ['=#REF!', E('#REF!')], ['=#NAME?', E('#NAME?')],
    ['=#NUM!', E('#NUM!')], ['=#CYCLE!', E('#CYCLE!')], ['=#ERROR!', E('#ERROR!')],
    ['=1<=1', B(true)], ['=1>=2', B(false)], ['=1<>2', B(true)], ['=1< =1', E('#ERROR!')], ['=1e', E('#ERROR!')],
    ['=1.5.3', E('#ERROR!')], ['=1;2', E('#ERROR!')], ['=1%', E('#ERROR!')],
  ]);
});

test('9: words: functions, booleans, references and names', () => {
  table([
    ['=true', B(true)], ['=False', B(false)], ['=TRUE+1', N(2)],
    ['=a1', N(7)], ['=$a$1', N(7)], ['=A$1+$A1', N(14)],
    ['=foo', E('#NAME?')], ['=A0', E('#NAME?')], ['=A01', E('#NAME?')], ['=AAAA1', E('#NAME?')], ['=A1048577', E('#NAME?')],
    ['=_x1', E('#NAME?')], ['=$A', E('#ERROR!')], ['=A$0', E('#ERROR!')], ['=$foo', E('#ERROR!')],
    ['=A1(1)', E('#NAME?')], ['=sum(A1,1)', N(8)], ['=SUM (1)', E('#ERROR!')], ['=IF(1,foo,2)', E('#NAME?')],
    ['=ZZZ1048576', N(0)],
  ], { A1: '7' });
});

test('10: precedence and associativity', () => {
  table([
    ['=1+2*3^2', N(19)], ['=-2^2', N(4)], ['=2^-1', N(0.5)], ['=2^3^2', N(64)], ['=--1', N(1)], ['=-+-2', N(2)],
    ['=10-4-3', N(3)], ['=12/3/2', N(2)], ['=2*3+4*5', N(26)], ['=(1+2)*3', N(9)], ['=2^-1^2', N(0.25)],
    ['="a"&1+2', T('a3')], ['=1+2&3', T('33')], ['=1&2=12', B(false)], ['=1&2="12"', B(true)],
    ['=1<2=TRUE', B(true)], ['=3>2>1', B(true)], ['=1<2<3', B(false)], ['=-3^2*2', N(18)], ['=2*-3^2', N(18)],
    ['=-(2^2)', N(-4)], ['=0-2^2', N(-4)], ['=1-2-3&"x"', T('-4x')],
  ]);
});

test('11: function calls, case-insensitive names, arities, unknown functions', () => {
  table([
    ['=sum(1,2)', N(3)], ['=Sum(1, 2 ,3)', N(6)], ['=SUM(1,,2)', E('#ERROR!')], ['=SUM()', E('#ERROR!')],
    ['=IF(TRUE)', E('#ERROR!')], ['=IF(1,2,3,4)', E('#ERROR!')], ['=NOT(1,2)', E('#ERROR!')], ['=ROUND(1)', E('#ERROR!')],
    ['=IFERROR(1)', E('#ERROR!')], ['=LEN("a","b")', E('#ERROR!')], ['=ROUND(1,2,3)', E('#ERROR!')],
    ['=FOO(1/0)', E('#NAME?')], ['=IFERROR(FOO(1),5)', N(5)], ['=FOO(1,2,3)&"x"', E('#NAME?')], ['=1/0+FOO(1)', E('#DIV/0!')],
    ['=FOO(1)+1/0', E('#NAME?')], ['=VLOOKUP(1,2)', E('#NAME?')],
  ]);
});

test('12: ranges and their corners', () => {
  const cells = { A1: '1', A2: '2', A3: '3', B1: '10', B2: '20', B3: '30' };
  table([
    ['=SUM(A1:B3)', N(66)], ['=SUM(B3:A1)', N(66)], ['=SUM(A3:B1)', N(66)], ['=SUM(B1:A3)', N(66)],
    ['=SUM(A1 : B2)', N(33)], ['=SUM(a2:a2)', N(2)], ['=SUM(A1:B)', E('#ERROR!')], ['=SUM(A1:B2:B3)', E('#ERROR!')],
    ['=SUM(A1:1)', E('#ERROR!')], ['=1:2', E('#ERROR!')], ['=SUM(:A1)', E('#ERROR!')], ['=CONCAT(B2:A1)', T('110220')],
  ], cells);
});

test('13: references; a blank result is the number 0', () => {
  table([
    ['=A1', N(0)], ['=IF(TRUE,A1)', N(0)], ['=A1&"x"', T('x')], ['=A2', T('t')], ['=A3', B(true)], ['=A1=0', B(true)], ['=A1=""', B(true)],
    ['=IF(TRUE,A1)=0', B(true)], ['=IF(TRUE,A1)=""', B(true)], ['=IFERROR(A1,1)', N(0)],
  ], { A2: 't', A3: 'TRUE' });
  const s = sheet({ A2: '=A1', A3: '=A2&"x"' });
  assert.deepStrictEqual(s.get('A2'), N(0));
  assert.deepStrictEqual(s.get('A3'), T('0x'));
});

test('14: conversion to number', () => {
  table([
    ['=A1+1', N(1)], ['=TRUE+TRUE', N(2)], ['=FALSE*5', N(0)], ['="3"*"4"', N(12)], ['=" 2 "+1', N(3)], ['="1e1"+0', N(10)],
    ['="x"+1', E('#VALUE!')], ['=""+1', E('#VALUE!')], ['="TRUE"+1', E('#VALUE!')], ['=A2+1', N(6)], ['=A3*2', E('#VALUE!')],
    ['=-"3"', N(-3)], ['=-TRUE', N(-1)], ['=-"x"', E('#VALUE!')], ['=ROUND("2.5",0)', N(3)], ['=ROUND(TRUE,0)', N(1)],
  ], { A2: "'5", A3: 'abc' });
});

test('15: conversion to text', () => {
  table([
    ['=1/3&""', T('0.333333333333333')], ['=TRUE&FALSE', T('TRUEFALSE')], ['=A1&"|"', T('|')], ['=0.1+0.2&""', T('0.3')],
    ['=10^21&""', T('1e+21')], ['=-0&""', T('0')], ['=LEN(A2)', N(5)], ['=CONCAT(1.50,"x",TRUE)', T('1.5xTRUE')], ['=A3&""', T('2')],
  ], { A2: '=1=1&""', A3: '2.0' });
});

test('16: conversion to boolean', () => {
  table([
    ['=IF(5,"y","n")', T('y')], ['=IF(0,"y","n")', T('n')], ['=IF(-0.1,"y","n")', T('y')], ['=IF(A1,"y","n")', T('n')],
    ['=IF("true","y","n")', T('y')], ['=IF("FaLsE","y","n")', T('n')], ['=IF("yes","y","n")', E('#VALUE!')], ['=IF("","y","n")', E('#VALUE!')],
    ['=NOT("TRUE")', B(false)], ['=NOT(A1)', B(true)], ['=NOT(2)', B(false)], ['=NOT("1")', E('#VALUE!')], ['=IF(" true","y","n")', E('#VALUE!')],
  ]);
});

test('17: a range anywhere but directly in SUM/AVERAGE/MIN/MAX/COUNT/COUNTA/AND/OR/CONCAT is #VALUE!', () => {
  const cells = { A1: '1', A2: '2' };
  table([
    ['=A1:A2', E('#VALUE!')], ['=A1:A2+1', E('#VALUE!')], ['=LEN(A1:A2)', E('#VALUE!')], ['=IF(TRUE,A1:A2)', E('#VALUE!')],
    ['=IF(FALSE,A1:A2,3)', N(3)], ['=NOT(A1:A2)', E('#VALUE!')], ['=ROUND(A1:A2,0)', E('#VALUE!')], ['=IFERROR(A1:A2,"r")', T('r')],
    ['=SUM((A1:A2))', E('#VALUE!')], ['=SUM(A1:A2+0)', E('#VALUE!')], ['=COUNT((A1:A2))', N(0)], ['=COUNTA((A1:A2))', N(1)],
    ['=-A1:A2', E('#VALUE!')], ['=+A1:A2', E('#VALUE!')], ['=SUM(A1:A2)', N(3)], ['=MAX(A1:A2)', N(2)], ['=AND(A1:A2)', B(true)],
  ], cells);
});

test('18: non-finite results are #NUM!', () => {
  table([
    ['=10^400', E('#NUM!')], ['=1e308*10', E('#NUM!')], ['=-1e308*10', E('#NUM!')], ['=1e308+1e308', E('#NUM!')],
    ['=SUM(1e308,1e308)', E('#NUM!')], ['=AVERAGE(1e308,1e308)', E('#NUM!')], ['=SUM(A1:A2)', E('#NUM!')],
    ['=ROUND(1.7976931348623157e308,-308)', E('#NUM!')], ['=IFERROR(10^400,"big")', T('big')],
  ], { A1: '1e308', A2: '1e308' });
});

test('19: prefix minus converts, prefix plus does not', () => {
  table([
    ['=+"a"', T('a')], ['=+TRUE', B(true)], ['=+A1', N(0)], ['=+"3"&"x"', T('3x')], ['=-"3"&"x"', T('-3x')], ['=+A1=""', B(true)],
    ['=-A1', N(0)], ['=-A2', E('#VALUE!')], ['=+A2', T('q')], ['=-#REF!', E('#REF!')], ['=+#NUM!', E('#NUM!')],
  ], { A2: 'q' });
});

test('20: arithmetic, division by zero, powers', () => {
  table([
    ['=1/0', E('#DIV/0!')], ['=0/0', E('#DIV/0!')], ['=1/A1', E('#DIV/0!')], ['=0^-1', E('#DIV/0!')], ['=0^0', N(1)], ['=A1^0', N(1)],
    ['=(-8)^(1/3)', E('#NUM!')], ['=(-8)^3', N(-512)], ['=(-2)^-2', N(0.25)], ['=4^0.5', N(2)], ['=0^2', N(0)], ['=A1^-2', E('#DIV/0!')],
    ['=7-10', N(-3)], ['=1/8', N(0.125)],
  ]);
});

test('21: & joins text forms', () => {
  table([
    ['="a"&"b"&"c"', T('abc')], ['=1&1', T('11')], ['=A1&A1', T('')], ['=1.0&"x"', T('1x')], ['=2/3&""', T('0.666666666666667')],
    ['="x"&1/0', E('#DIV/0!')], ['=FALSE&1', T('FALSE1')],
  ]);
});

test('22: comparisons across types, blanks and case', () => {
  table([
    ['=1<"0"', B(true)], ['="z"<FALSE', B(true)], ['=1="1"', B(false)], ['=TRUE>100', B(true)], ['="abc"<TRUE', B(true)],
    ['="a"="A"', B(true)], ['="B">"a"', B(true)], ['="b"<"B"', B(false)], ['="b"<="B"', B(true)], ['="ab"<"abc"', B(true)],
    ['="Z"<"a"', B(false)], ['=FALSE<TRUE', B(true)], ['=TRUE=1', B(false)], ['=-1<0', B(true)], ['=2>10', B(false)], ['="2">"10"', B(true)],
    ['=A1=0', B(true)], ['=A1=""', B(true)], ['=A1=FALSE', B(true)], ['=A1=A2', B(true)], ['=A1<1', B(true)], ['=A1<-1', B(false)],
    ['=A1<"a"', B(true)], ['=A1<TRUE', B(true)], ['=A1>FALSE', B(false)], ['=A1="0"', B(false)], ['=A1<>0', B(false)],
    ['="É"="é"', B(true)], ['="_"<"a"', B(true)], ['="_"<"A"', B(true)], ['="["<"a"', B(true)], ['=1<>1', B(false)],
  ]);
});

test('23: error precedence in operators', () => {
  table([
    ['=1/0+#REF!', E('#DIV/0!')], ['=#REF!+1/0', E('#REF!')], ['="a"+1/0', E('#DIV/0!')], ['="a"+"b"', E('#VALUE!')],
    ['=1/0&#NAME?', E('#DIV/0!')], ['=foo&1/0', E('#NAME?')], ['="x"<#NUM!', E('#NUM!')], ['=#VALUE!=#VALUE!', E('#VALUE!')],
    ['="a"*(1/0)', E('#DIV/0!')], ['=1+"a"', E('#VALUE!')], ['=-(1/0)', E('#DIV/0!')], ['=A1+A2', E('#NUM!')], ['=A2+A1', E('#REF!')],
  ], { A1: '=#NUM!', A2: '=#REF!' });
});

test('24: reference arguments versus value arguments', () => {
  const cells = { A1: '5', A2: 'x', A3: 'TRUE', A4: "'7" };
  table([
    ['=SUM(A2)', N(0)], ['=SUM((A2))', E('#VALUE!')], ['=SUM(A2&"")', E('#VALUE!')], ['=SUM(A3)', N(0)], ['=SUM((A3))', N(1)],
    ['=SUM(+A3)', N(1)], ['=SUM(A4)', N(0)], ['=SUM((A4))', N(7)], ['=SUM( A4 )', N(0)], ['=COUNT(A4)', N(0)], ['=COUNT((A4))', N(1)],
    ['=SUM(A1:A4)', N(5)], ['=SUM(A1,(A1))', N(10)], ['=CONCAT(A1:A4)', T('5xTRUE7')], ['=AND(A2)', E('#VALUE!')], ['=AND((A2))', E('#VALUE!')],
    ['=AND(A3,A2)', B(true)],
  ], cells);
});

test('25: SUM, AVERAGE, MIN, MAX', () => {
  const cells = { A1: '1', A2: 'text', A3: 'TRUE', A5: '4', B1: '=1/0', B2: '=#REF!', C1: "'3", C2: '-2' };
  table([
    ['=SUM(A1:A5)', N(5)], ['=SUM(A1:A5,TRUE,"3")', N(9)], ['=SUM("x")', E('#VALUE!')], ['=SUM(A1:A5,"x")', E('#VALUE!')],
    ['=SUM(A1:B2)', E('#DIV/0!')], ['=SUM(B2:A1)', E('#DIV/0!')], ['=SUM(B2,B1)', E('#REF!')], ['=SUM("x",B1)', E('#VALUE!')], ['=SUM(B1,"x")', E('#DIV/0!')],
    ['=SUM(A9)', N(0)], ['=SUM(IF(TRUE,A9))', N(0)], ['=SUM(0.1,0.2)', N(0.1 + 0.2, '0.3')], ['=SUM(C1)', N(0)], ['=SUM(C1,C2)', N(-2)],
    ['=AVERAGE(A1:A5)', N(2.5)], ['=AVERAGE(A2:A3)', E('#DIV/0!')], ['=AVERAGE(A1:A5,TRUE)', N(2)], ['=AVERAGE(A9:A10)', E('#DIV/0!')],
    ['=AVERAGE(1,2,4)', N(7 / 3, '2.33333333333333')], ['=AVERAGE(IF(TRUE,A9),3)', N(3)],
    ['=MIN(A1:A5)', N(1)], ['=MAX(A1:A5)', N(4)], ['=MIN(A2:A3)', N(0)], ['=MAX(A2:A3)', N(0)], ['=MAX(A2:A3,-5)', N(-5)],
    ['=MIN(A1:A5,C2)', N(-2)], ['=MAX(TRUE,0.5)', N(1)], ['=MIN("7",8)', N(7)], ['=MAX(A1:B1)', E('#DIV/0!')], ['=MIN(A9)', N(0)],
  ], cells);
});

test('26: COUNT', () => {
  const cells = { A1: '1', A2: 'text', A3: 'TRUE', A4: "'5", A5: '=1/0', A6: '=2', A7: "'" };
  table([
    ['=COUNT(A1:A8)', N(2)], ['=COUNT(1,TRUE,"5","x","",A9)', N(3)], ['=COUNT(1/0)', N(0)], ['=COUNT(A5,#REF!,FOO(1))', N(0)],
    ['=COUNT(A3)', N(0)], ['=COUNT((A3))', N(1)], ['=COUNT(" 5 ")', N(1)], ['=COUNT(IF(TRUE,A9))', N(0)], ['=COUNT(A1,A1:A2)', N(2)],
  ], cells);
});

test('27: COUNTA', () => {
  const cells = { A1: '1', A2: 'text', A3: 'TRUE', A4: "'", A5: '=1/0', A6: '=""', A8: '=A9' };
  table([
    ['=COUNTA(A1:A9)', N(7)], ['=COUNTA(A9,"",1/0,FALSE)', N(3)], ['=COUNTA(IF(TRUE,A9))', N(0)], ['=COUNTA(A9:A10)', N(0)],
    ['=COUNTA(#REF!)', N(1)], ['=COUNTA(A1,A1)', N(2)], ['=COUNTA((A9))', N(0)], ['=COUNTA(FOO(1))', N(1)],
  ], cells);
});

test('28: IF is lazy', () => {
  table([
    ['=IF(TRUE,1,1/0)', N(1)], ['=IF(FALSE,1/0,2)', N(2)], ['=IF(FALSE,1)', B(false)], ['=IF(TRUE,FOO(1),1)', E('#NAME?')],
    ['=IF(FALSE,FOO(1),"ok")', T('ok')], ['=IF(1/0,1,2)', E('#DIV/0!')], ['=IF("x",1,2)', E('#VALUE!')], ['=IF(A1,1)', B(false)],
    ['=IF(TRUE,A1)&"!"', T('!')], ['=IF(1,"a","b")&IF(0,"a","b")', T('ab')], ['=IF(TRUE,bad,2)', E('#NAME?')], ['=IF(FALSE,bad,2)', N(2)],
  ]);
});

test('29: IFERROR', () => {
  table([
    ['=IFERROR(1/0,"z")', T('z')], ['=IFERROR(5,1/0)', N(5)], ['=IFERROR(#REF!,#NAME?)', E('#NAME?')], ['=IFERROR(A1,1)', N(1)],
    ['=IFERROR(A2,1)', N(1)], ['=IFERROR("x"+1,2)', N(2)], ['=IFERROR(A9,3)', N(0)], ['=IFERROR(IFERROR(1/0,#NUM!),7)', N(7)],
  ], { A1: '=1/0', A2: '=a1+' });
  const s = sheet({ A1: '=A2', A2: '=A1', B1: '=IFERROR(A1,"cyc")', B2: '=IFERROR(A1+1,A1)' });
  assert.deepStrictEqual(s.get('B1'), T('cyc'));
  assert.deepStrictEqual(s.get('B2'), E('#CYCLE!'));
});

test('30: AND and OR', () => {
  const cells = { A1: 'TRUE', A2: '0', A3: 'text', A5: '2', B1: '=1/0', C1: 'x', C2: 'FALSE' };
  table([
    ['=AND(A1:A5)', B(false)], ['=OR(A1:A5)', B(true)], ['=AND(A1,A5)', B(true)], ['=OR(A2,A3)', B(false)], ['=AND(A3:A4)', E('#VALUE!')],
    ['=AND(FALSE,1/0)', E('#DIV/0!')], ['=OR(TRUE,B1)', E('#DIV/0!')], ['=AND(B1,"x")', E('#DIV/0!')], ['=AND("x",B1)', E('#VALUE!')],
    ['=AND("true",1)', B(true)], ['=OR("false",0)', B(false)], ['=AND(IF(TRUE,A4))', E('#VALUE!')], ['=OR(IF(TRUE,A4),1)', B(true)],
    ['=AND(C1:C2)', B(false)], ['=OR(C1)', E('#VALUE!')], ['=OR(1/0,TRUE)', E('#DIV/0!')], ['=AND(TRUE,TRUE,"FALSE")', B(false)],
  ], cells);
});

test('31: NOT', () => {
  table([['=NOT(TRUE)', B(false)], ['=NOT(0)', B(true)], ['=NOT(A1)', B(true)], ['=NOT(1/0)', E('#DIV/0!')], ['=NOT("x")', E('#VALUE!')], ['=NOT(NOT(3))', B(true)]]);
});

test('32: ROUND', () => {
  table([
    ['=ROUND(2.675,2)', N(2.68)], ['=ROUND(1.005,2)', N(1.01)], ['=ROUND(-2.5,0)', N(-3)], ['=ROUND(2.5,0)', N(3)], ['=ROUND(1234.5,-2)', N(1200)],
    ['=ROUND(5,-1)', N(10)], ['=ROUND(4,-1)', N(0)], ['=ROUND(0.3,5)', N(0.3)], ['=ROUND(-1.45,1)', N(-1.5)], ['=ROUND(1.2345,2.9)', N(1.23)],
    ['=ROUND(1.2345,-0.9)', N(1)], ['=ROUND(155,-1.5)', N(160)], ['=ROUND(0.000000123456,8)', N(1.2e-7, '1.2e-7')], ['=ROUND(1/3,3)', N(0.333)],
    ['=ROUND(999.5,0)', N(1000)], ['=ROUND(-0.05,1)', N(-0.1)], ['=ROUND(7,100)', N(7)], ['=ROUND(7,-100)', N(0)], ['=ROUND(8.345,2)', N(8.35)],
    ['=ROUND(1/0,#REF!)', E('#DIV/0!')], ['=ROUND("x",1/0)', E('#DIV/0!')], ['=ROUND("x","y")', E('#VALUE!')], ['=ROUND(1,"y")', E('#VALUE!')],
    ['=ROUND(A1,0)', N(0)], ['=ROUND(2.5,A1)', N(3)], ['=ROUND(10^21+0.5,0)', N(1e21, '1e+21')],
  ]);
});

test('33: CONCAT', () => {
  const cells = { A1: 'a', B1: '1', A2: 'TRUE', B2: '=1/3', B3: '=1/0' };
  table([
    ['=CONCAT(A1:B2)', T('a1TRUE0.333333333333333')], ['=CONCAT(B2:A1)', T('a1TRUE0.333333333333333')], ['=CONCAT(A1,"-",A9,"-",B1)', T('a--1')],
    ['=CONCAT(A1:B3)', E('#DIV/0!')], ['=CONCAT(#REF!,B3)', E('#REF!')], ['=CONCAT(1.50)', T('1.5')], ['=CONCAT(A9)', T('')], ['=CONCAT(A1:A3)', T('aTRUE')],
  ], cells);
});

test('34: LEN', () => {
  table([
    ['=LEN("hello")', N(5)], ['=LEN(A1)', N(0)], ['=LEN(1/3)', N(17)], ['=LEN(TRUE)', N(4)], ['=LEN(1/0)', E('#DIV/0!')], ['=LEN("é")', N(1)],
    ['=LEN("😀")', N(2)], ['=LEN(A2)', N(4)], ['=LEN(-0)', N(1)], ['=LEN(1e21)', N(5)],
  ], { A2: ' ab ' });
});

test('35: blank value arguments', () => {
  const blank = 'IF(TRUE,A9)';
  table([
    [`=SUM(${blank},1)`, N(1)], [`=AVERAGE(${blank},4)`, N(4)], [`=AVERAGE(${blank})`, E('#DIV/0!')], [`=MIN(${blank},3)`, N(3)], [`=MAX(${blank},-3)`, N(-3)],
    [`=AND(${blank},TRUE)`, B(true)], [`=OR(${blank})`, E('#VALUE!')], [`=COUNT(${blank})`, N(0)], [`=COUNTA(${blank})`, N(0)],
    [`=CONCAT("a",${blank},"b")`, T('ab')], [`=LEN(${blank})`, N(0)],
  ]);
});

test('36: accepted numbers of arguments', () => {
  const I = Infinity;
  const ok = { SUM: [1, I], AVERAGE: [1, I], MIN: [1, I], MAX: [1, I], COUNT: [1, I], COUNTA: [1, I], AND: [1, I], OR: [1, I], CONCAT: [1, I], IF: [2, 3], IFERROR: [2, 2], ROUND: [2, 2], NOT: [1, 1], LEN: [1, 1] };
  for (const [fn, [lo, hi]] of Object.entries(ok)) {
    for (let n = 1; n <= 6; n++) {
      const s = sheet({ A1: `=${fn}(${Array(n).fill('1').join(',')})` });
      const g = s.get('A1');
      if (n < lo || n > hi) assert.deepStrictEqual(g, E('#ERROR!'), `${fn} with ${n}`);
      else assert.notStrictEqual(g.value, '#ERROR!', `${fn} with ${n}`);
    }
  }
});

test('37: a formula refers to every cell it names, evaluated or not', () => {
  for (const f of ['=IF(FALSE,A1,1)', '=IF(TRUE,1,A1)', '=IFERROR(1,A1)', '=FOO(A1)', '=COUNT(A1:B2)', '=COUNTA(B2:A1)', '=SUM(A1:A1)', '=IF(TRUE,1,SUM(A1:C3))']) {
    const s = sheet({ A1: f });
    assert.deepStrictEqual(s.get('A1'), E('#CYCLE!'), f);
  }
  const s = sheet({ A1: '=IF(FALSE,B1,1)', B1: '=A1' });
  assert.deepStrictEqual(s.get('A1'), E('#CYCLE!'));
  assert.deepStrictEqual(s.get('B1'), E('#CYCLE!'));
});

test('38: every cell in a cycle, and only those, is #CYCLE!', () => {
  const s = sheet({
    A1: '=B1+1', B1: '=C1+1', C1: '=A1+1', // cycle
    D1: '=A1+1', D2: '=IFERROR(D1,"caught")', D3: '=1/0+A1', D4: '=COUNT(A1:C1)', D5: '=COUNTA(A1:C1)', D6: '=IF(TRUE,5,A1)',
    E1: '=E1', E2: '=E1&"x"', F1: '=SUM(F2:F3)', F3: '=F1', F4: '=F3',
    G1: '=IF(TRUE,1,G1)', G2: '=IFERROR(G2,0)', G3: '=G4', G4: '=SUM(G3,1/0)',
  });
  for (const a of ['A1', 'B1', 'C1', 'E1', 'F1', 'F3', 'G1', 'G2', 'G3', 'G4']) assert.deepStrictEqual(s.get(a), E('#CYCLE!'), a);
  assert.deepStrictEqual(s.get('D1'), E('#CYCLE!'));
  assert.deepStrictEqual(s.get('D2'), T('caught'));
  assert.deepStrictEqual(s.get('D3'), E('#DIV/0!'));
  assert.deepStrictEqual(s.get('D4'), N(0));
  assert.deepStrictEqual(s.get('D5'), N(3));
  assert.deepStrictEqual(s.get('D6'), N(5));
  assert.deepStrictEqual(s.get('E2'), E('#CYCLE!'));
  assert.deepStrictEqual(s.get('F4'), E('#CYCLE!'));
  // two cycles joined by a one-way link: both are cycles, the link's target is not part of the first
  const t = sheet({ A1: '=A2', A2: '=A1+B1', B1: '=B2', B2: '=B1', C1: '=B1', C2: '=C1' });
  for (const a of ['A1', 'A2', 'B1', 'B2']) assert.deepStrictEqual(t.get(a), E('#CYCLE!'), a);
  t.set('B2', '7');
  assert.deepStrictEqual(t.get('B1'), N(7));
  assert.deepStrictEqual(t.get('C2'), N(7));
  assert.deepStrictEqual(t.get('A1'), E('#CYCLE!'));
  // a cell not in the cycle reading through a range that includes a cycle
  const u = sheet({ A1: '=A2', A2: '=A1', A3: '1', B1: '=SUM(A3:A3)', B2: '=SUM(A1:A3)', B3: '=COUNTA(A1:A3)' });
  assert.deepStrictEqual(u.get('B1'), N(1));
  assert.deepStrictEqual(u.get('B2'), E('#CYCLE!'));
  assert.deepStrictEqual(u.get('B3'), N(3));
});

test('39: edits break cycles and update every dependent', () => {
  const s = sheet({ A1: '=B1', B1: '=A1', C1: '=A1*2', D1: '=C1+1', E1: '=IF(D1>10,"big","small")' });
  assert.deepStrictEqual(s.get('E1'), E('#CYCLE!'));
  s.set('B1', '7');
  assert.deepStrictEqual(s.get('A1'), N(7));
  assert.deepStrictEqual(s.get('D1'), N(15));
  assert.deepStrictEqual(s.get('E1'), T('big'));
  s.set('B1', '2');
  assert.deepStrictEqual(s.get('E1'), T('small'));
  s.set('B1', '=E1');
  for (const a of ['A1', 'B1', 'C1', 'D1', 'E1']) assert.deepStrictEqual(s.get(a), E('#CYCLE!'), a);
  s.set('A1', '');
  assert.deepStrictEqual(s.get('E1'), T('small'));
  assert.deepStrictEqual(s.get('B1'), T('small'));
  assert.deepStrictEqual(s.get('A1'), BLANK);
  // a value that was read before an edit is not kept: a long diamond
  const t = sheet({ A1: '1', B1: '=A1', B2: '=A1', C1: '=B1+B2', D1: '=SUM(C1:C1)*2', E1: '=D1&""' });
  assert.deepStrictEqual(t.get('E1'), T('4'));
  t.set('A1', '10');
  assert.deepStrictEqual(t.get('E1'), T('40'));
  t.set('C2', '5');
  t.set('D1', '=SUM(C1:C2)*2');
  assert.deepStrictEqual(t.get('E1'), T('50'));
  t.set('C2', '6');
  assert.deepStrictEqual(t.get('E1'), T('52'));
});

test('40: a chain of 10000 formulas', () => {
  const s = new Sheet();
  s.set('A1', '1');
  for (let i = 2; i <= 10000; i++) s.set(`A${i}`, `=A${i - 1}+1`);
  assert.deepStrictEqual(s.get('A10000'), N(10000));
  s.set('A1', '-5');
  assert.deepStrictEqual(s.get('A10000'), N(9994));
  s.set('A1', '=A10000');
  assert.deepStrictEqual(s.get('A5000'), E('#CYCLE!'));
  s.set('A1', '0');
  assert.deepStrictEqual(s.get('A5000'), N(4999));
});

test('41: copy shifts relative references', () => {
  const s = sheet({ A1: '1', A2: '2', B1: '10', B2: '20', C1: '=a1+$B$1+A$1+$a1', D1: '=SUM(A1:B2)', E1: 'text', F1: '=1+', G1: "'=A1" });
  s.copy('C1', 'C2');
  assert.strictEqual(s.input('C2'), '=A2+$B$1+A$1+$A2');
  assert.deepStrictEqual(s.get('C2'), N(2 + 10 + 1 + 2));
  s.copy('C1', 'D3:E4');
  assert.strictEqual(s.input('D3'), '=B3+$B$1+B$1+$A3');
  assert.strictEqual(s.input('E4'), '=C4+$B$1+C$1+$A4');
  assert.strictEqual(s.input('E3'), '=C3+$B$1+C$1+$A3');
  s.copy('D1', 'F2');
  assert.strictEqual(s.input('F2'), '=SUM(C2:D3)');
  s.copy('C1', 'B1');
  assert.strictEqual(s.input('B1'), '=#REF!+$B$1+#REF!+$A1');
  assert.deepStrictEqual(s.get('B1'), E('#CYCLE!')); // $B$1 is the cell itself
  s.copy('D1', 'C1');
  assert.strictEqual(s.input('C1'), '=SUM(#REF!)');
  s.copy('D1', 'D2');
  assert.strictEqual(s.input('D2'), '=SUM(A2:B3)');
  s.copy('E1', 'H1:H2');
  assert.strictEqual(s.input('H2'), 'text');
  s.copy('F1', 'H3');
  assert.strictEqual(s.input('H3'), '=1+');
  assert.deepStrictEqual(s.get('H3'), E('#ERROR!'));
  s.copy('G1', 'H4');
  assert.deepStrictEqual(s.get('H4'), T('=A1'));
  s.copy('Z50', 'H1:H4');
  for (const a of ['H1', 'H2', 'H3', 'H4']) assert.deepStrictEqual(s.get(a), BLANK);
  // the source is read before anything is written, also when it is inside the target
  const t = sheet({ B2: '=A1+1', A1: '5' });
  t.copy('B2', 'B1:C3');
  assert.strictEqual(t.input('B2'), '=A1+1');
  assert.strictEqual(t.input('B1'), '=#REF!+1');
  assert.strictEqual(t.input('C3'), '=B2+1');
  assert.deepStrictEqual(t.get('C3'), N(7));
  // off the sheet at the far edges
  const u = sheet({ A1: '=ZZZ1+A1048576', B1: '=SUM(A1:A2)' });
  u.copy('A1', 'B2');
  assert.strictEqual(u.input('B2'), '=#REF!+#REF!');
  u.copy('B1', 'B1048576');
  assert.strictEqual(u.input('B1048576'), '=SUM(#REF!)');
  u.copy('B1', 'B1048575');
  assert.strictEqual(u.input('B1048575'), '=SUM(A1048575:A1048576)');
  // a reversed range copies corner by corner and keeps its order
  const w = sheet({ C3: '=SUM(B2:$A$1)' });
  w.copy('C3', 'D5');
  assert.strictEqual(w.input('D5'), '=SUM(C4:$A$1)');
});

test('42: insertRow', () => {
  const s = sheet({ A1: '1', A2: '2', A3: '3', A4: '4', B1: '=SUM(A1:A3)', B2: '=A2+$A$3+A$4', B5: '=SUM(A3:A1)', C1: '=A4' });
  s.insertRow(3);
  assert.deepStrictEqual(s.get('A3'), BLANK);
  assert.deepStrictEqual(s.get('A4'), N(3));
  assert.strictEqual(s.input('B1'), '=SUM(A1:A4)');
  assert.strictEqual(s.input('B2'), '=A2+$A$4+A$5');
  assert.strictEqual(s.input('B6'), '=SUM(A4:A1)');
  assert.strictEqual(s.input('B5'), '');
  assert.strictEqual(s.input('C1'), '=A5');
  assert.deepStrictEqual(s.get('B1'), N(6));
  assert.deepStrictEqual(s.get('B2'), N(9));
  s.insertRow(5);
  assert.strictEqual(s.input('B1'), '=SUM(A1:A4)');
  assert.strictEqual(s.input('C1'), '=A6');
  s.insertRow(1);
  assert.strictEqual(s.input('B2'), '=SUM(A2:A5)');
  assert.deepStrictEqual(s.get('B2'), N(6));
  // the last row
  const t = sheet({ A1048576: 'last', A1048575: 'before', B1: '=A1048576', B2: '=SUM(A1048575:A1048576)', B3: '=SUM(A1:A1048575)', B4: '=A1048575' });
  t.insertRow(1048575);
  assert.deepStrictEqual(t.get('A1048576'), T('before'));
  assert.deepStrictEqual(t.get('A1048575'), BLANK);
  assert.strictEqual(t.input('B1'), '=#REF!');
  assert.strictEqual(t.input('B2'), '=SUM(#REF!)');
  assert.strictEqual(t.input('B3'), '=SUM(A1:A1048576)');
  assert.strictEqual(t.input('B4'), '=A1048576');
  assert.deepStrictEqual(t.get('B4'), T('before'));
});

test('43: deleteRow', () => {
  const s = sheet({ A1: '1', A2: '2', A3: '3', A4: '4', B1: '=SUM(A1:A3)', B2: '=A3+$A$4', B6: '=SUM(A3:A3)+A2', C1: '=SUM(A3:A4)', C2: '=SUM(B4:A2)', C3: '=SUM(A4:B2)' });
  s.deleteRow(3);
  assert.strictEqual(s.input('B1'), '=SUM(A1:A2)');
  assert.strictEqual(s.input('B2'), '=#REF!+$A$3');
  assert.strictEqual(s.input('B5'), '=SUM(#REF!)+A2');
  assert.strictEqual(s.input('C1'), '=SUM(A3:A3)');
  assert.strictEqual(s.input('C2'), '=SUM(B3:A2)');
  assert.strictEqual(s.input('C3'), '');
  assert.deepStrictEqual(s.get('A3'), N(4));
  assert.deepStrictEqual(s.get('B1'), N(3));
  assert.deepStrictEqual(s.get('B2'), E('#REF!'));
  assert.deepStrictEqual(s.get('B5'), E('#REF!'));
  assert.deepStrictEqual(s.get('C1'), N(4));
  for (const [range, n, want] of [
    ['A1:A3', 1, 'A1:A2'], ['A1:A3', 2, 'A1:A2'], ['A1:A3', 3, 'A1:A2'], ['A3:A1', 1, 'A2:A1'], ['A3:A1', 3, 'A2:A1'],
    ['B4:A2', 4, 'B3:A2'], ['A2:B4', 2, 'A2:B3'], ['A2:B2', 2, '#REF!'], ['$A$2:$A$5', 1, '$A$1:$A$4'], ['A5:A6', 1, 'A4:A5'], ['A5:A6', 7, 'A5:A6'],
  ]) {
    const t = sheet({ Z20: `=COUNTA(${range})` });
    t.deleteRow(n);
    assert.strictEqual(t.input('Z19'), `=COUNTA(${want})`, `${range} minus row ${n}`);
  }
});

test('44: how formula text is rewritten', () => {
  const s = sheet({ A1: '=sum(a1:$b$2) + "a1" &foo&  if(true,c3 , d4)', A2: '=SUM(A3 : B3)+1', A3: '=  $c$3&a5' });
  assert.strictEqual(s.input('A1'), '=sum(A1:$B$2) + "a1" &foo&  if(true,C3 , D4)');
  assert.strictEqual(s.input('A3'), '=  $C$3&A5');
  s.deleteRow(3);
  assert.strictEqual(s.input('A2'), '=SUM(#REF!)+1');
  assert.deepStrictEqual(s.get('A2'), E('#REF!'));
  assert.strictEqual(s.input('A1'), '=sum(A1:$B$2) + "a1" &foo&  if(true,#REF! , D3)');
  const t = sheet({ A1: '=a2:b3', A2: '=B3:a2' });
  assert.strictEqual(t.input('A1'), '=A2:B3');
  assert.strictEqual(t.input('A2'), '=B3:A2');
  t.set('C1', '=IFERROR(a9,0)');
  t.deleteRow(9);
  assert.strictEqual(t.input('C1'), '=IFERROR(#REF!,0)');
  assert.deepStrictEqual(t.get('C1'), N(0));
  t.set('C2', '=COUNT(a9)+COUNTA(b9)');
  t.deleteRow(9);
  assert.strictEqual(t.input('C2'), '=COUNT(#REF!)+COUNTA(#REF!)');
  assert.deepStrictEqual(t.get('C2'), N(1));
});

test('45: rewriting depends on the rows referred to, not on where the formula is', () => {
  const s = sheet({ A5: '=A1+A9', A1: '1', A9: '9', B9: '=A5*2' });
  s.insertRow(3);
  assert.strictEqual(s.input('A6'), '=A1+A10');
  assert.strictEqual(s.input('B10'), '=A6*2');
  assert.deepStrictEqual(s.get('B10'), N(20));
  s.deleteRow(2);
  assert.strictEqual(s.input('A5'), '=A1+A9');
  assert.strictEqual(s.input('B9'), '=A5*2');
  s.deleteRow(1);
  assert.strictEqual(s.input('A4'), '=#REF!+A8');
  assert.deepStrictEqual(s.get('B8'), E('#REF!'));
  s.insertRow(1);
  assert.strictEqual(s.input('A5'), '=#REF!+A9');
});

test('46: move cuts and pastes, rewriting references', () => {
  const s = sheet({
    A1: '1', A2: '2', B1: '=SUM(A1:A2)+$A$1', B2: '=A2*10', C1: '=B1', D1: '=SUM(A1:A3)', A3: '9', E1: '=A3', E2: '=SUM(A3:B3)', E3: '=SUM(A3:A4)',
  });
  s.move('A1:B1', 'A3');
  assert.deepStrictEqual(s.get('A3'), N(1));
  assert.deepStrictEqual(s.get('A1'), BLANK);
  assert.deepStrictEqual(s.get('B1'), BLANK);
  assert.strictEqual(s.input('B3'), '=SUM(A1:A2)+$A$3');
  assert.strictEqual(s.input('C1'), '=B3');
  assert.strictEqual(s.input('D1'), '=SUM(A1:A3)');
  assert.strictEqual(s.input('E1'), '=#REF!');
  assert.strictEqual(s.input('E2'), '=SUM(#REF!)');
  assert.strictEqual(s.input('E3'), '=SUM(A3:A4)');
  assert.strictEqual(s.input('B2'), '=A2*10');
  assert.deepStrictEqual(s.get('B3'), N(3));
  assert.deepStrictEqual(s.get('C1'), N(3));
  assert.deepStrictEqual(s.get('D1'), N(3));
  // a range wholly inside the source moves; $ makes no difference
  const t = sheet({ B2: '1', C3: '2', A1: '=SUM($B$2:C3)+COUNT(B2)', D4: '=COUNTA(B2:D4)', A9: '=SUM(C3:B2)' });
  t.move('B2:C3', 'E6');
  assert.strictEqual(t.input('A1'), '=SUM($E$6:F7)+COUNT(E6)');
  assert.strictEqual(t.input('D4'), '=COUNTA(B2:D4)');
  assert.strictEqual(t.input('A9'), '=SUM(F7:E6)');
  assert.deepStrictEqual(t.get('A1'), N(4));
  assert.deepStrictEqual(t.get('F7'), N(2));
  // overlapping source and destination; moved formulas keep pointing outside
  const u = sheet({ A1: '=A2+B1', A2: '5', B1: '7', C1: '=A1', C2: '=A3', C3: '=A2' });
  u.move('A1:A2', 'A2');
  assert.strictEqual(u.input('A2'), '=A3+B1');
  assert.deepStrictEqual(u.get('A3'), N(5));
  assert.deepStrictEqual(u.get('A2'), N(12));
  assert.deepStrictEqual(u.get('A1'), BLANK);
  assert.strictEqual(u.input('C1'), '=A2');
  assert.strictEqual(u.input('C2'), '=#REF!');
  assert.strictEqual(u.input('C3'), '=A3');
  // a blank source cell clears its destination; unreadable formulas move unchanged
  const w = sheet({ A1: '=1+', C1: 'old', C2: 'old2', D1: '=A1' });
  w.move('A1:A2', 'C1');
  assert.strictEqual(w.input('C1'), '=1+');
  assert.deepStrictEqual(w.get('C2'), BLANK);
  assert.strictEqual(w.input('D1'), '=C1');
  assert.deepStrictEqual(w.get('D1'), E('#ERROR!'));
  // a move that does not fit throws and changes nothing; a move onto itself changes nothing
  const x = sheet({ A1: '1', B1: '=A1' });
  assert.throws(() => x.move('A1:A2', 'A1048576'), Error);
  assert.throws(() => x.move('A1', 'B1:B2'), Error);
  assert.strictEqual(x.input('A1'), '1');
  assert.strictEqual(x.input('B1'), '=A1');
  x.move('A1', 'A1');
  assert.strictEqual(x.input('B1'), '=A1');
  assert.deepStrictEqual(x.get('B1'), N(1));
  x.move('A1', 'ZZZ1048576');
  assert.strictEqual(x.input('B1'), '=ZZZ1048576');
  assert.deepStrictEqual(x.get('B1'), N(1));
});

test('47: COUNTIF and SUMIF arguments', () => {
  const cells = { A1: '1', A2: '2', A3: '3', B1: '>1', B2: '=1/0' };
  table([
    ['=COUNTIF(A1:A3,">1")', N(2)], ['=COUNTIF(A1:A3,B1)', N(2)], ['=COUNTIF((A1:A3),">1")', E('#VALUE!')], ['=COUNTIF(A1,1)', N(1)],
    ['=COUNTIF(5,5)', E('#VALUE!')], ['=COUNTIF(A1:A3,B2)', E('#DIV/0!')], ['=COUNTIF(5,1/0)', E('#VALUE!')], ['=COUNTIF(A1:A3,A1:A2)', E('#VALUE!')],
    ['=SUMIF(A1:A3,">1")', N(5)], ['=SUMIF(A1:A3,">1",(C1))', E('#VALUE!')], ['=SUMIF(A1:A3,">1",1)', E('#VALUE!')], ['=SUMIF(A1:A3+0,1)', E('#VALUE!')],
    ['=COUNTIF(A1:A3)', E('#ERROR!')], ['=SUMIF(A1:A3,1,C1,D1)', E('#ERROR!')], ['=countif(a1:a3,"<3")', N(2)],
  ], cells);
});

test('48: criteria', () => {
  const cells = {
    A1: '5', A2: 'apple', A3: 'Apricot', A4: 'TRUE', A5: '=1/0', A6: "'", A8: "'5", A9: 'a*b', A10: '-1', A11: 'FALSE', A12: 'b?', A13: 'x~',
  };
  table([
    ['=COUNTIF(A1:A13,">3")', N(1)], ['=COUNTIF(A1:A13,5)', N(1)], ['=COUNTIF(A1:A13,"5")', N(1)], ['=COUNTIF(A1:A13,"=5")', N(1)],
    ['=COUNTIF(A1:A13,"<>5")', N(12)], ['=COUNTIF(A1:A13,"<0")', N(1)], ['=COUNTIF(A1:A13,"<= 5 ")', N(2)], ['=COUNTIF(A1:A13,"a*")', N(3)],
    ['=COUNTIF(A1:A13,"A?P*")', N(1)], ['=COUNTIF(A1:A13,"*")', N(7)], ['=COUNTIF(A1:A13,"?")', N(1)], ['=COUNTIF(A1:A13,"")', N(2)],
    ['=COUNTIF(A1:A13,"=")', N(2)], ['=COUNTIF(A1:A13,"<>")', N(11)], ['=COUNTIF(A1:A13,A7)', N(2)], ['=COUNTIF(A1:A13,TRUE)', N(1)],
    ['=COUNTIF(A1:A13,"true")', N(1)], ['=COUNTIF(A1:A13,"<>TRUE")', N(12)], ['=COUNTIF(A1:A13,">FALSE")', N(1)], ['=COUNTIF(A1:A13,"<=true")', N(2)],
    ['=COUNTIF(A1:A13,"a~*b")', N(1)], ['=COUNTIF(A1:A13,"a*b")', N(1)], ['=COUNTIF(A1:A13,"b~?")', N(1)], ['=COUNTIF(A1:A13,"b?")', N(1)],
    ['=COUNTIF(A1:A13,"x~")', N(1)], ['=COUNTIF(A1:A13,"x~~")', N(1)], ['=COUNTIF(A1:A13,"<b")', N(5)], ['=COUNTIF(A1:A13,">a*b")', N(4)],
    ['=COUNTIF(A1:A13,">=apple")', N(4)], ['=COUNTIF(A1:A13,"<>a*")', N(10)], ['=COUNTIF(A1:A13,"<>#DIV/0!")', N(13)], ['=COUNTIF(A1:A13,"#DIV/0!")', N(0)],
    ['=COUNTIF(A1:A13,"==5")', N(0)], ['=COUNTIF(A1:A13,"=5")+COUNTIF(A1:A13,"<>5")', N(13)], ['=COUNTIF(A1:A13,"<5")', N(1)],
    ['=COUNTIF(A1:A13,0)', N(0)], ['=COUNTIF(A1:A13,"<>0")', N(13)], ['=COUNTIF(A1:A13,"> 4")', N(1)], ['=COUNTIF(A1:A13,"> x")', N(6)],
  ], cells);
});

test('49: SUMIF sums from a sum range sized like the range', () => {
  const cells = { A1: '1', A2: '2', A3: '3', A4: 'x', B1: '10', B2: '20', B3: '30', B4: '40', C2: '=1/0', D5: '100', D6: '200', D7: 'text' };
  table([
    ['=SUMIF(A1:A4,">1",B1:B4)', N(50)], ['=SUMIF(A1:A4,">1",B1)', N(50)], ['=SUMIF(A1:A4,">1",B1:B2)', N(50)], ['=SUMIF(A1:A4,">1",B9:B1)', N(50)],
    ['=SUMIF(A1:A4,"x",B1:C9)', N(40)], ['=SUMIF(A1:A4,"<>",B1)', N(100)], ['=SUMIF(A1:A4,">0",C1)', E('#DIV/0!')], ['=SUMIF(A1:A4,"<2",C1)', N(0)],
    ['=SUMIF(A1:A3,">0",D5)', N(300)], ['=SUMIF(A1:A4,"<>2")', N(4)], ['=SUMIF(A1:A4,"*",B1)', N(40)], ['=SUMIF(A2:B3,">=3",C9)', N(0)],
    ['=SUMIF(A1:A4,">0",ZZZ1048576)', N(0)], ['=SUMIF(A1:A3,">0",D6)', N(200)], ['=SUMIF(A1:A4,1,B1)+SUMIF(A1:A4,"<>1",B1)', N(100)],
    ['=SUMIF(A1:B4,">1",A1)', N(105)], ['=SUMIF(A9:A12,"",B1)', N(100)], ['=SUMIF(A1:A2,">0",E1:E2)', N(0)],
  ], cells);
  // the sum range as sized is referred to: a cycle through it
  const s = sheet({ A1: '1', A2: '1', B1: '=SUMIF(A1:A2,">0",C1)', C2: '=B1' });
  assert.deepStrictEqual(s.get('B1'), E('#CYCLE!'));
  assert.deepStrictEqual(s.get('C2'), E('#CYCLE!'));
  s.set('B1', '=SUMIF(A1,">0",C1:C9)');
  assert.deepStrictEqual(s.get('B1'), E('#CYCLE!'));
  s.set('B1', '=SUMIF(A1,">0",C1)');
  assert.deepStrictEqual(s.get('B1'), N(0));
  assert.deepStrictEqual(s.get('C2'), N(0));
});
