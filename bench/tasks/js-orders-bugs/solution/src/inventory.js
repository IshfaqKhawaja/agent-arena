'use strict';
const { OutOfStockError, OrderError } = require('./errors');

function assertQty(qty) {
  if (!Number.isInteger(qty) || qty <= 0) throw new OrderError(`quantity must be a positive integer, got ${qty}`);
}

/**
 * Stock on hand per sku, and reservations held by orders. available = onHand - reserved.
 * A reservation is held from the moment an order is placed until it ships (commit) or ends
 * without shipping (release).
 */
class Inventory {
  constructor() {
    this.onHand = new Map();
    this.reservations = new Map(); // orderId -> Map(sku -> qty)
  }

  receive(sku, qty) {
    assertQty(qty);
    this.onHand.set(sku, (this.onHand.get(sku) || 0) + qty);
  }

  onHandOf(sku) {
    return this.onHand.get(sku) || 0;
  }

  reservedOf(sku) {
    let n = 0;
    for (const r of this.reservations.values()) n += r.get(sku) || 0;
    return n;
  }

  available(sku) {
    return this.onHandOf(sku) - this.reservedOf(sku);
  }

  reservedFor(orderId, sku) {
    const r = this.reservations.get(orderId);
    return (r && r.get(sku)) || 0;
  }

  /** Reserve `qty` more units of `sku` for an order. */
  reserve(orderId, sku, qty) {
    assertQty(qty);
    const available = this.available(sku);
    if (qty > available) throw new OutOfStockError(sku, qty, available);
    if (!this.reservations.has(orderId)) this.reservations.set(orderId, new Map());
    const r = this.reservations.get(orderId);
    r.set(sku, (r.get(sku) || 0) + qty);
  }

  /** Give back `qty` units of an order's reservation of `sku`. */
  unreserve(orderId, sku, qty) {
    assertQty(qty);
    const r = this.reservations.get(orderId);
    const held = (r && r.get(sku)) || 0;
    if (qty > held) throw new OrderError(`order ${orderId} holds only ${held} of ${sku}`);
    if (held === qty) r.delete(sku);
    else r.set(sku, held - qty);
    if (r.size === 0) this.reservations.delete(orderId);
  }

  /** Drop every reservation an order holds. */
  release(orderId) {
    this.reservations.delete(orderId);
  }

  /** The order shipped: its reserved units leave the warehouse. */
  commit(orderId) {
    const r = this.reservations.get(orderId);
    if (!r) return;
    for (const [sku, qty] of r) this.onHand.set(sku, this.onHandOf(sku) - qty);
    this.reservations.delete(orderId);
  }
}

module.exports = { Inventory, assertQty };
