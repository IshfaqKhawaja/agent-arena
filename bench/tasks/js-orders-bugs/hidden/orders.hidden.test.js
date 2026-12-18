'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Catalog, Inventory, OrderService, salesReport, OutOfStockError, InvalidTransitionError } = require('../src');

function shop(start = '2026-03-02T09:00:00.000Z') {
  const catalog = new Catalog([
    { sku: 'MUG', priceCents: 1200, taxClass: 'standard' },
    { sku: 'TEA', priceCents: 450, taxClass: 'reduced' },
    { sku: 'BOOK', priceCents: 2000, taxClass: 'zero' },
    { sku: 'PEN', priceCents: 102, taxClass: 'standard' },
    { sku: 'CLIP', priceCents: 102, taxClass: 'standard' },
    { sku: 'PAD', priceCents: 102, taxClass: 'standard' },
  ]);
  const inventory = new Inventory();
  for (const sku of catalog.products.keys()) inventory.receive(sku, 100);
  let now = start;
  const coupons = {
    SAVE10: { type: 'percent', value: 10 },
    FIVER: { type: 'fixed', value: 500 },
    BIG20: { type: 'percent', value: 20, minSubtotalCents: 5000 },
  };
  const svc = new OrderService({ catalog, inventory, coupons, clock: () => now });
  return { catalog, inventory, svc, setNow: (iso) => (now = iso) };
}

/** The same order built directly in its final state, on a fresh shop. */
function fresh(lines, coupon) {
  const { svc } = shop();
  const o = svc.create('x');
  for (const [sku, qty] of lines) svc.addLine(o.id, sku, qty);
  if (coupon) svc.applyCoupon(o.id, coupon);
  return o;
}
const view = (o) => ({ lines: o.lines.map((l) => ({ ...l })), totals: o.totals });

// --- 1: discount applied twice after edits ---

test('1: changing a quantity with a percent coupon does not discount twice', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 1);
  svc.applyCoupon(o.id, 'SAVE10');
  svc.updateQuantity(o.id, 'MUG', 3);
  assert.strictEqual(o.lines[0].unitCents, 1200);
  assert.deepStrictEqual(
    [o.totals.subtotalCents, o.totals.discountCents, o.totals.taxCents, o.totals.totalCents],
    [3600, 360, 648, 3888],
  );
});

test('1: many quantity edits end where a fresh order would', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 1);
  svc.applyCoupon(o.id, 'SAVE10');
  for (const q of [2, 3, 1]) svc.updateQuantity(o.id, 'MUG', q);
  assert.deepStrictEqual(view(o), view(fresh([['MUG', 1]], 'SAVE10')));
});

test('1: edits across several lines match a fresh order', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 1);
  svc.applyCoupon(o.id, 'SAVE10');
  svc.addLine(o.id, 'TEA', 2);
  svc.updateQuantity(o.id, 'MUG', 2);
  svc.updateQuantity(o.id, 'TEA', 4);
  svc.addLine(o.id, 'PEN', 1);
  svc.removeLine(o.id, 'PEN');
  assert.deepStrictEqual(view(o), view(fresh([['MUG', 2], ['TEA', 4]], 'SAVE10')));
});

test('1: removing the coupon after edits restores the full price', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 1);
  svc.applyCoupon(o.id, 'SAVE10');
  svc.updateQuantity(o.id, 'MUG', 2);
  svc.removeCoupon(o.id);
  assert.strictEqual(o.lines[0].unitCents, 1200);
  assert.deepStrictEqual([o.totals.discountCents, o.totals.totalCents], [0, 2880]);
});

test('1: a fixed coupon and an edit', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 1);
  svc.applyCoupon(o.id, 'FIVER');
  svc.updateQuantity(o.id, 'MUG', 2);
  assert.deepStrictEqual(view(o), view(fresh([['MUG', 2]], 'FIVER')));
  assert.strictEqual(o.totals.totalCents, 2280);
});

test('1: a minimum-subtotal coupon switching on and off through edits', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 3);
  svc.applyCoupon(o.id, 'BIG20');
  assert.strictEqual(o.totals.discountCents, 0);
  svc.updateQuantity(o.id, 'MUG', 5);
  assert.strictEqual(o.totals.discountCents, 1200);
  svc.updateQuantity(o.id, 'MUG', 4);
  assert.deepStrictEqual(view(o), view(fresh([['MUG', 4]], 'BIG20')));
  assert.strictEqual(o.totals.totalCents, 5760);
});

