'use strict';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The value at a dotted path; null when any step is missing or not an object. */
function resolve(record, path) {
  let v = record;
  for (const seg of path) {
    if (!isPlainObject(v) || !Object.prototype.hasOwnProperty.call(v, seg)) return null;
    v = v[seg];
  }
  return v === undefined ? null : v;
}

function kind(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

/** Equality: same kind and same value; arrays and objects are never equal to anything. */
function equals(a, b) {
  const k = kind(a);
  if (k !== kind(b)) return false;
  if (k === 'null') return true;
  if (k === 'number' || k === 'string' || k === 'boolean') return a === b;
  return false;
}

function order(op, a, b) {
  const k = kind(a);
  if (k !== kind(b) || (k !== 'number' && k !== 'string')) return false;
  switch (op) {
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
  }
  return false;
}

function value(node, record) {
  return node.type === 'path' ? resolve(record, node.path) : node.value;
}

function evaluate(node, record) {
  switch (node.type) {
    case 'or':
      return evaluate(node.left, record) || evaluate(node.right, record);
    case 'and':
      return evaluate(node.left, record) && evaluate(node.right, record);
    case 'not':
      return !evaluate(node.expr, record);
    case 'cmp': {
      const a = value(node.left, record);
      const b = value(node.right, record);
      if (node.op === '=') return equals(a, b);
      if (node.op === '!=') return !equals(a, b);
      return order(node.op, a, b);
    }
    case 'in': {
      const a = value(node.left, record);
      return node.list.some((x) => equals(a, x));
    }
    case 'contains': {
      const a = value(node.left, record);
      const b = value(node.right, record);
      if (typeof a === 'string') return typeof b === 'string' && a.includes(b);
      if (Array.isArray(a)) return a.some((x) => equals(x, b));
      return false;
    }
  }
  throw new Error(`unknown node ${node.type}`);
}

module.exports = { evaluate, resolve, equals };
