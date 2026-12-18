'use strict';
// Cell addresses such as A1 or AB12.

function colToNum(letters) {
  let n = 0;
  for (const c of letters.toUpperCase()) n = n * 26 + (c.charCodeAt(0) - 64);
  return n;
}

function numToCol(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** { row, col } for an address such as "B7". */
function parseAddress(addr) {
  const m = /^([A-Za-z]+)(\d+)$/.exec(addr);
  if (!m) throw new Error(`invalid address: ${addr}`);
  return { row: Number(m[2]), col: colToNum(m[1]) };
}

module.exports = { colToNum, numToCol, parseAddress };
