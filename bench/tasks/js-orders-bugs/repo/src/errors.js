'use strict';

class OrderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OrderError';
  }
}

class OutOfStockError extends OrderError {
  constructor(sku, wanted, available) {
    super(`out of stock: ${sku} (wanted ${wanted}, available ${available})`);
    this.name = 'OutOfStockError';
    this.sku = sku;
  }
}

class InvalidTransitionError extends OrderError {
  constructor(from, to) {
    super(`cannot go from ${from} to ${to}`);
    this.name = 'InvalidTransitionError';
    this.from = from;
    this.to = to;
  }
}

module.exports = { OrderError, OutOfStockError, InvalidTransitionError };
