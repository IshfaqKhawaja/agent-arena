'use strict';
// Values: { t: 'blank' } | { t: 'number', v } | { t: 'text', v } | { t: 'boolean', v } | { t: 'error', v }.

const BLANK = Object.freeze({ t: 'blank' });
const num = (v) => ({ t: 'number', v });
const text = (v) => ({ t: 'text', v });
const bool = (v) => ({ t: 'boolean', v });
const err = (v) => ({ t: 'error', v });
const isErr = (x) => x.t === 'error';

function displayNumber(v) {
  return String(v);
}

function toNumber(x) {
  switch (x.t) {
    case 'number': return x;
    case 'blank': return num(0);
    case 'boolean': return num(x.v ? 1 : 0);
    case 'text': {
      const v = Number(x.v);
      return Number.isNaN(v) ? err('#VALUE!') : num(v);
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
    default: return x.v;
  }
}

function toBool(x) {
  switch (x.t) {
    case 'boolean': return x;
    case 'number': return bool(x.v !== 0);
    case 'blank': return bool(false);
    case 'text': return err('#VALUE!');
    default: return x;
  }
}

/** -1, 0 or 1. */
function compareValues(a, b) {
  const x = a.t === 'blank' ? 0 : a.v;
  const y = b.t === 'blank' ? 0 : b.v;
  return x < y ? -1 : x > y ? 1 : 0;
}

function publicValue(x) {
  switch (x.t) {
    case 'blank': return { type: 'blank', value: null, display: '' };
    case 'number': return { type: 'number', value: x.v, display: displayNumber(x.v) };
    case 'text': return { type: 'text', value: x.v, display: x.v };
    case 'boolean': return { type: 'boolean', value: x.v, display: x.v ? 'TRUE' : 'FALSE' };
    default: return { type: 'error', value: x.v, display: x.v };
  }
}

module.exports = { BLANK, num, text, bool, err, isErr, displayNumber, toNumber, toText, toBool, compareValues, publicValue };