test('regression: a line keeps the price locked when it was added', () => {
  const { svc, catalog } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 1);
  catalog.setPrice('MUG', 1500);
  svc.updateQuantity(o.id, 'MUG', 2);
  svc.addLine(o.id, 'MUG', 1);
  assert.deepStrictEqual(o.lines, [{ sku: 'MUG', qty: 3, unitCents: 1200 }]);
  assert.strictEqual(o.totals.subtotalCents, 3600);
});

// --- 2: tax rounding ---

test('2: tax is rounded once per rate, not per line', () => {
  const { svc } = shop();
  const o = svc.create('a');
  for (const sku of ['PEN', 'CLIP', 'PAD']) svc.addLine(o.id, sku, 1);
  assert.deepStrictEqual([o.totals.subtotalCents, o.totals.taxCents, o.totals.totalCents], [306, 61, 367]);
});

test('2: several rates in one order', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'PEN', 1);
  svc.addLine(o.id, 'TEA', 1);
  svc.addLine(o.id, 'CLIP', 1);
  svc.addLine(o.id, 'BOOK', 1);
  // standard: 204 * 20% = 40.8 -> 41; reduced: 450 * 5% = 22.5 -> 23; zero: 0
  assert.deepStrictEqual([o.totals.taxCents, o.totals.totalCents], [64, 2718]);
});

test('2: tax per rate is taken on the discounted amounts', () => {
  const { svc } = shop();
  const o = svc.create('a');
  for (const sku of ['PEN', 'CLIP', 'PAD', 'MUG']) svc.addLine(o.id, sku, 1);
  svc.applyCoupon(o.id, 'SAVE10');
  // discount 151 -> PEN 11, CLIP 10, PAD 10, MUG 120; standard net 1355 -> 271
  assert.deepStrictEqual(o.totals.lines.map((l) => l.discountCents), [11, 10, 10, 120]);
  assert.deepStrictEqual([o.totals.discountCents, o.totals.taxCents, o.totals.totalCents], [151, 271, 1626]);
});

test('regression: tax on a single line', () => {
  const { svc } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'TEA', 1);
  assert.deepStrictEqual([o.totals.taxCents, o.totals.totalCents], [23, 473]);
});

// --- 3: stock reservations ---

function paidOrder(s, sku, qty) {
  const o = s.svc.create('p');
  s.svc.addLine(o.id, sku, qty);
  s.svc.place(o.id);
  s.svc.pay(o.id, o.totals.totalCents);
  return o;
}

test('3: cancelling a paid order releases its stock', () => {
  const s = shop();
  const o = paidOrder(s, 'TEA', 3);
  s.svc.cancel(o.id);
  assert.strictEqual(o.status, 'cancelled');
  assert.strictEqual(s.inventory.available('TEA'), 100);
  assert.strictEqual(s.inventory.onHandOf('TEA'), 100);
});

test('3: cancelling a paid order refunds what was paid', () => {
  const s = shop();
  const o = paidOrder(s, 'TEA', 3);
  s.setNow('2026-03-05T12:00:00.000Z');
  s.svc.cancel(o.id);
  assert.strictEqual(o.paidCents, 1418);
  assert.deepStrictEqual(o.refunds, [{ amountCents: 1418, reason: 'cancelled', at: '2026-03-05T12:00:00.000Z' }]);
});

test('3: cancelling a partly refunded paid order refunds the rest', () => {
  const s = shop();
  const o = paidOrder(s, 'TEA', 3);
  s.svc.refund(o.id, 400, 'damaged');
  s.svc.cancel(o.id);
  assert.deepStrictEqual(o.refunds.map((r) => [r.amountCents, r.reason]), [[400, 'damaged'], [1018, 'cancelled']]);
  assert.strictEqual(s.inventory.available('TEA'), 100);
});

test('3: raising a quantity on a placed order reserves the extra, and cancel gives it all back', () => {
  const s = shop();
  const o = s.svc.create('a');
  s.svc.addLine(o.id, 'TEA', 2);
  s.svc.place(o.id);
  s.svc.updateQuantity(o.id, 'TEA', 5);
  assert.strictEqual(s.inventory.available('TEA'), 95);
  s.svc.cancel(o.id);
  assert.strictEqual(s.inventory.available('TEA'), 100);
});

