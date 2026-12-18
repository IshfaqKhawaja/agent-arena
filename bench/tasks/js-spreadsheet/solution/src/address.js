'use strict';
// Cell addresses: A1-style, columns A..ZZZ, rows 1..1048576.

const MAX_ROW = 1048576;
const MAX_COL = 18278; // ZZZ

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

const ADDRESS = /^([A-Za-z]{1,3})([1-9][0-9]*)$/;

/** { row, col } for an address such as "B7"; throws for anything else. */
function parseAddress(addr) {
  if (typeof addr !== 'string') throw new Error(`invalid address: ${addr}`);
  const m = ADDRESS.exec(addr);
  if (!m) throw new Error(`invalid address: ${addr}`);
  const row = Number(m[2]);
  if (row > MAX_ROW) throw new Error(`invalid address: ${addr}`);
  return { row, col: colToNum(m[1]) };
}

/** An address or two addresses joined by ':' as { top, left, bottom, right }. */
function parseArea(text) {
  if (typeof text !== 'string') throw new Error(`invalid range: ${text}`);
  const parts = text.split(':');
  if (parts.length > 2) throw new Error(`invalid range: ${text}`);
  const a = parseAddress(parts[0]);
  const b = parts.length === 2 ? parseAddress(parts[1]) : a;
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

/** A reference { row, col, absRow, absCol } written out: $A$1, B7, ... */
function refText(ref) {
  return (ref.absCol ? '$' : '') + numToCol(ref.col) + (ref.absRow ? '$' : '') + ref.row;
}

function inSheet(row, col) {
  return row >= 1 && row <= MAX_ROW && col >= 1 && col <= MAX_COL;
}

module.exports = { MAX_ROW, MAX_COL, colToNum, numToCol, parseAddress, parseArea, refText, inSheet };
