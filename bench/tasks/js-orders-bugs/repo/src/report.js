'use strict';

/** The UTC calendar day (YYYY-MM-DD) of an ISO-8601 timestamp. */
function dayOf(iso) {
  return new Date(iso).toISOString().slice(0, 10);
}

/**
 * Sales by day. A sale is counted on the day the order was paid; a refund on the day it was made.
 * Days are YYYY-MM-DD (UTC), sorted, and only days with a sale or a refund appear.
 * `from` and `to` (YYYY-MM-DD, both inclusive) limit the days reported.
 */
function salesReport(orders, { from, to } = {}) {
  const days = new Map();
  const bucket = (day) => {
    if (!days.has(day)) days.set(day, { day, orders: 0, grossCents: 0, refundedCents: 0, netCents: 0 });
    return days.get(day);
  };
  const inRange = (day) => (!from || day >= from) && (!to || day <= to);

  for (const o of orders) {
    if (!o.paidAt) continue;
    const saleDay = dayOf(o.paidAt);
    if (!inRange(saleDay)) continue;
    const sale = bucket(saleDay);
    sale.orders += 1;
    sale.grossCents += o.paidCents;
    for (const r of o.refunds) {
      const refundDay = dayOf(r.at);
      if (!inRange(refundDay)) continue;
      const d = bucket(refundDay);
      d.refundedCents += r.amountCents;
      // A partly refunded order is still a sale.
      if (r.amountCents < o.paidCents) {
        d.orders += 1;
        d.grossCents += o.paidCents;
      }
    }
  }

  const rows = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  for (const d of rows) d.netCents = d.grossCents - d.refundedCents;
  const totals = rows.reduce(
    (t, d) => ({
      orders: t.orders + d.orders,
      grossCents: t.grossCents + d.grossCents,
      refundedCents: t.refundedCents + d.refundedCents,
      netCents: t.netCents + d.netCents,
    }),
    { orders: 0, grossCents: 0, refundedCents: 0, netCents: 0 },
  );
  return { days: rows, totals };
}

/** Units sold per sku over orders that were paid (cancelled-before-payment orders sold nothing). */
function unitsBySku(orders) {
  const out = {};
  for (const o of orders) {
    if (!o.paidAt) continue;
    for (const l of o.lines) out[l.sku] = (out[l.sku] || 0) + l.qty;
  }
  return out;
}

/**
 * Per customer: how many orders they paid for and what they have spent (paid minus refunded).
 * Customers without a paid order are left out.
 */
function customerSummary(orders) {
  const out = {};
  for (const o of orders) {
    if (!o.paidAt) continue;
    const c = (out[o.customer] ||= { orders: 0, spentCents: 0 });
    const events = [
      { kind: 'sale', cents: o.paidCents },
      ...o.refunds.map((r) => ({ kind: r.amountCents < o.paidCents ? 'sale' : 'refund', cents: r.amountCents })),
    ];
    for (const e of events) {
      if (e.kind === 'sale') {
        c.orders += 1;
        c.spentCents += e.cents;
      } else c.spentCents -= e.cents;
    }
  }
  return out;
}

module.exports = { salesReport, unitsBySku, customerSummary, dayOf };
