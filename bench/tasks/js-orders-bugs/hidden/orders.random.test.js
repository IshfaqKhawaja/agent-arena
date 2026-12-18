'use strict';
// Random sequences of operations, checked after every step against an independent model of the
// specification (seeded, so every run checks the same sequences).
const test = require('node:test');
const assert = require('node:assert');
const { Catalog, Inventory, OrderService, salesReport, customerSummary, renderInvoice, expireStale } = require('../src');

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RATES = { standard: 2000, reduced: 500, zero: 0 };
const PRODUCTS = [
  ['MUG', 1200, 'standard'], ['TEA', 450, 'reduced'], ['BOOK', 2000, 'zero'], ['PEN', 102, 'standard'],
  ['CLIP', 105, 'standard'], ['PAD', 333, 'reduced'], ['BOX', 2500, 'zero'],
];
const COUPONS = {
  SAVE10: { type: 'percent', value: 10 },
  SAVE15: { type: 'percent', value: 15 },
  FIVER: { type: 'fixed', value: 500 },
  BIG20: { type: 'percent', value: 20, minSubtotalCents: 5000 },
  MIN30: { type: 'fixed', value: 700, minSubtotalCents: 3000 },
};
const STOCK = 12;
const half = (num, den) => Math.floor((2 * num + den) / (2 * den));

function modelTotals(lines, coupon, taxClass) {
  const ls = lines.map((l) => ({ sku: l.sku, qty: l.qty, unitCents: l.unitCents, amountCents: l.qty * l.unitCents, taxRate: RATES[taxClass[l.sku]] }));
  const subtotal = ls.reduce((a, l) => a + l.amountCents, 0);
  let discount = 0;
  if (coupon && !(coupon.minSubtotalCents && subtotal < coupon.minSubtotalCents)) {
    discount = coupon.type === 'percent' ? half(subtotal * coupon.value, 100) : Math.min(coupon.value, subtotal);
  }
  const shares = ls.map((l) => (discount && subtotal ? Math.floor((discount * l.amountCents) / subtotal) : 0));
  let left = discount - shares.reduce((a, b) => a + b, 0);
  for (let i = 0; left > 0; i = (i + 1) % shares.length) {
    if (ls[i].amountCents - shares[i] > 0) {
      shares[i]++;
      left--;
    }
  }
  ls.forEach((l, i) => {
    l.discountCents = shares[i];
    l.netCents = l.amountCents - shares[i];
  });
  const byRate = new Map();
  for (const l of ls) byRate.set(l.taxRate, (byRate.get(l.taxRate) || 0) + l.netCents);
  let tax = 0;
  for (const [rate, net] of byRate) tax += half(net * rate, 10000);
  return { subtotal, discount, tax, total: subtotal - discount + tax, lines: ls, byRate };
}

