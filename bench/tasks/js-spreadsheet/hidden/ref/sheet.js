'use strict';
const { MAX_ROW, MAX_COL, parseAddress, parseArea, refText, inSheet } = require('./address');
const { parseFormula, ReadError } = require('./parser');
const { evaluate, referredAreas } = require('./evaluate');
const V = require('./values');

const key = (row, col) => row * 32768 + col;

/** A cell from the text given to set(); null for a blank cell. */
function makeCell(input) {
  if (typeof input !== 'string') throw new Error('cell input must be a string');
  if (input === '') return null;
  if (input[0] === '=') {
    let parsed;
    try {
      parsed = parseFormula(input);
    } catch (e) {
      if (!(e instanceof ReadError)) throw e;
      return { input, formula: true, ast: null, items: [] };
    }
    const canonical = rewrite(input, parsed.items, (r) => r, (a, b) => [a, b]);
    if (canonical !== input) parsed = parseFormula(canonical);
    return { input: canonical, formula: true, ast: parsed.ast, items: parsed.items };
  }
  if (input[0] === "'") return { input, value: V.text(input.slice(1)) };
  const b = V.parseBoolText(input);
  if (b !== null) return { input, value: V.bool(b) };
  const n = V.parseNumberText(input);
  if (n !== null) return { input, value: V.num(n) };
  return { input, value: V.text(input) };
}

/**
 * The formula text with its references changed: mapRef(ref) -> ref | null (#REF!),
 * mapRange(a, b) -> [a, b] | null. Everything else is kept as typed.
 */
function rewrite(input, items, mapRef, mapRange) {
  const parts = [];
  for (const it of items) {
    if (it.kind === 'ref') {
      const r = mapRef(it.ref);
      parts.push([it.start, it.end, r ? refText(r) : '#REF!']);
    } else {
      const m = mapRange(it.a, it.b);
      if (!m) parts.push([it.aStart, it.bEnd, '#REF!']);
      else {
        parts.push([it.aStart, it.aEnd, refText(m[0])]);
        parts.push([it.bStart, it.bEnd, refText(m[1])]);
      }
    }
  }
  let out = '';
  let at = 0;
  for (const [s, e, t] of parts) {
    out += input.slice(at, s) + t;
    at = e;
  }
  return out + input.slice(at);
}

function rewriteCell(cell, mapRef, mapRange) {
  if (!cell.formula || !cell.ast) return cell;
  return makeCell(rewrite(cell.input, cell.items, mapRef, mapRange));
}

const both = (f) => (a, b) => {
  const x = f(a);
  const y = f(b);
  return x && y ? [x, y] : null;
};

class Sheet {
  constructor() {
    this.cells = new Map(); // key -> { row, col, cell }
    this.values = null; // key -> value, after a recalculation
  }

  set(addr, input) {
    const { row, col } = parseAddress(addr);
    this._put(row, col, makeCell(input));
  }

  _put(row, col, cell) {
    const k = key(row, col);
    if (cell) this.cells.set(k, { row, col, cell });
    else this.cells.delete(k);
    this.values = null;
  }

  input(addr) {
    const { row, col } = parseAddress(addr);
    const e = this.cells.get(key(row, col));
    return e ? e.cell.input : '';
  }

  get(addr) {
    const { row, col } = parseAddress(addr);
    if (!this.values) this._recalculate();
    return V.publicValue(this.values.get(key(row, col)) || V.BLANK);
  }

  copy(from, to) {
    const src = parseAddress(from);
    const target = parseArea(to);
    const e = this.cells.get(key(src.row, src.col));
    const cell = e ? e.cell : null;
    for (let r = target.top; r <= target.bottom; r++) {
      for (let c = target.left; c <= target.right; c++) {
        if (!cell) this._put(r, c, null);
        else if (!cell.formula || !cell.ast) this._put(r, c, makeCell(cell.input));
        else {
          const dr = r - src.row;
          const dc = c - src.col;
          const shift = (ref) => {
            const row = ref.absRow ? ref.row : ref.row + dr;
            const col = ref.absCol ? ref.col : ref.col + dc;
            return inSheet(row, col) ? { ...ref, row, col } : null;
          };
          this._put(r, c, rewriteCell(cell, shift, both(shift)));
        }
      }
    }
  }

