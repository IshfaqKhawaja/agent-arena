'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { shop } = require('./helpers');
const { salesReport } = require('../src');

test('an order goes from draft to delivered', () => {
  const { svc, inventory } = shop();
  const o = svc.create('ana');
  svc.addLine(o.id, 'MUG', 2);
  svc.place(o.id);
  assert.strictEqual(inventory.available('MUG'), 98);
  svc.pay(o.id, o.totals.totalCents);
  svc.ship(o.id);
  svc.deliver(o.id);
  assert.strictEqual(o.status, 'delivered');
  assert.strictEqual(inventory.onHandOf('MUG'), 98);
  assert.strictEqual(inventory.available('MUG'), 98);
});

test('a percent coupon and tax', () => {
  const { svc } = shop();
  const o = svc.create('ben');
  svc.addLine(o.id, 'MUG', 1);
  svc.addLine(o.id, 'TEA', 2);
  svc.applyCoupon(o.id, 'SAVE10');
  // subtotal 2100, discount 210 (MUG 120, TEA 90), tax 20% of 1080 + 5% of 810
  assert.deepStrictEqual(
    { s: o.totals.subtotalCents, d: o.totals.discountCents, t: o.totals.taxCents, total: o.totals.totalCents },
    { s: 2100, d: 210, t: 257, total: 2147 },
  );
});

test('cancelling a placed order gives its stock back', () => {
  const { svc, inventory } = shop();
  const o = svc.create('cy');
  svc.addLine(o.id, 'TEA', 5);
  svc.place(o.id);
  svc.cancel(o.id);
  assert.strictEqual(inventory.available('TEA'), 100);
});

test('the sales report', () => {
  const { svc, setNow } = shop();
  const a = svc.create('a');
  svc.addLine(a.id, 'BOOK', 1);
  svc.place(a.id);
  svc.pay(a.id, a.totals.totalCents);
  setNow('2026-03-03T10:00:00.000Z');
  const b = svc.create('b');
  svc.addLine(b.id, 'BOOK', 2);
  svc.place(b.id);
  svc.pay(b.id, b.totals.totalCents);
  const r = salesReport(svc.all());
  assert.deepStrictEqual(r.totals, { orders: 2, grossCents: 6000, refundedCents: 0, netCents: 6000 });
  assert.deepStrictEqual(r.days.map((d) => d.day), ['2026-03-02', '2026-03-03']);
});
