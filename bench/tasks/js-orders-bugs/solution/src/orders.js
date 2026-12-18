'use strict';
const { assertCents, sum } = require('./money');
const { OrderError } = require('./errors');
const { assertTransition, isEditable } = require('./states');
const { assertQty } = require('./inventory');
const { priceOrder } = require('./pricing');

function refundedCents(order) {
  return sum(order.refunds.map((r) => r.amountCents));
}

class OrderService {
  /**
   * @param {object} deps
   * @param {import('./catalog').Catalog} deps.catalog
   * @param {import('./inventory').Inventory} deps.inventory
   * @param {Record<string, object>} [deps.coupons] coupon definitions by code
   * @param {() => string} [deps.clock] returns the current time as an ISO-8601 string
   */
  constructor({ catalog, inventory, coupons = {}, clock = () => new Date().toISOString() }) {
    this.catalog = catalog;
    this.inventory = inventory;
    this.coupons = coupons;
    this.clock = clock;
    this.orders = new Map();
    this.nextId = 1;
  }

  create(customer) {
    const id = `o${this.nextId++}`;
    const order = {
      id,
      customer,
      status: 'draft',
      lines: [],
      coupon: null,
      totals: null,
      paidCents: 0,
      paidAt: null,
      refunds: [],
      history: [],
    };
    this.orders.set(id, order);
    this._setStatus(order, 'draft');
    this._reprice(order);
    return order;
  }

  get(id) {
    const o = this.orders.get(id);
    if (!o) throw new OrderError(`no order ${id}`);
    return o;
  }

  all() {
    return [...this.orders.values()];
  }

  // --- editing (draft and placed only) ---

  addLine(id, sku, qty) {
    const o = this._editable(id);
    assertQty(qty);
    const product = this.catalog.get(sku);
    const line = o.lines.find((l) => l.sku === sku);
    if (o.status === 'placed') this.inventory.reserve(o.id, sku, qty);
    if (line) line.qty += qty;
    else o.lines.push({ sku, qty, unitCents: product.priceCents });
    this._reprice(o);
    return o;
  }

  /** Set a line's quantity; 0 removes the line. */
  updateQuantity(id, sku, qty) {
    const o = this._editable(id);
    if (qty === 0) return this.removeLine(id, sku);
    assertQty(qty);
    const line = o.lines.find((l) => l.sku === sku);
    if (!line) throw new OrderError(`order ${id} has no line ${sku}`);
    const delta = qty - line.qty;
    if (o.status === 'placed') {
      if (delta > 0) this.inventory.reserve(o.id, sku, delta);
      if (delta < 0) this.inventory.unreserve(o.id, sku, -delta);
    }
    line.qty = qty;
    this._reprice(o);
    return o;
  }

  removeLine(id, sku) {
    const o = this._editable(id);
    const line = o.lines.find((l) => l.sku === sku);
    if (!line) throw new OrderError(`order ${id} has no line ${sku}`);
    if (o.status === 'placed') this.inventory.unreserve(o.id, sku, line.qty);
    o.lines = o.lines.filter((l) => l !== line);
    this._reprice(o);
    return o;
  }

  applyCoupon(id, code) {
    const o = this._editable(id);
    const coupon = this.coupons[code];
    if (!coupon) throw new OrderError(`unknown coupon ${code}`);
    o.coupon = { code, ...coupon };
    this._reprice(o);
    return o;
  }

  removeCoupon(id) {
    const o = this._editable(id);
    o.coupon = null;
    this._reprice(o);
    return o;
  }

  /** A new draft for the same customer with the same items and coupon, at today's prices. */
  reorder(id) {
    const src = this.get(id);
    const o = this.create(src.customer);
    for (const l of src.lines) o.lines.push({ sku: l.sku, qty: l.qty, unitCents: this.catalog.get(l.sku).priceCents });
    if (src.coupon && this.coupons[src.coupon.code]) o.coupon = { code: src.coupon.code, ...this.coupons[src.coupon.code] };
    this._reprice(o);
    return o;
  }

  // --- lifecycle ---

  place(id) {
    const o = this.get(id);
    assertTransition(o.status, 'placed');
    if (!o.lines.length) throw new OrderError('cannot place an empty order');
    try {
      for (const l of o.lines) this.inventory.reserve(o.id, l.sku, l.qty);
    } catch (e) {
      this.inventory.release(o.id);
      throw e;
    }
    this._setStatus(o, 'placed');
    return o;
  }

  pay(id, amountCents) {
    const o = this.get(id);
    assertCents(amountCents);
    assertTransition(o.status, 'paid');
    if (amountCents !== o.totals.totalCents) throw new OrderError(`payment must be exactly ${o.totals.totalCents}, got ${amountCents}`);
    o.paidCents = amountCents;
    o.paidAt = this.clock();
    this._setStatus(o, 'paid');
    return o;
  }

  ship(id) {
    const o = this.get(id);
    assertTransition(o.status, 'shipped');
    this.inventory.commit(o.id);
    this._setStatus(o, 'shipped');
    return o;
  }

  deliver(id) {
    const o = this.get(id);
    assertTransition(o.status, 'delivered');
    this._setStatus(o, 'delivered');
    return o;
  }

  /** Give money back. When everything paid has been refunded the order becomes refunded. */
  refund(id, amountCents, reason = '') {
    const o = this.get(id);
    assertCents(amountCents);
    if (!['paid', 'shipped', 'delivered'].includes(o.status)) throw new OrderError(`cannot refund a ${o.status} order`);
    if (amountCents <= 0) throw new OrderError('a refund must be positive');
    const left = o.paidCents - refundedCents(o);
    if (amountCents > left) throw new OrderError(`only ${left} left to refund`);
    o.refunds.push({ amountCents, reason, at: this.clock() });
    if (refundedCents(o) === o.paidCents) {
      if (o.status === 'paid') this.inventory.release(o.id);
      this._setStatus(o, 'refunded');
    }
    return o;
  }

  cancel(id) {
    const o = this.get(id);
    assertTransition(o.status, 'cancelled');
    if (o.status === 'placed' || o.status === 'paid') this.inventory.release(o.id);
    if (o.status === 'paid') {
      const left = o.paidCents - refundedCents(o);
      if (left > 0) o.refunds.push({ amountCents: left, reason: 'cancelled', at: this.clock() });
    }
    this._setStatus(o, 'cancelled');
    return o;
  }

  // --- internals ---

  _editable(id) {
    const o = this.get(id);
    if (!isEditable(o.status)) throw new OrderError(`a ${o.status} order cannot be changed`);
    return o;
  }

  _setStatus(order, status) {
    if (order.history.length) assertTransition(order.status, status);
    order.status = status;
    order.history.push({ status, at: this.clock() });
  }

  _reprice(order) {
    order.totals = priceOrder(order, this.catalog);
  }
}

module.exports = { OrderService, refundedCents };
