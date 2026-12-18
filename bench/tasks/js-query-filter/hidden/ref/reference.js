'use strict';
// Reference implementation of the filter language, used only by the hidden tests.
// ---- errors.js

/** A filter expression that cannot be read. `position` is the 0-based index in the expression. */
class FilterSyntaxError extends Error {
  constructor(message, position) {
    super(`${message} at position ${position}`);
    this.name = 'FilterSyntaxError';
    this.position = position;
  }
}


// ---- tokenizer.js

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'contains', 'null', 'true', 'false']);
const isDigit = (c) => c >= '0' && c <= '9';
const isIdentStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentPart = (c) => isIdentStart(c) || isDigit(c);
const ESCAPES = { '\\': '\\', '"': '"', "'": "'", n: '\n', t: '\t' };

/**
 * Tokens: { type, value, pos } with type one of
 *   'keyword' (value lower-cased), 'path' (value: array of segments), 'number', 'string',
 *   'op' (= != < <= > >=), '(', ')', '[', ']', ','
 */
function tokenize(src) {
  const { tokens, error } = tokenizeUntilError(src);
  if (error) throw error;
  return tokens;
}

/** The tokens up to the first character that cannot be read, and that error (or null). */
function tokenizeUntilError(src) {
  const tokens = [];
  try {
    readTokens(src, tokens);
  } catch (e) {
    if (e instanceof FilterSyntaxError) return { tokens, error: e };
    throw e;
  }
  return { tokens, error: null };
}

function readTokens(src, tokens) {
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    const pos = i;
    if ('()[],'.includes(c)) {
      tokens.push({ type: c, value: c, pos });
      i++;
    } else if (c === '=') {
      tokens.push({ type: 'op', value: '=', pos });
      i++;
    } else if (c === '!' && src[i + 1] === '=') {
      tokens.push({ type: 'op', value: '!=', pos });
      i += 2;
    } else if (c === '<' || c === '>') {
      const op = src[i + 1] === '=' ? c + '=' : c;
      tokens.push({ type: 'op', value: op, pos });
      i += op.length;
    } else if (isDigit(c) || (c === '-' && isDigit(src[i + 1] || ''))) {
      let j = i + 1;
      while (isDigit(src[j] || '')) j++;
      if (src[j] === '.' && isDigit(src[j + 1] || '')) {
        j++;
        while (isDigit(src[j] || '')) j++;
      }
      tokens.push({ type: 'number', value: Number(src.slice(i, j)), pos });
      i = j;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) throw new FilterSyntaxError('unterminated string', pos);
        const d = src[j];
        if (d === c) break;
        if (d === '\\') {
          const e = src[j + 1];
          if (e !== undefined && e in ESCAPES) {
            s += ESCAPES[e];
            j += 2;
          } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) {
            s += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
          } else if (e === undefined) {
            throw new FilterSyntaxError('unterminated string', pos);
          } else throw new FilterSyntaxError('invalid escape', j);
        } else {
          s += d;
          j++;
        }
      }
      tokens.push({ type: 'string', value: s, pos });
      i = j + 1;
    } else if (isIdentStart(c)) {
      const segments = [];
      let j = i;
      for (;;) {
        const start = j;
        while (isIdentPart(src[j] || '')) j++;
        segments.push(src.slice(start, j));
        if (src[j] !== '.') break;
        if (!isIdentStart(src[j + 1] || '')) throw new FilterSyntaxError("unexpected '.'", j);
        j++;
      }
      const word = segments[0].toLowerCase();
      if (segments.length === 1 && KEYWORDS.has(word)) tokens.push({ type: 'keyword', value: word, pos });
      else tokens.push({ type: 'path', value: segments, pos });
      i = j;
    } else {
      throw new FilterSyntaxError(`unexpected character '${c}'`, pos);
    }
  }
  return tokens;
}


// ---- evaluate.js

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


// ---- parser.js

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


// ---- format.js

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


function refCompile(expr) {
  const ast = parse(expr);
  return (r) => evaluate(ast, r);
}

module.exports = { refCompile, refFormat: format, RefSyntaxError: FilterSyntaxError };
