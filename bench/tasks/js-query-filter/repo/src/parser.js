'use strict';
const { tokenize } = require('./tokenizer');
const { FilterSyntaxError } = require('./errors');

/**
 * Nodes: { type: 'and'|'or', left, right } | { type: 'not', expr } | { type: 'cmp', op, field, value }
 * Conditions are combined from left to right.
 */
function parse(src) {
  const tokens = tokenize(src);
  let i = 0;

  function expr() {
    let left = term();
    while (i < tokens.length && tokens[i].type === 'keyword' && (tokens[i].value === 'and' || tokens[i].value === 'or')) {
      const op = tokens[i++].value;
      left = { type: op, left, right: term() };
    }
    return left;
  }

  function term() {
    const t = tokens[i];
    if (!t) throw new FilterSyntaxError('unexpected end of expression');
    if (t.type === 'keyword' && t.value === 'not') {
      i++;
      return { type: 'not', expr: expr() };
    }
    if (t.type === '(') {
      i++;
      const e = expr();
      if (!tokens[i] || tokens[i].type !== ')') throw new FilterSyntaxError("expected ')'");
      i++;
      return e;
    }
    if (t.type !== 'word') throw new FilterSyntaxError(`expected a field name, got ${t.value}`);
    i++;
    const op = tokens[i++];
    if (!op || op.type !== 'op') throw new FilterSyntaxError('expected an operator');
    const v = tokens[i++];
    if (!v || (v.type !== 'number' && v.type !== 'string')) throw new FilterSyntaxError('expected a value');
    return { type: 'cmp', op: op.value, field: t.value, value: v.value };
  }

  const ast = expr();
  if (i < tokens.length) throw new FilterSyntaxError(`unexpected ${tokens[i].value}`);
  return ast;
}

module.exports = { parse };
