'use strict';

/** A filter expression that cannot be read. `position` is the 0-based index in the expression. */
class FilterSyntaxError extends Error {
  constructor(message, position) {
    super(`${message} at position ${position}`);
    this.name = 'FilterSyntaxError';
    this.position = position;
  }
}

module.exports = { FilterSyntaxError };