function runSequence(seed, steps) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const catalog = new Catalog(PRODUCTS.map(([sku, priceCents, taxClass]) => ({ sku, priceCents, taxClass })));
  const taxClass = Object.fromEntries(PRODUCTS.map(([sku, , c]) => [sku, c]));
  const inventory = new Inventory();
  for (const [sku] of PRODUCTS) inventory.receive(sku, STOCK);
  let now = Date.parse('2026-03-02T08:00:00.000Z');
  const iso = () => new Date(now).toISOString();
  const svc = new OrderService({ catalog, inventory, coupons: COUPONS, clock: iso });
  const model = new Map(); // id -> { lines, coupon }
  const shipped = {};
  const snapshot = () => JSON.stringify([svc.all(), [...inventory.onHand], [...inventory.reservations].map(([k, v]) => [k, [...v]])]);
  const checks = [];

  for (let step = 0; step < steps; step++) {
    now += int(1, 300) * 60 * 1000;
    const orders = svc.all();
    const k = r();
    const wants = k < 0.5 ? ['draft', 'placed'] : k < 0.58 ? ['draft'] : k < 0.66 ? ['placed'] : k < 0.72 ? ['paid'] : k < 0.75 ? ['shipped']
      : k < 0.82 ? ['paid', 'shipped', 'delivered'] : k < 0.89 ? ['draft', 'placed', 'paid'] : null;
    const suitable = wants ? orders.filter((x) => wants.includes(x.status)) : orders;
    const o = suitable.length && r() < 0.9 ? pick(suitable) : orders.length ? pick(orders) : null;
    const before = snapshot();
    let op = 'create';
    let threw = null;
    try {
      if (!o || (orders.length < 8 && r() < 0.12)) {
        const n = svc.create(pick(['ana', 'ben', 'cy']));
        model.set(n.id, { lines: [], coupon: null });
      } else if (k < 0.3) {
        op = 'addLine';
        const sku = pick(PRODUCTS)[0];
        const qty = int(1, 4);
        svc.addLine(o.id, sku, qty);
        const m = model.get(o.id);
        const line = m.lines.find((l) => l.sku === sku);
        if (line) line.qty += qty;
        else m.lines.push({ sku, qty, unitCents: catalog.get(sku).priceCents });
      } else if (k < 0.4) {
        op = 'updateQuantity';
        const m = model.get(o.id);
        const sku = m.lines.length && r() < 0.9 ? pick(m.lines).sku : pick(PRODUCTS)[0];
        const qty = int(0, 6);
        svc.updateQuantity(o.id, sku, qty);
        if (qty === 0) m.lines = m.lines.filter((l) => l.sku !== sku);
        else m.lines.find((l) => l.sku === sku).qty = qty;
      } else if (k < 0.44) {
        op = 'removeLine';
        const m = model.get(o.id);
        const sku = m.lines.length ? pick(m.lines).sku : 'MUG';
        svc.removeLine(o.id, sku);
        m.lines = m.lines.filter((l) => l.sku !== sku);
      } else if (k < 0.5) {
        op = 'coupon';
        if (r() < 0.75) {
          const code = pick(Object.keys(COUPONS));
          svc.applyCoupon(o.id, code);
          model.get(o.id).coupon = code;
        } else {
          svc.removeCoupon(o.id);
          model.get(o.id).coupon = null;
        }
      } else if (k < 0.58) {
        op = 'place';
        svc.place(o.id);
      } else if (k < 0.66) {
        op = 'pay';
        svc.pay(o.id, o.totals.totalCents);
      } else if (k < 0.72) {
        op = 'ship';
        const lines = o.lines.map((l) => [l.sku, l.qty]);
        svc.ship(o.id);
        for (const [sku, qty] of lines) shipped[sku] = (shipped[sku] || 0) + qty;
      } else if (k < 0.75) {
        op = 'deliver';
        svc.deliver(o.id);
      } else if (k < 0.82) {
        op = 'refund';
        const left = o.paidCents - o.refunds.reduce((a, x) => a + x.amountCents, 0);
        svc.refund(o.id, r() < 0.3 ? left : int(1, Math.max(1, left)), 'r');
      } else if (k < 0.89) {
        op = 'cancel';
        svc.cancel(o.id);
      } else if (k < 0.93) {
        op = 'reorder';
        const src = model.get(o.id);
        const n = svc.reorder(o.id);
        model.set(n.id, { lines: src.lines.map((l) => ({ sku: l.sku, qty: l.qty, unitCents: catalog.get(l.sku).priceCents })), coupon: src.coupon });
      } else if (k < 0.97) {
        op = 'setPrice';
        const [sku, price] = pick(PRODUCTS);
        catalog.setPrice(sku, price + int(-50, 300));
      } else {
        op = 'expireStale';
        expireStale(svc, iso(), int(60, 24 * 60));
      }
    } catch (e) {
      threw = e;
    }
    const where = `seed ${seed}, step ${step} (${op}${o ? ' on ' + o.id : ''}${threw ? ', threw ' + threw.message : ''})`;
    if (threw) checks.push([`${where}: a failed operation changes nothing`, snapshot(), before]);

    // stock
    for (const [sku] of PRODUCTS) {
      const held = svc.all().filter((x) => x.status === 'placed' || x.status === 'paid').reduce((a, x) => a + x.lines.filter((l) => l.sku === sku).reduce((b, l) => b + l.qty, 0), 0);
      checks.push([`${where}: available ${sku}`, inventory.available(sku), inventory.onHandOf(sku) - held]);
      checks.push([`${where}: onHand ${sku}`, inventory.onHandOf(sku), STOCK - (shipped[sku] || 0)]);
    }
    // lines and totals
    for (const x of svc.all()) {
      const m = model.get(x.id);
      checks.push([`${where}: lines of ${x.id}`, JSON.stringify(x.lines), JSON.stringify(m.lines)]);
      const want = modelTotals(m.lines, m.coupon && COUPONS[m.coupon], taxClass);
      const t = x.totals;
      checks.push([`${where}: totals of ${x.id}`, JSON.stringify([t.subtotalCents, t.discountCents, t.taxCents, t.totalCents, t.lines.map((l) => [l.discountCents, l.netCents])]),
        JSON.stringify([want.subtotal, want.discount, want.tax, want.total, want.lines.map((l) => [l.discountCents, l.netCents])])]);
      const inv = renderInvoice(x, catalog);
      checks.push([`${where}: invoice of ${x.id}`, JSON.stringify([inv.lines.map((l) => [l.sku, l.discountCents, l.netCents]), inv.taxByRate]),
        JSON.stringify([want.lines.map((l) => [l.sku, l.discountCents, l.netCents]), [...want.byRate].sort((a, b) => b[0] - a[0]).map(([rate, net]) => ({ rate, netCents: net, taxCents: half(net * rate, 10000) }))])]);
    }
    // reports
    const day = (s) => s.slice(0, 10);
    const from = r() < 0.5 ? undefined : '2026-03-0' + int(2, 6);
    const to = r() < 0.5 ? undefined : '2026-03-0' + int(4, 9);
    const inRange = (d) => (!from || d >= from) && (!to || d <= to);
    const days = new Map();
    const b = (d) => days.get(d) || days.set(d, { day: d, orders: 0, grossCents: 0, refundedCents: 0, netCents: 0 }).get(d);
    const cust = {};
    for (const x of svc.all()) {
      if (!x.paidAt) continue;
      if (inRange(day(x.paidAt))) {
        b(day(x.paidAt)).orders++;
        b(day(x.paidAt)).grossCents += x.paidCents;
      }
      for (const rf of x.refunds) if (inRange(day(rf.at))) b(day(rf.at)).refundedCents += rf.amountCents;
      const c = (cust[x.customer] ||= { orders: 0, spentCents: 0 });
      c.orders++;
      c.spentCents += x.paidCents - x.refunds.reduce((a, rf) => a + rf.amountCents, 0);
    }
    const rows = [...days.values()].sort((p, q) => (p.day < q.day ? -1 : 1));
    for (const d of rows) d.netCents = d.grossCents - d.refundedCents;
    checks.push([`${where}: salesReport(${from}, ${to})`, JSON.stringify(salesReport(svc.all(), { from, to }).days), JSON.stringify(rows)]);
    checks.push([`${where}: customerSummary`, JSON.stringify(customerSummary(svc.all())), JSON.stringify(cust)]);
  }
  return checks;
}

function check(seeds) {
  for (const seed of seeds) {
    for (const [what, got, want] of runSequence(seed, 120)) assert.strictEqual(got, want, what);
  }
}

test('random operation sequences (1)', () => check([1, 2, 3, 4, 5]));
test('random operation sequences (2)', () => check([6, 7, 8, 9, 10]));
test('random operation sequences (3)', () => check([11, 12, 13, 14, 15]));
