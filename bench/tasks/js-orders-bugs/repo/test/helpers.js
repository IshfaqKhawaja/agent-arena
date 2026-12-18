'use strict';
const { Catalog, Inventory, OrderService } = require('../src');

/** A shop with a small catalog, 100 units of every product, and a clock the test can move. */
function shop({ start = '2026-03-02T09:00:00.000Z' } = {}) {
  const catalog = new Catalog([
    { sku: 'MUG', name: 'Mug', priceCents: 1200, taxClass: 'standard' },
    { sku: 'TEA', name: 'Tea', priceCents: 450, taxClass: 'reduced' },
    { sku: 'BOOK', name: 'Book', priceCents: 2000, taxClass: 'zero' },
    { sku: 'PEN', name: 'Pen', priceCents: 102, taxClass: 'standard' },
    { sku: 'CLIP', name: 'Clip', priceCents: 102, taxClass: 'standard' },
    { sku: 'PAD', name: 'Pad', priceCents: 102, taxClass: 'standard' },
  ]);
  const inventory = new Inventory();
  for (const sku of catalog.products.keys()) inventory.receive(sku, 100);
  let now = start;
  const clock = () => now;
  const coupons = {
    SAVE10: { type: 'percent', value: 10 },
    FIVER: { type: 'fixed', value: 500 },
    BIG20: { type: 'percent', value: 20, minSubtotalCents: 5000 },
  };
  const svc = new OrderService({ catalog, inventory, coupons, clock });
  return { catalog, inventory, svc, setNow: (iso) => (now = iso) };
}

module.exports = { shop };
