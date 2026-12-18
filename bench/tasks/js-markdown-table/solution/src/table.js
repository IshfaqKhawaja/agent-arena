'use strict';
const { displayWidth } = require('./width');

function pad(text, width, align) {
  const gap = width - displayWidth(text);
  if (gap <= 0) return text;
  if (align === 'right') return ' '.repeat(gap) + text;
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return ' '.repeat(left) + text + ' '.repeat(gap - left);
  }
  return text + ' '.repeat(gap);
}

function delimiterCell(width, align) {
  if (align === 'left') return ':' + '-'.repeat(width - 1);
  if (align === 'right') return '-'.repeat(width - 1) + ':';
  if (align === 'center') return ':' + '-'.repeat(width - 2) + ':';
  return '-'.repeat(width);
}

/**
 * Format a table: header cells, alignments and body rows (arrays of cell strings). Returns the
 * lines (without line endings): header, delimiter, then one line per body row.
 */
function formatTable(header, aligns, body) {
  const cols = Math.max(header.length, ...body.map((r) => r.length));
  const fill = (row) => Array.from({ length: cols }, (_, i) => row[i] ?? '');
  const rows = [fill(header), ...body.map(fill)];
  const al = Array.from({ length: cols }, (_, i) => aligns[i] ?? null);
  const widths = al.map((_, i) => Math.max(3, ...rows.map((r) => displayWidth(r[i]))));
  const line = (cells) => '| ' + cells.join(' | ') + ' |';
  const out = [line(rows[0].map((c, i) => pad(c, widths[i], al[i])))];
  out.push(line(widths.map((w, i) => delimiterCell(w, al[i]))));
  for (const r of rows.slice(1)) out.push(line(r.map((c, i) => pad(c, widths[i], al[i]))));
  return out;
}

module.exports = { formatTable, pad, delimiterCell };
