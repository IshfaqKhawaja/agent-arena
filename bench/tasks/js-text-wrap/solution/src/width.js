'use strict';

/** Code points that take no column. */
const ZERO = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];

/** Code points that take two columns. */
const WIDE = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

const inRanges = (cp, ranges) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

/** Columns one code point takes. */
function codePointWidth(cp) {
  if (inRanges(cp, ZERO)) return 0;
  if (inRanges(cp, WIDE)) return 2;
  return 1;
}

/** An SGR escape sequence ("\x1b[31m"). */
const SGR = /\x1b\[[0-9;]*m/y;

/** The string as units: whole SGR sequences and single code points, each with its width. */
function units(str) {
  const out = [];
  let i = 0;
  while (i < str.length) {
    SGR.lastIndex = i;
    const m = SGR.exec(str);
    if (m) {
      out.push({ text: m[0], width: 0, sgr: true });
      i += m[0].length;
      continue;
    }
    const cp = str.codePointAt(i);
    const text = String.fromCodePoint(cp);
    out.push({ text, width: codePointWidth(cp), sgr: false });
    i += text.length;
  }
  return out;
}

/** How many terminal columns a string takes. */
function displayWidth(str) {
  let w = 0;
  for (const u of units(str)) w += u.width;
  return w;
}

module.exports = { displayWidth, codePointWidth, units };