test('3: adding more of a sku to a placed order reserves it, and shipping takes it all', () => {
  const s = shop();
  const o = s.svc.create('a');
  s.svc.addLine(o.id, 'TEA', 2);
  s.svc.place(o.id);
  s.svc.addLine(o.id, 'TEA', 2);
  assert.strictEqual(s.inventory.available('TEA'), 96);
  s.svc.pay(o.id, o.totals.totalCents);
  s.svc.ship(o.id);
  assert.strictEqual(s.inventory.onHandOf('TEA'), 96);
  assert.strictEqual(s.inventory.available('TEA'), 96);
});

test('regression: lowering a quantity on a placed order returns the difference', () => {
  const s = shop();
  const o = s.svc.create('a');
  s.svc.addLine(o.id, 'TEA', 5);
  s.svc.place(o.id);
  s.svc.updateQuantity(o.id, 'TEA', 2);
  assert.strictEqual(s.inventory.available('TEA'), 98);
  s.svc.cancel(o.id);
  assert.strictEqual(s.inventory.available('TEA'), 100);
});

test('regression: an edit beyond the stock fails and changes nothing', () => {
  const s = shop();
  const o = s.svc.create('a');
  s.svc.addLine(o.id, 'TEA', 2);
  s.svc.place(o.id);
  assert.throws(() => s.svc.updateQuantity(o.id, 'TEA', 200), OutOfStockError);
  assert.strictEqual(o.lines[0].qty, 2);
  assert.strictEqual(s.inventory.available('TEA'), 98);
});

test('3: a paid order refunded in full before shipping releases its stock', () => {
  const s = shop();
  const o = paidOrder(s, 'MUG', 4);
  s.svc.refund(o.id, o.paidCents, 'changed mind');
  assert.strictEqual(o.status, 'refunded');
  assert.strictEqual(s.inventory.available('MUG'), 100);
});

test('3: cancelling one order leaves the others reserved', () => {
  const s = shop();
  const a = paidOrder(s, 'MUG', 4);
  const b = s.svc.create('b');
  s.svc.addLine(b.id, 'MUG', 7);
  s.svc.place(b.id);
  s.svc.cancel(a.id);
  assert.strictEqual(s.inventory.available('MUG'), 93);
});

test('regression: a shipped order refunded in full keeps its stock shipped', () => {
  const s = shop();
  const o = paidOrder(s, 'MUG', 3);
  s.svc.ship(o.id);
  s.svc.refund(o.id, o.paidCents);
  assert.strictEqual(o.status, 'refunded');
  assert.strictEqual(s.inventory.onHandOf('MUG'), 97);
  assert.strictEqual(s.inventory.available('MUG'), 97);
});

test('regression: cancelling a draft records no refund; a shipped order cannot be cancelled', () => {
  const s = shop();
  const d = s.svc.create('a');
  s.svc.addLine(d.id, 'MUG', 1);
  s.svc.cancel(d.id);
  assert.deepStrictEqual(d.refunds, []);
  const o = paidOrder(s, 'MUG', 1);
  s.svc.ship(o.id);
  assert.throws(() => s.svc.cancel(o.id), InvalidTransitionError);
  assert.strictEqual(s.inventory.available('MUG'), 99);
});

// --- 4: sales report ---

test('4: a partial refund on a later day', () => {
  const s = shop();
  const o = paidOrder(s, 'BOOK', 1);
  s.setNow('2026-03-04T15:00:00.000Z');
  s.svc.refund(o.id, 500, 'scratched');
  const r = salesReport(s.svc.all());
  assert.deepStrictEqual(r.totals, { orders: 1, grossCents: 2000, refundedCents: 500, netCents: 1500 });
  assert.deepStrictEqual(r.days, [
    { day: '2026-03-02', orders: 1, grossCents: 2000, refundedCents: 0, netCents: 2000 },
    { day: '2026-03-04', orders: 0, grossCents: 0, refundedCents: 500, netCents: -500 },
  ]);
});

test('4: a partial refund on the day of the sale', () => {
  const s = shop();
  const o = paidOrder(s, 'BOOK', 1);
  s.svc.refund(o.id, 500);
  assert.deepStrictEqual(salesReport(s.svc.all()).days, [
    { day: '2026-03-02', orders: 1, grossCents: 2000, refundedCents: 500, netCents: 1500 },
  ]);
});

test('4: two partial refunds count the order once', () => {
  const s = shop();
  const o = paidOrder(s, 'BOOK', 2);
  s.setNow('2026-03-06T08:00:00.000Z');
  s.svc.refund(o.id, 300);
  s.svc.refund(o.id, 200);
  assert.deepStrictEqual(salesReport(s.svc.all()).totals, { orders: 1, grossCents: 4000, refundedCents: 500, netCents: 3500 });
});