  move(from, to) {
    const src = parseArea(from);
    const dest = parseAddress(to);
    const dr = dest.row - src.top;
    const dc = dest.col - src.left;
    const dst = { top: src.top + dr, bottom: src.bottom + dr, left: src.left + dc, right: src.right + dc };
    if (!inSheet(dst.bottom, dst.right)) throw new Error(`move: ${from} to ${to} leaves the sheet`);
    const inside = (x, r, c) => r >= x.top && r <= x.bottom && c >= x.left && c <= x.right;
    const within = (x, y) => x.top >= y.top && x.bottom <= y.bottom && x.left >= y.left && x.right <= y.right;
    const disjoint = (x, y) => x.bottom < y.top || y.bottom < x.top || x.right < y.left || y.right < x.left;
    const mapRef = (ref) => {
      if (inside(src, ref.row, ref.col)) return { ...ref, row: ref.row + dr, col: ref.col + dc };
      if (inside(dst, ref.row, ref.col)) return null;
      return ref;
    };
    const mapRange = (a, b) => {
      const x = { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row), left: Math.min(a.col, b.col), right: Math.max(a.col, b.col) };
      if (within(x, src)) return [mapRef(a), mapRef(b)];
      if (within(x, dst) && disjoint(x, src)) return null;
      return [a, b];
    };
    const old = this.cells;
    this.cells = new Map();
    const moved = [];
    for (const { row, col, cell } of old.values()) {
      const c = rewriteCell(cell, mapRef, mapRange);
      if (inside(src, row, col)) moved.push({ row: row + dr, col: col + dc, cell: c });
      else if (!inside(dst, row, col)) this.cells.set(key(row, col), { row, col, cell: c });
    }
    for (const e of moved) this.cells.set(key(e.row, e.col), e);
    this.values = null;
  }

  insertRow(n) {
    checkRow(n);
    const shift = (ref) => (ref.row < n ? ref : ref.row + 1 > MAX_ROW ? null : { ...ref, row: ref.row + 1 });
    this._restructure((row) => (row < n ? row : row + 1 > MAX_ROW ? null : row + 1), shift, both(shift));
  }

  deleteRow(n) {
    checkRow(n);
    const single = (ref) => (ref.row < n ? ref : ref.row === n ? null : { ...ref, row: ref.row - 1 });
    const range = (a, b) => {
      if (a.row === n && b.row === n) return null;
      const corner = (x, other) => {
        if (x.row > n || (x.row === n && x.row > other.row)) return { ...x, row: x.row - 1 };
        return x;
      };
      return [corner(a, b), corner(b, a)];
    };
    this._restructure((row) => (row < n ? row : row === n ? null : row - 1), single, range);
  }

  _restructure(moveRow, mapRef, mapRange) {
    const old = this.cells;
    this.cells = new Map();
    for (const { row, col, cell } of old.values()) {
      const r = moveRow(row);
      if (r !== null) this.cells.set(key(r, col), { row: r, col, cell: rewriteCell(cell, mapRef, mapRange) });
    }
    this.values = null;
  }

  _recalculate() {
    const formulas = [];
    for (const e of this.cells.values()) if (e.cell.formula && e.cell.ast) formulas.push(e);
    const isFormula = (k) => {
      const e = this.cells.get(k);
      return e && e.cell.formula && e.cell.ast;
    };
    // Which formula cells each formula refers to (whether or not that part is evaluated).
    const deps = new Map();
    for (const e of formulas) {
      const out = new Set();
      for (const a of referredAreas(e.cell.ast)) {
        const size = (a.bottom - a.top + 1) * (a.right - a.left + 1);
        if (size <= 4096) {
          for (let r = a.top; r <= a.bottom; r++) for (let c = a.left; c <= a.right; c++) if (isFormula(key(r, c))) out.add(key(r, c));
        } else {
          for (const f of formulas) if (f.row >= a.top && f.row <= a.bottom && f.col >= a.left && f.col <= a.right) out.add(key(f.row, f.col));
        }
      }
      deps.set(key(e.row, e.col), [...out]);
    }

    const values = new Map();
    for (const [k, e] of this.cells) if (!e.cell.formula) values.set(k, e.cell.value);
      else if (!e.cell.ast) values.set(k, V.err('#ERROR!'));

    const ctx = {
      cell: (row, col) => values.get(key(row, col)) || V.BLANK,
      rangeValues: (a) => {
        const size = (a.bottom - a.top + 1) * (a.right - a.left + 1);
        const out = [];
        if (size <= 4096) {
          for (let r = a.top; r <= a.bottom; r++) {
            for (let c = a.left; c <= a.right; c++) {
              const v = values.get(key(r, c));
              if (v) out.push(v);
            }
          }
          return out;
        }
        const inside = [...this.cells.values()].filter((e) => e.row >= a.top && e.row <= a.bottom && e.col >= a.left && e.col <= a.right);
        inside.sort((x, y) => x.row - y.row || x.col - y.col);
        for (const e of inside) out.push(values.get(key(e.row, e.col)));
        return out;
      },
    };

    // Tarjan's strongly connected components, without recursion. Components come out with
    // everything they depend on before them.
    const index = new Map();
    const low = new Map();
    const onStack = new Set();
    const stack = [];
    let counter = 0;
    const finish = (component) => {
      const cyclic = component.length > 1 || deps.get(component[0]).includes(component[0]);
      for (const k of component) {
        if (cyclic) values.set(k, V.err('#CYCLE!'));
        else {
          let v = evaluate(this.cells.get(k).cell.ast, ctx);
          if (v.t === 'blank') v = V.num(0);
          values.set(k, v);
        }
      }
    };
    for (const e of formulas) {
      const root = key(e.row, e.col);
      if (index.has(root)) continue;
      const work = [[root, 0]];
      index.set(root, counter);
      low.set(root, counter++);
      stack.push(root);
      onStack.add(root);
      while (work.length) {
        const frame = work[work.length - 1];
        const [v, i] = frame;
        const ds = deps.get(v);
        if (i < ds.length) {
          frame[1]++;
          const w = ds[i];
          if (!index.has(w)) {
            index.set(w, counter);
            low.set(w, counter++);
            stack.push(w);
            onStack.add(w);
            work.push([w, 0]);
          } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
          continue;
        }
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(v)));
        }
        if (low.get(v) === index.get(v)) {
          const component = [];
          let w;
          do {
            w = stack.pop();
            onStack.delete(w);
            component.push(w);
          } while (w !== v);
          finish(component);
        }
      }
    }
    this.values = values;
  }
}

function checkRow(n) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_ROW) throw new Error(`invalid row: ${n}`);
}

module.exports = { Sheet, MAX_ROW, MAX_COL };
