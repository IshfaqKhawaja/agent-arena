'use strict';

/** When the order last entered `status`, from its history. */
function enteredAt(order, status) {
  for (let i = order.history.length - 1; i >= 0; i--) if (order.history[i].status === status) return order.history[i].at;
  return null;
}

/**
 * Nightly job: placed orders that have waited for payment longer than `maxAgeMinutes` are
 * cancelled. Returns the ids of the orders it cancelled.
 */
function expireStale(svc, nowIso, maxAgeMinutes = 24 * 60) {
  const cutoff = Date.parse(nowIso) - maxAgeMinutes * 60 * 1000;
  const expired = [];
  for (const o of svc.all()) {
    if (o.status !== 'placed') continue;
    if (Date.parse(enteredAt(o, 'placed')) > cutoff) continue;
    o.status = 'cancelled';
    o.history.push({ status: 'cancelled', at: nowIso, reason: 'expired' });
    expired.push(o.id);
  }
  return expired;
}

module.exports = { expireStale, enteredAt };
