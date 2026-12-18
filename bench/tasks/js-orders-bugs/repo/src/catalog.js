'use strict';
const { assertCents } = require('./money');
const { OrderError } = require('./errors');

/** Tax rates by tax class, in basis points (2000 = 20 %). Prices in the catalog are before tax. */
const TAX_RATES = Object.freeze({ standard: 2000, reduced: 500, zero: 0 });

class Catalog {
  constructor(products = []) {
    this.products = new Map();
    for (const p of products) this.add(p);
  }

  add({ sku, name, priceCents, taxClass = 'standard' }) {
    if (!sku) throw new OrderError('a product needs a sku');
    assertCents(priceCents, 'priceCents');
    if (!(taxClass in TAX_RATES)) throw new OrderError(`unknown tax class ${taxClass}`);
    this.products.set(sku, { sku, name: name ?? sku, priceCents, taxClass });
  }

  get(sku) {
    const p = this.products.get(sku);
    if (!p) throw new OrderError(`unknown product ${sku}`);
    return p;
  }

  setPrice(sku, priceCents) {
    assertCents(priceCents, 'priceCents');
    this.get(sku).priceCents = priceCents;
  }

  taxRate(sku) {
    return TAX_RATES[this.get(sku).taxClass];
  }
}

module.exports = { Catalog, TAX_RATES };
