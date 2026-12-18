'use strict';
const { parse } = require('./parser');
const { evaluate } = require('./evaluate');
const { tokenize } = require('./tokenizer');
const { FilterSyntaxError } = require('./errors');
const { format } = require('./format');

/** A predicate for an expression. Syntax errors are thrown here, before any record is seen. */
function compile(expr) {
  const ast = parse(expr);
  return (record) => evaluate(ast, record);
}

/** The records that match, in their original order. */
function filter(records, expr) {
  const match = compile(expr);
  return records.filter((r) => match(r));
}

module.exports = { compile, filter, format, parse, tokenize, FilterSyntaxError };
