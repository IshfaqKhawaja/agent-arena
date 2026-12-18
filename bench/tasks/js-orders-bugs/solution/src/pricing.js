'use strict';
const { percentOf, applyRate, sum } = require('./money');

/**
 * Coupons: { code, type: 'percent' | 'fixed', value, minSubtotalCents? }
 *   percent: value is an integer percentage of the subtotal, rounded half up.
 *   fixed:   value is cents off, never more than the subtotal.
 * Below minSubtotalCents the coupon stays on the order but gives no discount.
 */
function discountFor(coupon, subtotalCents) {
  if (!coupon) return 0;
  if (coupon.minSubtotalCents && subtotalCents < coupon.minSubtotalCents) return 0;
  if (coupon.type === 'percent') return percentOf(subtotalCents, coupon.value);
  if (coupon.type === 'fixed') return Math.min(coupon.value, subtotalCents);
  throw new Error(`unknown coupon type ${coupon.type}`);
}

/**
 * Spread an order discount over its lines in proportion to their amounts: each line gets
 * floor(discount * amount / subtotal), and the cents left over go one each to the lines in order.
 */
function allocate(discountCents, amounts) {
  const subtotal = sum(amounts);
  if (!discountCents || !subtotal) return amounts.map(() => 0);
  const shares = amounts.map((a) => Math.floor((discountCents * a) / subtotal));
  let left = discountCents - sum(shares);
  for (let i = 0; left > 0; i = (i + 1) % shares.length) {
    if (amounts[i] - shares[i] > 0) {
      shares[i] += 1;
      left -= 1;
    }
  }
  return shares;
}

/** Tax per rate: the net amounts of all lines with one rate are added up and rounded once. */
function taxFor(lines) {
  const byRate = new Map();
  for (const l of lines) byRate.set(l.taxRate, (byRate.get(l.taxRate) || 0) + l.netCents);
  return sum([...byRate].map(([rate, net]) => applyRate(net, rate)));
}

/**
 * Price an order from its lines. Each line carries the unit price locked in when it was added
 * (unitCents), so later catalog price changes do not affect it. Tax is added on top of the
 * discounted (net) amounts.
 */
function priceOrder(order, catalog) {
  const lines = order.lines.map((l) => ({
    sku: l.sku,
    qty: l.qty,
    unitCents: l.unitCents,
    amountCents: l.unitCents * l.qty,
    taxRate: catalog.taxRate(l.sku),
  }));
  const subtotalCents = sum(lines.map((l) => l.amountCents));
  const discountCents = discountFor(order.coupon, subtotalCents);
  const shares = allocate(discountCents, lines.map((l) => l.amountCents));
  lines.forEach((l, i) => {
    l.discountCents = shares[i];
    l.netCents = l.amountCents - shares[i];
  });
  const taxCents = taxFor(lines);
  return { lines, subtotalCents, discountCents, taxCents, totalCents: subtotalCents - discountCents + taxCents };
}

module.exports = { discountFor, allocate, priceOrder, taxFor };
