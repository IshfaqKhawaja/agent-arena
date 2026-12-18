'use strict';
// Evaluating a syntax tree. ctx.cell(row, col) gives a cell's value.
const V = require('./values');

function evaluate(node, ctx) {
  switch (node.type) {
    case 'num': return V.num(node.v);
    case 'str': return V.text(node.v);
    case 'bool': return V.bool(node.v);
    case 'name': return V.err('#NAME?');
    case 'ref': return ctx.cell(node.ref.row, node.ref.col);
    case 'range': return V.err('#VALUE!');
    case 'neg': {
      const x = V.toNumber(evaluate(node.e, ctx));
      return V.isErr(x) ? x : V.num(-x.v);
    }
    case 'bin': return binary(node.op, evaluate(node.l, ctx), evaluate(node.r, ctx));
    case 'call': {
      const fn = FUNCTIONS[node.name];
      if (!fn) return V.err('#NAME?');
      return fn(node.args.map((a) => argValues(a, ctx)));
    }
  }
  throw new Error(`unknown node ${node.type}`);
}

function binary(op, l, r) {
  if (op === '&') {
    if (V.isErr(l)) return l;
    if (V.isErr(r)) return r;
    return V.text(V.toText(l) + V.toText(r));
  }
  if (['=', '<>', '<', '>', '<=', '>='].includes(op)) {
    if (V.isErr(l)) return l;
    if (V.isErr(r)) return r;
    const c = V.compareValues(l, r);
    return V.bool({ '=': c === 0, '<>': c !== 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0 }[op]);
  }
  const a = V.toNumber(l);
  if (V.isErr(a)) return a;
  const b = V.toNumber(r);
  if (V.isErr(b)) return b;
  switch (op) {
    case '+': return V.num(a.v + b.v);
    case '-': return V.num(a.v - b.v);
    case '*': return V.num(a.v * b.v);
    case '/': return b.v === 0 ? V.err('#DIV/0!') : V.num(a.v / b.v);
    case '^': return V.num(Math.pow(a.v, b.v));
  }
  throw new Error(`unknown operator ${op}`);
}

/** The values an argument stands for: every cell of a range, or the one value. */
function argValues(node, ctx) {
  if (node.type !== 'range') return [evaluate(node, ctx)];
  const out = [];
  for (let r = node.a.row; r <= node.b.row; r++) {
    for (let c = node.a.col; c <= node.b.col; c++) out.push(ctx.cell(r, c));
  }
  return out;
}

function numbers(args) {
  const out = [];
  for (const v of args.flat()) {
    if (v.t === 'blank') continue;
    const n = V.toNumber(v);
    if (V.isErr(n)) return n;
    out.push(n.v);
  }
  return out;
}

const FUNCTIONS = {
  SUM(args) {
    const ns = numbers(args);
    return Array.isArray(ns) ? V.num(ns.reduce((a, b) => a + b, 0)) : ns;
  },
  AVERAGE(args) {
    const ns = numbers(args);
    return Array.isArray(ns) ? V.num(ns.reduce((a, b) => a + b, 0) / ns.length) : ns;
  },
  MIN(args) {
    const ns = numbers(args);
    return Array.isArray(ns) ? V.num(Math.min(...ns)) : ns;
  },
  MAX(args) {
    const ns = numbers(args);
    return Array.isArray(ns) ? V.num(Math.max(...ns)) : ns;
  },
  IF([[cond], [then], other]) {
    const c = V.toBool(cond);
    if (V.isErr(c)) return c;
    if (c.v) return then;
    return other ? other[0] : V.bool(false);
  },
};

module.exports = { evaluate };
