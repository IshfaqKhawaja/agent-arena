'use strict';
// Evaluating a formula. ctx.cell(row, col) gives a cell's value; ctx.rangeValues(area) gives the
// values of the non-blank cells of an area, row by row from the top, left to right.
const V = require('./values');
const { roundHalfAway } = require('./round');
const { criterion } = require('./criteria');
const { MAX_ROW, MAX_COL } = require('./address');

const finite = (v) => (Number.isFinite(v) ? V.num(v) : V.err('#NUM!'));

function area(a, b) {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

function evaluate(node, ctx) {
  switch (node.type) {
    case 'num': return finite(node.v);
    case 'str': return V.text(node.v);
    case 'bool': return V.bool(node.v);
    case 'err': return V.err(node.v);
    case 'name': return V.err('#NAME?');
    case 'ref': return ctx.cell(node.ref.row, node.ref.col);
    case 'range': return V.err('#VALUE!');
    case 'paren': return evaluate(node.e, ctx);
    case 'pos': return evaluate(node.e, ctx);
    case 'neg': {
      const x = V.toNumber(evaluate(node.e, ctx));
      return V.isErr(x) ? x : V.num(-x.v);
    }
    case 'bin': return binary(node.op, evaluate(node.l, ctx), evaluate(node.r, ctx));
    case 'call': {
      const fn = FUNCTIONS[node.name];
      return fn ? fn(node.args, ctx) : V.err('#NAME?');
    }
  }
  throw new Error(`unknown node ${node.type}`);
}

function binary(op, l, r) {
  if (V.isErr(l)) return l;
  if (V.isErr(r)) return r;
  if (op === '&') return V.text(V.toText(l) + V.toText(r));
  if (['=', '<>', '<', '>', '<=', '>='].includes(op)) {
    const c = V.compareValues(l, r);
    const res = { '=': c === 0, '<>': c !== 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0 }[op];
    return V.bool(res);
  }
  const a = V.toNumber(l);
  if (V.isErr(a)) return a;
  const b = V.toNumber(r);
  if (V.isErr(b)) return b;
  switch (op) {
    case '+': return finite(a.v + b.v);
    case '-': return finite(a.v - b.v);
    case '*': return finite(a.v * b.v);
    case '/': return b.v === 0 ? V.err('#DIV/0!') : finite(a.v / b.v);
    case '^': return a.v === 0 && b.v < 0 ? V.err('#DIV/0!') : finite(Math.pow(a.v, b.v));
  }
  throw new Error(`unknown operator ${op}`);
}

/** Arguments of the aggregate functions: reference arguments give their cells, others their value. */
function collect(args, ctx) {
  return args.map((a) => {
    if (a.type === 'ref') return { cells: ctx.rangeValues(area(a.ref, a.ref)) };
    if (a.type === 'range') return { cells: ctx.rangeValues(area(a.a, a.b)) };
    return { value: evaluate(a, ctx) };
  });
}

/** Numbers for SUM, AVERAGE, MIN, MAX, or an error. */
function numbers(args, ctx) {
  const out = [];
  for (const item of collect(args, ctx)) {
    if (item.cells) {
      for (const c of item.cells) {
        if (V.isErr(c)) return c;
        if (c.t === 'number') out.push(c.v);
      }
    } else {
      const v = item.value;
      if (V.isErr(v)) return v;
      if (v.t === 'blank') continue;
      const n = V.toNumber(v);
      if (V.isErr(n)) return n;
      out.push(n.v);
    }
  }
  return out;
}

function booleans(args, ctx) {
  const out = [];
  for (const item of collect(args, ctx)) {
    if (item.cells) {
      for (const c of item.cells) {
        if (V.isErr(c)) return c;
        if (c.t === 'boolean') out.push(c.v);
        else if (c.t === 'number') out.push(c.v !== 0);
      }
    } else {
      const v = item.value;
      if (V.isErr(v)) return v;
      if (v.t === 'blank') continue;
      const b = V.toBool(v);
      if (V.isErr(b)) return b;
      out.push(b.v);
    }
  }
  return out;
}

const sum = (ns) => {
  let t = 0;
  for (const n of ns) t += n;
  return t;
};

const FUNCTIONS = {
  SUM(args, ctx) {
    const ns = numbers(args, ctx);
    return Array.isArray(ns) ? finite(sum(ns)) : ns;
  },
  AVERAGE(args, ctx) {
    const ns = numbers(args, ctx);
    if (!Array.isArray(ns)) return ns;
    return ns.length ? finite(sum(ns) / ns.length) : V.err('#DIV/0!');
  },
  MIN(args, ctx) {
    const ns = numbers(args, ctx);
    if (!Array.isArray(ns)) return ns;
    let best = ns.length ? ns[0] : 0;
    for (const n of ns) if (n < best) best = n;
    return V.num(best);
  },
  MAX(args, ctx) {
    const ns = numbers(args, ctx);
    if (!Array.isArray(ns)) return ns;
    let best = ns.length ? ns[0] : 0;
    for (const n of ns) if (n > best) best = n;
    return V.num(best);
  },
  COUNT(args, ctx) {
    let n = 0;
    for (const item of collect(args, ctx)) {
      if (item.cells) n += item.cells.filter((c) => c.t === 'number').length;
      else {
        const v = item.value;
        if (v.t === 'number' || v.t === 'boolean' || (v.t === 'text' && V.parseNumberText(v.v) !== null)) n++;
      }
    }
    return V.num(n);
  },
  COUNTA(args, ctx) {
    let n = 0;
    for (const item of collect(args, ctx)) {
      if (item.cells) n += item.cells.length;
      else if (item.value.t !== 'blank') n++;
    }
    return V.num(n);
  },
  AND(args, ctx) {
    const bs = booleans(args, ctx);
    if (!Array.isArray(bs)) return bs;
    return bs.length ? V.bool(bs.every(Boolean)) : V.err('#VALUE!');
  },
  OR(args, ctx) {
    const bs = booleans(args, ctx);
    if (!Array.isArray(bs)) return bs;
    return bs.length ? V.bool(bs.some(Boolean)) : V.err('#VALUE!');
  },
  NOT(args, ctx) {
    const b = V.toBool(evaluate(args[0], ctx));
    return V.isErr(b) ? b : V.bool(!b.v);
  },
  IF(args, ctx) {
    const c = V.toBool(evaluate(args[0], ctx));
    if (V.isErr(c)) return c;
    if (c.v) return evaluate(args[1], ctx);
    return args.length > 2 ? evaluate(args[2], ctx) : V.bool(false);
  },
  IFERROR(args, ctx) {
    const v = evaluate(args[0], ctx);
    return V.isErr(v) ? evaluate(args[1], ctx) : v;
  },
  ROUND(args, ctx) {
    const x = evaluate(args[0], ctx);
    const d = evaluate(args[1], ctx);
    if (V.isErr(x)) return x;
    if (V.isErr(d)) return d;
    const xn = V.toNumber(x);
    if (V.isErr(xn)) return xn;
    const dn = V.toNumber(d);
    if (V.isErr(dn)) return dn;
    return finite(roundHalfAway(xn.v, Math.trunc(dn.v)));
  },
  CONCAT(args, ctx) {
    let s = '';
    for (const item of collect(args, ctx)) {
      for (const v of item.cells || [item.value]) {
        if (V.isErr(v)) return v;
        s += V.toText(v);
      }
    }
    return V.text(s);
  },
  COUNTIF(args, ctx) {
    const a = areaOf(args[0]);
    const c = evaluate(args[1], ctx);
    if (!a) return V.err('#VALUE!');
    if (V.isErr(c)) return c;
    const match = criterion(c);
    let n = 0;
    for (let r = a.top; r <= a.bottom; r++) for (let col = a.left; col <= a.right; col++) if (match(ctx.cell(r, col))) n++;
    return V.num(n);
  },
  SUMIF(args, ctx) {
    const a = areaOf(args[0]);
    const c = evaluate(args[1], ctx);
    const s = args.length > 2 ? sumArea(args[0], args[2]) : a;
    if (!a || !s) return V.err('#VALUE!');
    if (V.isErr(c)) return c;
    const match = criterion(c);
    let total = 0;
    for (let r = a.top; r <= a.bottom; r++) {
      for (let col = a.left; col <= a.right; col++) {
        if (!match(ctx.cell(r, col))) continue;
        const v = ctx.cell(s.top + r - a.top, s.left + col - a.left);
        if (V.isErr(v)) return v;
        if (v.t === 'number') total += v.v;
      }
    }
    return finite(total);
  },
  LEN(args, ctx) {
    const v = evaluate(args[0], ctx);
    return V.isErr(v) ? v : V.num(V.toText(v).length);
  },
};

/** The area of a reference or range argument, or null. */
function areaOf(node) {
  if (node.type === 'ref') return area(node.ref, node.ref);
  if (node.type === 'range') return area(node.a, node.b);
  return null;
}

/** SUMIF's sum range: the shape of the range, from the sum argument's top-left cell. */
function sumArea(rangeNode, sumNode) {
  const a = areaOf(rangeNode);
  const s = areaOf(sumNode);
  if (!a || !s) return null;
  return { top: s.top, left: s.left, bottom: s.top + a.bottom - a.top, right: s.left + a.right - a.left };
}

/** Every area a formula refers to (rule: whether evaluated or not). */
function referredAreas(node, out = []) {
  if (node.type === 'ref' || node.type === 'range') out.push(areaOf(node));
  else if (node.type === 'paren' || node.type === 'neg' || node.type === 'pos') referredAreas(node.e, out);
  else if (node.type === 'bin') {
    referredAreas(node.l, out);
    referredAreas(node.r, out);
  } else if (node.type === 'call') {
    for (const a of node.args) referredAreas(a, out);
    if (node.name === 'SUMIF' && node.args.length > 2) {
      const s = sumArea(node.args[0], node.args[2]);
      if (s) out.push({ ...s, bottom: Math.min(s.bottom, MAX_ROW), right: Math.min(s.right, MAX_COL) });
    }
  }
  return out;
}

module.exports = { evaluate, area, referredAreas };
