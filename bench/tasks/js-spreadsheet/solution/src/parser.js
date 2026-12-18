'use strict';
// Formula parser. parseFormula(text) -> { ast, items } or throws ReadError.
// items: the references and ranges of the formula in text order, for rewriting:
//   { kind: 'ref', ref, start, end } | { kind: 'range', a, b, aStart, aEnd, bStart, bEnd }
const { tokenize, ReadError } = require('./tokenizer');

const ARITY = {
  SUM: [1, Infinity], AVERAGE: [1, Infinity], MIN: [1, Infinity], MAX: [1, Infinity],
  COUNT: [1, Infinity], COUNTA: [1, Infinity], AND: [1, Infinity], OR: [1, Infinity],
  CONCAT: [1, Infinity], IF: [2, 3], IFERROR: [2, 2], ROUND: [2, 2], NOT: [1, 1], LEN: [1, 1],
  COUNTIF: [2, 2], SUMIF: [2, 3],
};

const COMPARE = ['=', '<>', '<', '>', '<=', '>='];

function parseFormula(text) {
  if (text[0] !== '=') throw new ReadError('not a formula');
  const tokens = tokenize(text.slice(1), 1);
  const items = [];
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (t, ...ops) => t && t.type === 'op' && ops.includes(t.value);
  const expectOp = (op) => {
    if (!isOp(peek(), op)) throw new ReadError(`expected ${op}`);
    pos++;
  };

  const binaryLevel = (ops, next) => () => {
    let left = next();
    while (isOp(peek(), ...ops)) {
      const op = tokens[pos++].value;
      left = { type: 'bin', op, l: left, r: next() };
    }
    return left;
  };

  const primary = () => {
    const t = tokens[pos++];
    if (!t) throw new ReadError('unexpected end');
    switch (t.type) {
      case 'number': return { type: 'num', v: t.value };
      case 'string': return { type: 'str', v: t.value };
      case 'bool': return { type: 'bool', v: t.value };
      case 'error': return { type: 'err', v: t.value };
      case 'name': return { type: 'name', v: t.value };
      case 'ref': {
        if (isOp(peek(), ':')) {
          pos++;
          const b = tokens[pos++];
          if (!b || b.type !== 'ref') throw new ReadError('bad range');
          items.push({ kind: 'range', a: t.value, b: b.value, aStart: t.start, aEnd: t.end, bStart: b.start, bEnd: b.end });
          return { type: 'range', a: t.value, b: b.value };
        }
        items.push({ kind: 'ref', ref: t.value, start: t.start, end: t.end });
        return { type: 'ref', ref: t.value };
      }
      case 'func': {
        expectOp('(');
        const args = [expr()];
        while (isOp(peek(), ',')) {
          pos++;
          args.push(expr());
        }
        expectOp(')');
        const arity = ARITY[t.value];
        if (arity && (args.length < arity[0] || args.length > arity[1])) throw new ReadError('wrong number of arguments');
        return { type: 'call', name: t.value, args };
      }
      case 'op':
        if (t.value === '(') {
          const e = expr();
          expectOp(')');
          return { type: 'paren', e };
        }
        throw new ReadError(`unexpected ${t.value}`);
      default:
        throw new ReadError('unexpected token');
    }
  };

  const unary = () => {
    if (isOp(peek(), '-', '+')) {
      const op = tokens[pos++].value;
      return { type: op === '-' ? 'neg' : 'pos', e: unary() };
    }
    return primary();
  };
  const power = binaryLevel(['^'], unary);
  const product = binaryLevel(['*', '/'], power);
  const sum = binaryLevel(['+', '-'], product);
  const concat = binaryLevel(['&'], sum);
  const expr = binaryLevel(COMPARE, concat);

  const ast = expr();
  if (pos < tokens.length) throw new ReadError('unexpected token');
  return { ast, items };
}

module.exports = { parseFormula, ReadError, ARITY };