test('4: a paid order cancelled the next day', () => {
  const s = shop();
  const o = paidOrder(s, 'BOOK', 1);
  s.setNow('2026-03-03T08:00:00.000Z');
  s.svc.cancel(o.id);
  const r = salesReport(s.svc.all());
  assert.deepStrictEqual(r.totals, { orders: 1, grossCents: 2000, refundedCents: 2000, netCents: 0 });
  assert.deepStrictEqual(r.days.map((d) => [d.day, d.refundedCents]), [['2026-03-02', 0], ['2026-03-03', 2000]]);
});

test('4: a date range keeps only the refund day', () => {
  const s = shop();
  const o = paidOrder(s, 'BOOK', 1);
  s.setNow('2026-03-04T15:00:00.000Z');
  s.svc.refund(o.id, 500);
  const r = salesReport(s.svc.all(), { from: '2026-03-03', to: '2026-03-31' });
  assert.deepStrictEqual(r.days, [{ day: '2026-03-04', orders: 0, grossCents: 0, refundedCents: 500, netCents: -500 }]);
  assert.deepStrictEqual(r.totals, { orders: 0, grossCents: 0, refundedCents: 500, netCents: -500 });
});

test('regression: unpaid orders are not in the report', () => {
  const s = shop();
  const a = s.svc.create('a');
  s.svc.addLine(a.id, 'BOOK', 1);
  s.svc.place(a.id);
  s.svc.cancel(a.id);
  paidOrder(s, 'BOOK', 1);
  assert.deepStrictEqual(salesReport(s.svc.all()).totals, { orders: 1, grossCents: 2000, refundedCents: 0, netCents: 2000 });
});

// --- added paths: reorder, invoice, expiry job, customer summary ---
const { renderInvoice, expireStale, customerSummary } = require('../src');

test('1: a reorder is independent of the original and uses today\'s prices', () => {
  const s = shop();
  const o = paidOrder(s, 'MUG', 2);
  s.svc.ship(o.id);
  s.svc.deliver(o.id);
  s.catalog.setPrice('MUG', 1500);
  const n = s.svc.reorder(o.id);
  assert.notStrictEqual(n.id, o.id);
  assert.strictEqual(n.status, 'draft');
  assert.deepStrictEqual(n.lines, [{ sku: 'MUG', qty: 2, unitCents: 1500 }]);
  s.svc.updateQuantity(n.id, 'MUG', 5);
  s.svc.addLine(n.id, 'TEA', 1);
  assert.deepStrictEqual(o.lines, [{ sku: 'MUG', qty: 2, unitCents: 1200 }]);
  assert.strictEqual(o.totals.subtotalCents, 2400);
  assert.strictEqual(n.totals.subtotalCents, 7950);
});

test('1: a reorder keeps the coupon and prices it fresh', () => {
  const s = shop();
  const o = s.svc.create('a');
  s.svc.addLine(o.id, 'MUG', 1);
  s.svc.addLine(o.id, 'TEA', 2);
  s.svc.applyCoupon(o.id, 'SAVE10');
  s.svc.updateQuantity(o.id, 'TEA', 3);
  const n = s.svc.reorder(o.id);
  s.svc.updateQuantity(n.id, 'MUG', 2);
  assert.strictEqual(n.coupon.code, 'SAVE10');
  assert.deepStrictEqual(view(n), view(fresh([['MUG', 2], ['TEA', 3]], 'SAVE10')));
  assert.deepStrictEqual(view(o), view(fresh([['MUG', 1], ['TEA', 3]], 'SAVE10')));
});

test('2: the invoice shows the order\'s own line discounts', () => {
  const { svc, catalog } = shop();
  const o = svc.create('a');
  for (const sku of ['PEN', 'CLIP', 'PAD', 'MUG']) svc.addLine(o.id, sku, 1);
  svc.applyCoupon(o.id, 'SAVE10');
  const inv = renderInvoice(o, catalog);
  assert.deepStrictEqual(inv.lines.map((l) => [l.sku, l.discountCents, l.netCents]), [['PEN', 11, 91], ['CLIP', 10, 92], ['PAD', 10, 92], ['MUG', 120, 1080]]);
  assert.deepStrictEqual(inv.taxByRate, [{ rate: 2000, netCents: 1355, taxCents: 271 }]);
  assert.strictEqual(inv.totalCents, 1626);
});

