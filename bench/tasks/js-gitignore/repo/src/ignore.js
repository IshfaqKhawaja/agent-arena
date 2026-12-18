'use strict';

// Decides which paths the backup skips, from .gitignore files.
// files: { '': rootText, 'dir/sub': textOfThatDirectorysGitignore, ... }

function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
      } else re += '.*';
    } else if (c === '?') re += '.';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        let body = glob.slice(i + 1, end);
        if (body[0] === '!') body = '^' + body.slice(1);
        re += '[' + body + ']';
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\/]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

function parse(text) {
  const patterns = [];
  text.split('\n').forEach((raw, i) => {
    let line = raw.trim();
    if (!line || line.startsWith('#')) return;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    const anchored = line.startsWith('/');
    if (anchored) line = line.slice(1);
    patterns.push({ text: raw, line: i + 1, negated, dirOnly, anchored, re: globToRegExp(line) });
  });
  return patterns;
}

function createMatcher(files) {
  const root = parse(files[''] || '');

  function check(path, isDir) {
    const name = path.split('/').pop();
    let found = null;
    for (const p of root) {
      if (p.dirOnly && !isDir) continue;
      const target = p.anchored ? path : name;
      if (p.re.test(target)) found = p;
    }
    if (!found) return { ignored: false, file: null, line: null, pattern: null };
    return { ignored: !found.negated, file: '', line: found.line, pattern: found.text };
  }

  return { check, isIgnored: (path, isDir) => check(path, isDir).ignored };
}

// Lists the files of a tree ({ name: content | { ...subtree } }) that the backup keeps.
function walk(tree) {
  const m = createMatcher({ '': typeof tree['.gitignore'] === 'string' ? tree['.gitignore'] : '' });
  const kept = [];
  const ignored = [];
  const visit = (dir, prefix) => {
    for (const [name, v] of Object.entries(dir)) {
      const p = prefix + name;
      if (typeof v === 'string') (m.isIgnored(p, false) ? ignored : kept).push(p);
      else if (m.isIgnored(p, true)) ignored.push(p + '/');
      else visit(v, p + '/');
    }
  };
  visit(tree, '');
  return { kept, ignored };
}

module.exports = { createMatcher, walk };
