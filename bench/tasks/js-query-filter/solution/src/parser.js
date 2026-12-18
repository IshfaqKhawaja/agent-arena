'use strict';
const { tokenizeUntilError } = require('./tokenizer');
const { FilterSyntaxError } = require('./errors');

/*
 * Grammar (not binds tighter than and, and tighter than or):
 *   expr       := and ('or' and)*
 *   and        := not ('and' not)*
 *   not        := 'not' not | primary
 *   primary    := '(' expr ')' | comparison
 *   comparison := operand ( op operand | 'in' list | 'not' 'in' list | 'contains' operand )
 *   operand    := path | literal
 *   list       := '[' (literal (',' literal)*)? ']'
 *   literal    := number | string | 'true' | 'false' | 'null'
 *
 * Nodes: { type: 'or'|'and', left, right } | { type: 'not', expr }
 *        | { type: 'cmp', op, left, right } | { type: 'in', left, list } | { type: 'contains', left, right }
 *        | { type: 'path', path } | { type: 'literal', value }
 */
function parse(src) {
  // A character that cannot be read is reported only when the parser gets that far.
  const { tokens, error } = tokenizeUntilError(src);
  let i = 0;
  const peek = () => {
    if (i >= tokens.length && error) throw error;
    return tokens[i];
  };
  const isKw = (t, kw) => t && t.type === 'keyword' && t.value === kw;
  const fail = (what) => {
    const t = peek();
    if (!t) throw new FilterSyntaxError(`unexpected end of expression, expected ${what}`, src.length);
    throw new FilterSyntaxError(`unexpected ${describe(t)}, expected ${what}`, t.pos);
  };

  function orExpr() {
    let left = andExpr();
    while (isKw(peek(), 'or')) {
      i++;
      left = { type: 'or', left, right: andExpr() };
    }
    return left;
  }
  function andExpr() {
    let left = notExpr();
    while (isKw(peek(), 'and')) {
      i++;
      left = { type: 'and', left, right: notExpr() };
    }
    return left;
  }
  function notExpr() {
    if (isKw(peek(), 'not')) {
      i++;
      return { type: 'not', expr: notExpr() };
    }
    return primary();
  }
  function primary() {
    const t = peek();
    if (t && t.type === '(') {
      i++;
      const e = orExpr();
      if (!peek() || peek().type !== ')') fail("')'");
      i++;
      return e;
    }
    return comparison();
  }
  function comparison() {
    const left = operand();
    const t = peek();
    if (t && t.type === 'op') {
      i++;
      return { type: 'cmp', op: t.value, left, right: operand() };
    }
    if (isKw(t, 'in')) {
      i++;
      return { type: 'in', left, list: list() };
    }
    if (isKw(t, 'not')) {
      i++;
      if (!isKw(peek(), 'in')) fail("'in'");
      i++;
      return { type: 'not', expr: { type: 'in', left, list: list() } };
    }
    if (isKw(t, 'contains')) {
      i++;
      return { type: 'contains', left, right: operand() };
    }
    return fail('an operator');
  }
  function literal() {
    const t = peek();
    if (t && (t.type === 'number' || t.type === 'string')) {
      i++;
      return t.value;
    }
    if (t && t.type === 'keyword' && ['true', 'false', 'null'].includes(t.value)) {
      i++;
      return { true: true, false: false, null: null }[t.value];
    }
    return undefined;
  }
  function operand() {
    const t = peek();
    if (t && t.type === 'path') {
      i++;
      return { type: 'path', path: t.value };
    }
    const before = i;
    const v = literal();
    if (i !== before) return { type: 'literal', value: v };
    return fail('a field or a value');
  }
  function list() {
    if (!peek() || peek().type !== '[') fail("'['");
    i++;
    const items = [];
    if (peek() && peek().type === ']') {
      i++;
      return items;
    }
    for (;;) {
      const before = i;
      const v = literal();
      if (i === before) fail('a value');
      items.push(v);
      const t = peek();
      if (t && t.type === ',') {
        i++;
        continue;
      }
      if (t && t.type === ']') {
        i++;
        return items;
      }
      fail("',' or ']'");
    }
  }

  if (!tokens.length && !error) throw new FilterSyntaxError('empty expression', src.length);
  const ast = orExpr();
  if (peek() !== undefined) fail("'and', 'or' or the end");
  return ast;
}

function describe(t) {
  if (t.type === 'path') return `'${t.value.join('.')}'`;
  if (t.type === 'string') return 'string';
  if (t.type === 'number') return `number ${t.value}`;
  return `'${t.value}'`;
}

module.exports = { parse };
