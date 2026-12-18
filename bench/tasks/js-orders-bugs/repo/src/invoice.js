'use strict';
const { applyRate, format } = require('./money');

/**
 * The invoice for an order, built from the order's current lines and totals.
 *   lines: [{ sku, name, qty, unitCents, amountCents, discountCents, netCents, taxRate }]
 *   taxByRate: [{ rate, netCents, taxCents }], highest rate first
 */
function renderInvoice(order, catalog) {
  const t = order.totals;
  const lines = order.lines.map((l) => {
    const amountCents = l.unitCents * l.qty;
    const discountCents = t.subtotalCents ? Math.round((t.discountCents * amountCents) / t.subtotalCents) : 0;
    return {
      sku: l.sku,
      name: catalog.get(l.sku).name,
      qty: l.qty,
      unitCents: l.unitCents,
      amountCents,
      discountCents,
      netCents: amountCents - discountCents,
      taxRate: catalog.taxRate(l.sku),
    };
  });
  const byRate = new Map();
  for (const l of lines) {
    const r = byRate.get(l.taxRate) || { rate: l.taxRate, netCents: 0, taxCents: 0 };
    r.netCents += l.netCents;
    r.taxCents += applyRate(l.netCents, l.taxRate);
    byRate.set(l.taxRate, r);
  }
  return {
    orderId: order.id,
    customer: order.customer,
    lines,
    taxByRate: [...byRate.values()].sort((a, b) => b.rate - a.rate),
    subtotalCents: t.subtotalCents,
    discountCents: t.discountCents,
    taxCents: t.taxCents,
    totalCents: t.totalCents,
  };
}

function invoiceText(inv) {
  const out = [`Invoice for order ${inv.orderId} (${inv.customer})`];
  for (const l of inv.lines) out.push(`${l.qty} x ${l.name} @ ${format(l.unitCents)} = ${format(l.amountCents)}${l.discountCents ? ` (-${format(l.discountCents)})` : ''}`);
  out.push(`Subtotal ${format(inv.subtotalCents)}`);
  if (inv.discountCents) out.push(`Discount -${format(inv.discountCents)}`);
  for (const r of inv.taxByRate) out.push(`Tax ${r.rate / 100}% on ${format(r.netCents)}: ${format(r.taxCents)}`);
  out.push(`Total ${format(inv.totalCents)}`);
  return out.join('\n');
}

module.exports = { renderInvoice, invoiceText };
