'use strict';

class FilterSyntaxError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FilterSyntaxError';
  }
}

module.exports = { FilterSyntaxError };
