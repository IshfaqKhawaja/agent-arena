'use strict';

// Writes settings back as TOML: plain values first, then one [section] per sub-table.
function stringify(table, prefix = '') {
  const lines = [];
  const sections = [];
  for (const [key, value] of Object.entries(table)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) sections.push([key, value]);
    else lines.push(`${key} = ${JSON.stringify(value)}`);
  }
  let out = lines.length ? lines.join('\n') + '\n' : '';
  for (const [key, value] of sections) {
    const name = prefix ? `${prefix}.${key}` : key;
    out += `${out ? '\n' : ''}[${name}]\n` + stringify(value, name);
  }
  return out;
}

module.exports = { stringify };
