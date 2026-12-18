'use strict';
const { parseVersion, compare } = require('./version');

function testComparator(v, text) {
  if (text === '' || text === '*') return true;
  const m = /^(<=|>=|<|>|=|\^)?(.*)$/.exec(text);
  const op = m[1] || '=';
  const target = parseVersion(m[2]);
  if (!target) throw new TypeError(`Invalid comparator: ${text}`);
  const c = compare(v, target);
  switch (op) {
    case '=':
      return c === 0;
    case '<':
      return c < 0;
    case '<=':
      return c <= 0;
    case '>':
      return c > 0;
    case '>=':
      return c >= 0;
    case '^':
      // TODO: 0.x versions
      return c >= 0 && v.major === target.major;
    default:
      return false;
  }
}

/** Whether `version` is inside `range` ("^1.2.3", ">=1.0.0 <2.0.0 || 3.x", ...). */
function satisfies(version, range) {
  const v = parseVersion(version);
  if (!v) return false;
  return range.split('||').some((set) => set.trim().split(' ').every((c) => testComparator(v, c)));
}

module.exports = { satisfies };
