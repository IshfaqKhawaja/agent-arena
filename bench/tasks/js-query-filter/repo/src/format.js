'use strict';
const { parse } = require('./parser');

function print(node) {
  switch (node.type) {
    case 'and':
    case 'or':
      return `(${print(node.left)} ${node.type} ${print(node.right)})`;
    case 'not':
      return `not ${print(node.expr)}`;
    case 'cmp':
      return `${node.field} ${node.op} ${JSON.stringify(node.value)}`;
  }
  throw new Error(`unknown node ${node.type}`);
}

/** The expression written out again in a standard form (used by rfilter --explain). */
function format(expr) {
  return print(parse(expr));
}

module.exports = { format };
