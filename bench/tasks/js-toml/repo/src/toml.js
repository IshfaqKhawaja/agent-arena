'use strict';
const { TomlError } = require('./errors');

// Reads the configuration files of the service. Handles the forms we have used so far:
// key = value lines and [table] headers.

function parseValue(raw, line) {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"');
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    return inner ? inner.split(',').map((x) => x.trim()).filter(Boolean).map((x) => parseValue(x, line)) : [];
  }
  const n = Number(v.replace(/_/g, ''));
  if (v !== '' && !Number.isNaN(n)) return n;
  throw new TomlError(`invalid value ${v}`, line);
}

function stripComment(s) {
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#') return s.slice(0, i);
  }
  return s;
}

function parse(text) {
  const root = {};
  let current = root;
  text.split(/\r?\n/).forEach((rawLine, i) => {
    const line = i + 1;
    const s = stripComment(rawLine).trim();
    if (!s) return;
    if (s.startsWith('[')) {
      const name = s.slice(1, -1).trim();
      current = root;
      for (const part of name.split('.')) {
        const key = part.trim().replace(/^"|"$/g, '');
        current[key] = current[key] || {};
        current = current[key];
      }
      return;
    }
    const eq = s.indexOf('=');
    if (eq < 0) throw new TomlError('expected =', line);
    const key = s.slice(0, eq).trim().replace(/^"|"$/g, '');
    current[key] = parseValue(s.slice(eq + 1), line);
  });
  return root;
}

module.exports = { parse };
