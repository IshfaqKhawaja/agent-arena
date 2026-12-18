'use strict';
const { splitRow, parseDelimiter, hasSeparator } = require('./cells');
const { formatTable } = require('./table');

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

module.exports = { formatTables, splitLines, fenceOpen, fenceCloses, container, afterMarkers };
