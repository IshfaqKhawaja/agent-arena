'use strict';

/**
 * x rounded to d decimal places (d < 0: to tens, hundreds, ...), halves away from zero, on the
 * decimal digits of String(x).
 */
function roundHalfAway(x, d) {
  if (x === 0 || !Number.isFinite(x)) return x;
  const sign = x < 0 ? -1 : 1;
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Math.abs(x)));
  const digits = m[1] + (m[2] || '');
  const point = m[1].length + Number(m[3] || 0); // digits before the decimal point
  const keep = point + d; // digits kept
  if (keep >= digits.length) return x;
  if (keep < 0) return 0;
  let n = BigInt(digits.slice(0, keep) || '0');
  if (digits[keep] >= '5') n += 1n;
  return sign * Number(`${n}e${-d}`);
}

module.exports = { roundHalfAway };
