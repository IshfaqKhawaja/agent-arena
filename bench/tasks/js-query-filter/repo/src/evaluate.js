'use strict';

function evaluate(node, record) {
  switch (node.type) {
    case 'and':
      return evaluate(node.left, record) && evaluate(node.right, record);
    case 'or':
      return evaluate(node.left, record) || evaluate(node.right, record);
    case 'not':
      return !evaluate(node.expr, record);
    case 'cmp': {
      const a = record[node.field];
      const b = node.value;
      switch (node.op) {
        case '=': return a == b;
        case '!=': return a != b;
        case '<': return a < b;
        case '>': return a > b;
      }
    }
  }
  throw new Error(`unknown node ${node.type}`);
}

module.exports = { evaluate };
