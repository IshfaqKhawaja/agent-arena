'use strict';
// Money is always an integer number of cents. Never use floating-point amounts.

function assertCents(n, what = 'amount') {
  if (!Number.isInteger(n)) throw new TypeError(`${what} must be an integer number of cents, got ${n}`);
  return n;
}

/** num / den rounded to the nearest integer, halves away from zero. Integers only. */
function roundHalfUp(num, den) {
  if (!Number.isInteger(num) || !Number.isInteger(den) || den <= 0) throw new RangeError('roundHalfUp needs integers and den > 0');
  const sign = num < 0 ? -1 : 1;
  const a = Math.abs(num);
  return sign * Math.floor((2 * a + den) / (2 * den));
}

/** `percent` % of `cents`, rounded half up. `percent` is an integer (10 = 10 %). */
function percentOf(cents, percent) {
  return roundHalfUp(cents * percent, 100);
}

/** A rate in basis points (2000 = 20 %) applied to `cents`, rounded half up. */
function applyRate(cents, basisPoints) {
  return roundHalfUp(cents * basisPoints, 10000);
}

function sum(values) {
  return values.reduce((a, b) => a + b, 0);
}

function format(cents) {
  const sign = cents < 0 ? '-' : '';
  const a = Math.abs(cents);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

module.exports = { assertCents, roundHalfUp, percentOf, applyRate, sum, format };
