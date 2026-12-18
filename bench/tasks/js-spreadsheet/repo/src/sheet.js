'use strict';
const { parseAddress } = require('./address');
const { parse } = require('./parser');
const { evaluate } = require('./evaluate');
const V = require('./values');

const key = (row, col) => `${row},${col}`;

class Sheet {
  constructor() {
    this.cells = new Map(); // key -> { input, ast?, value? }
    this.cache = new Map(); // key -> computed value of a formula cell
    this.dependents = new Map(); // key -> Set of keys of the formulas that read it
  }

  set(addr, input) {
    const { row, col } = parseAddress(addr);
    const k = key(row, col);
    if (input === '') this.cells.delete(k);
    else if (input[0] === '=') {
      let ast = null;
      try {
        ast = parse(input.slice(1));
      } catch {
        ast = null;
      }
      this.cells.set(k, { input, ast });
    } else this.cells.set(k, { input, value: readConstant(input) });
    // the cell and the formulas that read it must be computed again
    this.cache.delete(k);
    for (const d of this.dependents.get(k) || []) this.cache.delete(d);
  }

  input(addr) {
    const { row, col } = parseAddress(addr);
    const c = this.cells.get(key(row, col));
    return c ? c.input : '';
  }

  get(addr) {
    const { row, col } = parseAddress(addr);
    return V.publicValue(this._value(row, col, new Set()));
  }

  _value(row, col, visiting) {
    const k = key(row, col);
    const c = this.cells.get(k);
    if (!c) return V.BLANK;
    if (!('ast' in c)) return c.value;
    if (this.cache.has(k)) return this.cache.get(k);
    if (!c.ast) return V.err('#ERROR!');
    if (visiting.has(k)) return V.err('#CYCLE!');
    visiting.add(k);
    const ctx = {
      cell: (r, cc) => {
        const dk = key(r, cc);
        if (!this.dependents.has(dk)) this.dependents.set(dk, new Set());
        this.dependents.get(dk).add(k);
        return this._value(r, cc, visiting);
      },
    };
    let v = evaluate(c.ast, ctx);
    visiting.delete(k);
    if (v.t === 'blank') v = V.num(0);
    this.cache.set(k, v);
    return v;
  }

  copy(from, to) {
    throw new Error('copy: not implemented yet');
  }

  move(from, to) {
    throw new Error('move: not implemented yet');
  }

  insertRow(n) {
    throw new Error('insertRow: not implemented yet');
  }

  deleteRow(n) {
    throw new Error('deleteRow: not implemented yet');
  }
}

function readConstant(input) {
  if (input[0] === "'") return V.text(input.slice(1));
  if (/^(true|false)$/i.test(input)) return V.bool(input.toLowerCase() === 'true');
  const n = Number(input);
  if (input.trim() !== '' && !Number.isNaN(n)) return V.num(n);
  return V.text(input);
}

module.exports = { Sheet };
