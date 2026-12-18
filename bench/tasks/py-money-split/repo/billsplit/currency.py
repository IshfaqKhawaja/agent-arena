"""Currencies and conversion between decimal text and minor units (cents, fils, yen)."""

# ISO 4217 code -> number of digits after the decimal point.
CURRENCIES = {"JPY": 0, "USD": 2, "EUR": 2, "GBP": 2, "CHF": 2, "SEK": 2, "KWD": 3, "BHD": 3}
# Smallest cash amount, in minor units, for currencies whose coins do not go down to one minor unit.
CASH_INCREMENT = {"CHF": 5, "SEK": 100}


def exponent(currency):
    return CURRENCIES[currency]


def to_minor(text, currency):
    """'12.50' USD -> 1250."""
    return int(float(text) * 10 ** exponent(currency))


def format_minor(amount, currency):
    """1250 USD -> '12.50'."""
    exp = exponent(currency)
    return f"{amount / 10 ** exp:.{exp}f}"
