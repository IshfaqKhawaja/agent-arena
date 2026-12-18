"""Currencies and conversion between decimal text and minor units (cents, fils, yen)."""
import re

# ISO 4217 code -> number of digits after the decimal point.
CURRENCIES = {"JPY": 0, "USD": 2, "EUR": 2, "GBP": 2, "CHF": 2, "SEK": 2, "KWD": 3, "BHD": 3}
# Smallest cash amount, in minor units, for currencies whose coins do not go down to one minor unit.
CASH_INCREMENT = {"CHF": 5, "SEK": 100}

_AMOUNT = re.compile(r"-?[0-9]+(\.[0-9]+)?")


def exponent(currency):
    if not isinstance(currency, str) or currency not in CURRENCIES:
        raise ValueError(f"unknown currency {currency!r}")
    return CURRENCIES[currency]


def cash_increment(currency):
    exponent(currency)
    return CASH_INCREMENT.get(currency, 1)


def to_minor(text, currency):
    """'12.50' USD -> 1250."""
    exp = exponent(currency)
    if not isinstance(text, str) or not _AMOUNT.fullmatch(text):
        raise ValueError(f"not an amount: {text!r}")
    negative = text.startswith("-")
    whole, _, frac = text.lstrip("-").partition(".")
    extra = frac[exp:]
    if extra.strip("0"):
        raise ValueError(f"{text!r} has more than {exp} decimal places for {currency}")
    frac = frac[:exp].ljust(exp, "0")
    value = int(whole + frac)
    return -value if negative else value


def format_minor(amount, currency):
    """1250 USD -> '12.50'."""
    exp = exponent(currency)
    if not isinstance(amount, int) or isinstance(amount, bool):
        raise ValueError(f"not an integer amount: {amount!r}")
    sign = "-" if amount < 0 else ""
    digits = str(abs(amount))
    if exp == 0:
        return sign + digits
    digits = digits.rjust(exp + 1, "0")
    return f"{sign}{digits[:-exp]}.{digits[-exp:]}"
