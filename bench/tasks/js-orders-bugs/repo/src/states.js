'use strict';
const { InvalidTransitionError } = require('./errors');

// draft -> placed -> paid -> shipped -> delivered, with cancelled and refunded as end states.
const TRANSITIONS = Object.freeze({
  draft: ['placed', 'cancelled'],
  placed: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled', 'refunded'],
  shipped: ['delivered', 'refunded'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
});

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function assertTransition(from, to) {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

/** Lines and coupons may be changed only before payment. */
function isEditable(status) {
  return status === 'draft' || status === 'placed';
}

/** States in which the order holds a stock reservation. */
function holdsStock(status) {
  return status === 'placed' || status === 'paid';
}

module.exports = { TRANSITIONS, canTransition, assertTransition, isEditable, holdsStock };
