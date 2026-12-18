'use strict';
// Formula parser: text after the '=' -> syntax tree.
const { tokenize } = require('./tokenizer');

function parse(src) {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (t, ...ops) => t && t.type === 'op' && ops.includes(t.value);
  const expectOp = (op) => {
    if (!isOp(peek(), op)) throw new SyntaxError(`expected ${op}`);
    pos++;
  };

  const level = (ops, next) => () => {
    let left = next();
    while (isOp(peek(), ...ops)) {
      const op = tokens[pos++].value;
      left = { type: 'bin', op, l: left, r: next() };
    }
    return left;
  };

  const primary = () => {
    const t = tokens[pos++];
    if (!t) throw new SyntaxError('unexpected end');
    switch (t.type) {
      case 'number': return { type: 'num', v: t.value };
      case 'string': return { type: 'str', v: t.value };
      case 'bool': return { type: 'bool', v: t.value };
      case 'name': return { type: 'name', v: t.value };
      case 'ref':
        if (isOp(peek(), ':')) {
          pos++;
          const b = tokens[pos++];
          if (!b || b.type !== 'ref') throw new SyntaxError('bad range');
          return { type: 'range', a: t.value, b: b.value };
        }
        return { type: 'ref', ref: t.value };
      case 'func': {
        expectOp('(');
        const args = [];
        if (!isOp(peek(), ')')) {
          args.push(expr());
          while (isOp(peek(), ',')) {
            pos++;
            args.push(expr());
          }
        }
        expectOp(')');
        return { type: 'call', name: t.value, args };
      }
      case 'op':
        if (t.value === '(') {
          const e = expr();
          expectOp(')');
          return e;
        }
    }
    throw new SyntaxError('unexpected token');
  };

  // a ^ b ^ c = a ^ (b ^ c)
  const power = () => {
    const base = primary();
    if (isOp(peek(), '^')) {
      pos++;
      return { type: 'bin', op: '^', l: base, r: unary() };
    }
    return base;
  };
  const unary = () => {
    if (isOp(peek(), '-')) {
      pos++;
      return { type: 'neg', e: unary() };
    }
    if (isOp(peek(), '+')) {
      pos++;
      return unary();
    }
    return power();
  };
  const product = level(['*', '/'], unary);
  const sum = level(['+', '-', '&'], product);
  const expr = level(['=', '<>', '<', '>', '<=', '>='], sum);

  const ast = expr();
  if (pos < tokens.length) throw new SyntaxError('unexpected token');
  return ast;
}

module.exports = { parse };