test('2: the invoice tax per rate adds up to the order tax', () => {
  const { svc, catalog } = shop();
  const o = svc.create('a');
  for (const sku of ['PEN', 'TEA', 'CLIP', 'BOOK']) svc.addLine(o.id, sku, 1);
  const inv = renderInvoice(o, catalog);
  assert.deepStrictEqual(inv.taxByRate, [
    { rate: 2000, netCents: 204, taxCents: 41 },
    { rate: 500, netCents: 450, taxCents: 23 },
    { rate: 0, netCents: 2000, taxCents: 0 },
  ]);
  assert.strictEqual(inv.taxCents, 64);
});

test('regression: invoice lines for an order without a coupon', () => {
  const { svc, catalog } = shop();
  const o = svc.create('a');
  svc.addLine(o.id, 'MUG', 2);
  const inv = renderInvoice(o, catalog);
  assert.deepStrictEqual(inv.lines, [{ sku: 'MUG', name: 'MUG', qty: 2, unitCents: 1200, amountCents: 2400, discountCents: 0, netCents: 2400, taxRate: 2000 }]);
});

test('3: the expiry job releases the stock of the orders it cancels', () => {
  const s = shop('2026-03-02T09:00:00.000Z');
  const old = s.svc.create('a');
  s.svc.addLine(old.id, 'TEA', 4);
  s.svc.place(old.id);
  const paid = paidOrder(s, 'TEA', 1);
  s.setNow('2026-03-03T08:00:00.000Z');
  const recent = s.svc.create('b');
  s.svc.addLine(recent.id, 'TEA', 2);
  s.svc.place(recent.id);
  const ids = expireStale(s.svc, '2026-03-03T09:30:00.000Z', 24 * 60);
  assert.deepStrictEqual(ids, [old.id]);
  assert.strictEqual(old.status, 'cancelled');
  assert.strictEqual(old.history[old.history.length - 1].reason, 'expired');
  assert.deepStrictEqual([paid.status, recent.status], ['paid', 'placed']);
  assert.strictEqual(s.inventory.available('TEA'), 97);
});

test('4: the customer summary counts a partly refunded order once', () => {
  const s = shop();
  const a = paidOrder(s, 'BOOK', 1);
  s.svc.refund(a.id, 500);
  const b = s.svc.create('p');
  s.svc.addLine(b.id, 'BOOK', 1);
  const c = paidOrder(s, 'BOOK', 2);
  s.svc.cancel(c.id);
  const q = s.svc.create('q');
  s.svc.addLine(q.id, 'BOOK', 1);
  s.svc.place(q.id);
  assert.deepStrictEqual(customerSummary(s.svc.all()), { p: { orders: 2, spentCents: 1500 } });
});

// --- parts of the specification no report mentions ---

test('spec: placing reserves every line or nothing', () => {
  const s = shop();
  const o = s.svc.create('a');
  s.svc.addLine(o.id, 'MUG', 3);
  s.svc.addLine(o.id, 'BOOK', 500);
  assert.throws(() => s.svc.place(o.id), OutOfStockError);
  assert.strictEqual(o.status, 'draft');
  assert.strictEqual(s.inventory.available('MUG'), 100);
  s.svc.updateQuantity(o.id, 'BOOK', 1);
  s.svc.place(o.id);
  assert.strictEqual(s.inventory.available('MUG'), 97);
});

test('spec: a coupon minimum is inclusive', () => {
  const { svc, catalog, inventory } = shop();
  catalog.add({ sku: 'BOX', priceCents: 2500, taxClass: 'zero' });
  inventory.receive('BOX', 10);
  const o = svc.create('a');
  svc.addLine(o.id, 'BOX', 1);
  svc.applyCoupon(o.id, 'BIG20');
  assert.strictEqual(o.totals.discountCents, 0);
  svc.updateQuantity(o.id, 'BOX', 2);
  assert.deepStrictEqual([o.totals.subtotalCents, o.totals.discountCents, o.totals.totalCents], [5000, 1000, 4000]);
});

test('spec: a refund in the date range counts even when the sale is before it', () => {
  const s = shop();
  const o = paidOrder(s, 'BOOK', 1);
  s.setNow('2026-03-09T10:00:00.000Z');
  s.svc.refund(o.id, 700);
  const r = salesReport(s.svc.all(), { from: '2026-03-05', to: '2026-03-10' });
  assert.deepStrictEqual(r.totals, { orders: 0, grossCents: 0, refundedCents: 700, netCents: -700 });
});
