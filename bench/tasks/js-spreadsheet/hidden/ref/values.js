'use strict';
// Values and the conversions between them.
// A value is { t: 'blank' } | { t: 'number', v } | { t: 'text', v } | { t: 'boolean', v } | { t: 'error', v }.

const BLANK = Object.freeze({ t: 'blank' });
const num = (v) => ({ t: 'number', v });
const text = (v) => ({ t: 'text', v });
const bool = (v) => ({ t: 'boolean', v });
const err = (v) => ({ t: 'error', v });
const isErr = (x) => x.t === 'error';

const ERROR_CODES = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#CYCLE!', '#ERROR!'];

const NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const trimSpaces = (s) => s.replace(/^ +| +$/g, '');

/** The number a text stands for (leading and trailing spaces allowed), or null. */
function parseNumberText(s) {
  const t = trimSpaces(s);
  if (!NUMBER_TEXT.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** TRUE / FALSE (any case, spaces around allowed), or null. */
function parseBoolText(s) {
  const t = trimSpaces(s).toUpperCase();
  if (t === 'TRUE') return true;
  if (t === 'FALSE') return false;
  return null;
}

function displayNumber(v) {
  return String(Number(v.toPrecision(15)));
}

function toNumber(x) {
  switch (x.t) {
    case 'number': return x;
    case 'blank': return num(0);
    case 'boolean': return num(x.v ? 1 : 0);
    case 'text': {
      const v = parseNumberText(x.v);
      return v === null ? err('#VALUE!') : num(v);
    }
    default: return x;
  }
}

function toText(x) {
  switch (x.t) {
    case 'text': return x.v;
    case 'blank': return '';
    case 'number': return displayNumber(x.v);
    case 'boolean': return x.v ? 'TRUE' : 'FALSE';
    default: throw new Error('toText of an error');
  }
}

function toBool(x) {
  switch (x.t) {
    case 'boolean': return x;
    case 'number': return bool(x.v !== 0);
    case 'blank': return bool(false);
    case 'text': {
      const l = x.v.toLowerCase();
      if (l === 'true') return bool(true);
      if (l === 'false') return bool(false);
      return err('#VALUE!');
    }
    default: return x;
  }
}

const RANK = { number: 0, text: 1, boolean: 2 };

/** -1, 0 or 1; neither side is an error. */
function compareValues(a, b) {
  if (a.t === 'blank' && b.t === 'blank') return 0;
  if (a.t === 'blank') a = blankAs(b);
  if (b.t === 'blank') b = blankAs(a);
  if (a.t !== b.t) return RANK[a.t] < RANK[b.t] ? -1 : 1;
  let x = a.v;
  let y = b.v;
  if (a.t === 'text') {
    x = x.toLowerCase();
    y = y.toLowerCase();
  } else if (a.t === 'boolean') {
    x = x ? 1 : 0;
    y = y ? 1 : 0;
  }
  return x < y ? -1 : x > y ? 1 : 0;
}

function blankAs(other) {
  if (other.t === 'number') return num(0);
  if (other.t === 'text') return text('');
  return bool(false);
}

/** A cell's value as get() reports it. */
function publicValue(x) {
  switch (x.t) {
    case 'blank': return { type: 'blank', value: null, display: '' };
    case 'number': {
      const v = x.v === 0 ? 0 : x.v;
      return { type: 'number', value: v, display: displayNumber(v) };
    }
    case 'text': return { type: 'text', value: x.v, display: x.v };
    case 'boolean': return { type: 'boolean', value: x.v, display: x.v ? 'TRUE' : 'FALSE' };
    default: return { type: 'error', value: x.v, display: x.v };
  }
}

module.exports = {
  BLANK, num, text, bool, err, isErr, ERROR_CODES,
  parseNumberText, parseBoolText, displayNumber, toNumber, toText, toBool, compareValues, publicValue,
};
