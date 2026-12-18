'use strict';
// Reference implementation of the table rules, used only by the hidden tests.
// ---- width.js

// Code point ranges (inclusive) that take two columns, and ones that take none.
const WIDE = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
  [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60],
  [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
];
const ZERO = [[0x0300, 0x036f], [0x200b, 0x200f], [0xfe00, 0xfe0f]];

const inRanges = (cp, ranges) => ranges.some(([a, b]) => cp >= a && cp <= b);

function charWidth(cp) {
  if (inRanges(cp, ZERO)) return 0;
  if (inRanges(cp, WIDE)) return 2;
  return 1;
}

/** Columns a string takes in a monospace terminal, counted by code point. */
function displayWidth(s) {
  let w = 0;
  for (const ch of s) w += charWidth(ch.codePointAt(0));
  return w;
}


// ---- cells.js

/**
 * Indexes of the cell separators in a row: pipes that are not escaped by a backslash and not
 * inside a code span. A backslash escapes the character after it. A run of N backticks opens a
 * code span that ends at the next run of exactly N backticks; with no such run the backticks are
 * plain text.
 */
function separators(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      i += 2;
    } else if (c === '`') {
      let n = 0;
      while (s[i + n] === '`') n++;
      const close = findRun(s, i + n, n);
      i = close < 0 ? i + n : close + n;
    } else {
      if (c === '|') out.push(i);
      i++;
    }
  }
  return out;
}

/** Index of the next run of exactly n backticks at or after `from`, or -1. */
function findRun(s, from, n) {
  let i = from;
  while (i < s.length) {
    if (s[i] !== '`') {
      i++;
      continue;
    }
    let m = 0;
    while (s[i + m] === '`') m++;
    if (m === n) return i;
    i += m;
  }
  return -1;
}

const trim = (s) => s.replace(/^[ \t]+|[ \t]+$/g, '');

/** True when the line has at least one cell separator. */
function hasSeparator(line) {
  return separators(trim(line)).length > 0;
}

/** The cells of a table row, trimmed. */
function splitRow(line) {
  let s = trim(line);
  if (s.startsWith('|')) s = s.slice(1);
  const seps = separators(s);
  if (seps.length && seps[seps.length - 1] === s.length - 1) {
    s = s.slice(0, -1);
    seps.pop();
  }
  const cells = [];
  let start = 0;
  for (const p of seps) {
    cells.push(trim(s.slice(start, p)));
    start = p + 1;
  }
  cells.push(trim(s.slice(start)));
  return cells;
}

/** The alignments of a delimiter row ('left' | 'right' | 'center' | null), or null if it is not one. */
function parseDelimiter(line) {
  if (!hasSeparator(line)) return null;
  const cells = splitRow(line);
  const out = [];
  for (const c of cells) {
    const m = /^(:?)-+(:?)$/.exec(c);
    if (!m) return null;
    out.push(m[1] && m[2] ? 'center' : m[1] ? 'left' : m[2] ? 'right' : null);
  }
  return out;
}


// ---- table.js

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


// ---- document.js

/** Lines with their endings: [{ text, eol }], eol being '\r\n', '\n' or '' (last line). */
function splitLines(doc) {
  const out = [];
  let start = 0;
  while (start < doc.length) {
    const nl = doc.indexOf('\n', start);
    if (nl < 0) {
      out.push({ text: doc.slice(start), eol: '' });
      break;
    }
    const cr = nl > start && doc[nl - 1] === '\r';
    out.push({ text: doc.slice(start, cr ? nl - 1 : nl), eol: cr ? '\r\n' : '\n' });
    start = nl + 1;
  }
  return out;
}

const indent = (s) => /^ */.exec(s)[0].length;
const isBlank = (s) => /^[ \t]*$/.test(s);
const IGNORE = '<!-- mdfmt-ignore -->';

/** A line's block-quote prefix ("> ", ">>", " > > " ...), its depth, and the rest of the line. */
function container(text) {
  const prefix = /^(?: {0,3}> ?)*/.exec(text)[0];
  return { prefix, depth: (prefix.match(/>/g) || []).length, body: text.slice(prefix.length) };
}

/** The text after the first `depth` quote markers of a line. */
function afterMarkers(text, depth) {
  let s = text;
  for (let k = 0; k < depth; k++) s = s.replace(/^ {0,3}> ?/, '');
  return s;
}

/** The fence that a line opens ({ char, length }), or null. */
function fenceOpen(s) {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(s);
  return m ? { char: m[1][0], length: m[1].length } : null;
}

function fenceCloses(s, fence) {
  const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(s);
  return !!m && m[1][0] === fence.char && m[1].length >= fence.length;
}

/** Number of front-matter lines at the top of the document (0 if there is none). */
function frontMatter(lines) {
  if (!lines.length || lines[0].text !== '---') return 0;
  for (let i = 1; i < lines.length; i++) if (lines[i].text === '---' || lines[i].text === '...') return i + 1;
  return 0;
}

/** Where the table starting at line i ends (exclusive), with its header and delimiter, or null. */
function tableAt(lines, c, i) {
  const a = c[i];
  const b = c[i + 1];
  if (!b || b.depth !== a.depth || isBlank(a.body) || indent(a.body) > 3 || indent(b.body) > 3) return null;
  const aligns = parseDelimiter(b.body);
  if (!aligns || splitRow(a.body).length !== aligns.length) return null;
  let j = i + 2;
  while (j < lines.length && c[j].depth === a.depth && !isBlank(c[j].body) && indent(c[j].body) <= 3 && hasSeparator(c[j].body)) j++;
  return { end: j, aligns };
}

/** Reformat every table in a Markdown document; everything else is left exactly as it was. */
function formatTables(doc) {
  const lines = splitLines(doc);
  const c = lines.map((l) => container(l.text));
  const out = [];
  let i = frontMatter(lines);
  out.push(...lines.slice(0, i));
  while (i < lines.length) {
    const fence = fenceOpen(c[i].body);
    if (fence) {
      const depth = c[i].depth;
      out.push(lines[i]);
      i++;
      while (i < lines.length && c[i].depth >= depth) {
        out.push(lines[i]);
        const closed = fenceCloses(afterMarkers(lines[i].text, depth), fence);
        i++;
        if (closed) break;
      }
      continue;
    }
    if (c[i].body.replace(/^[ \t]+|[ \t]+$/g, '') === IGNORE && i + 1 < lines.length && !fenceOpen(c[i + 1].body)) {
      const t = tableAt(lines, c, i + 1);
      if (t) {
        out.push(...lines.slice(i, t.end));
        i = t.end;
        continue;
      }
    }
    const t = tableAt(lines, c, i);
    if (t) {
      const header = splitRow(c[i].body);
      const body = [];
      for (let k = i + 2; k < t.end; k++) body.push(splitRow(c[k].body));
      formatTable(header, t.aligns, body).forEach((text, k) => out.push({ text: c[i + k].prefix + text, eol: lines[i + k].eol }));
      i = t.end;
      continue;
    }
    out.push(lines[i]);
    i++;
  }
  return out.map((l) => l.text + l.eol).join('');
}


module.exports = { refFormatTables: formatTables };
