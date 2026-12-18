'use strict';
const { parse } = require('./parser');

// Binding strength: or < and < not < condition.
const STRENGTH = { or: 1, and: 2, not: 3 };
const strength = (node) => STRENGTH[node.type] ?? 4;

function literal(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return String(v);
  let s = '"';
  for (const c of v) {
    if (c === '\\') s += '\\\\';
    else if (c === '"') s += '\\"';
    else if (c === '\n') s += '\\n';
    else if (c === '\t') s += '\\t';
    else s += c;
  }
  return s + '"';
}

const operand = (node) => (node.type === 'path' ? node.path.join('.') : literal(node.value));
const list = (items) => '[' + items.map(literal).join(', ') + ']';

function print(node) {
  switch (node.type) {
    case 'or':
    case 'and': {
      const s = STRENGTH[node.type];
      const left = strength(node.left) < s ? `(${print(node.left)})` : print(node.left);
      const right = strength(node.right) <= s ? `(${print(node.right)})` : print(node.right);
      return `${left} ${node.type} ${right}`;
    }
    case 'not':
      if (node.expr.type === 'in') return `${operand(node.expr.left)} not in ${list(node.expr.list)}`;
      return strength(node.expr) < STRENGTH.not ? `not (${print(node.expr)})` : `not ${print(node.expr)}`;
    case 'cmp':
      return `${operand(node.left)} ${node.op} ${operand(node.right)}`;
    case 'in':
      return `${operand(node.left)} in ${list(node.list)}`;
    case 'contains':
      return `${operand(node.left)} contains ${operand(node.right)}`;
  }
  throw new Error(`unknown node ${node.type}`);
}

/** The canonical text of an expression (see the README of the filter language). */
function format(expr) {
  return print(parse(expr));
}

module.exports = { format };
