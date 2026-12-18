"""Amounts are Decimals with a fixed number of decimal places per currency."""

from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from .errors import LedgerError

# Decimal places of each currency's minor unit.
DECIMALS = {"USD": 2, "EUR": 2, "GBP": 2, "CHF": 2, "JPY": 0}


def decimals(currency):
    try:
        return DECIMALS[currency]
    except KeyError:
        raise LedgerError(f"unknown currency {currency}") from None


def quantum(currency):
    return Decimal(1).scaleb(-decimals(currency))


def round_half_up(value, currency):
    """Round a Decimal to the currency's minor unit, halves away from zero."""
    return Decimal(value).quantize(quantum(currency), rounding=ROUND_HALF_UP)


def money(value, currency):
    """An exact amount in a currency. Strings, ints and Decimals are accepted; floats are not.
    An amount with more decimal places than the currency has is an error."""
    if isinstance(value, float):
        raise LedgerError("use a string or Decimal for amounts, not a float")
    try:
        d = Decimal(value)
    except (InvalidOperation, TypeError):
        raise LedgerError(f"not an amount: {value!r}") from None
    if d != d.quantize(quantum(currency)):
        raise LedgerError(f"{value} has too many decimal places for {currency}")
    return d.quantize(quantum(currency))
