"""Exchange rates by day."""

import bisect
from datetime import date
from decimal import Decimal

from .errors import LedgerError
from .money import decimals


class RateTable:
    """Rates quoted as: 1 unit of `src` = `rate` units of `dst`, valid from `day` until the next
    quote for the same pair."""

    def __init__(self):
        self._quotes = {}  # (src, dst) -> sorted list of (day, rate)

    def add(self, day, src, dst, rate):
        if not isinstance(day, date):
            raise LedgerError("a rate needs a date")
        decimals(src), decimals(dst)
        rate = Decimal(str(rate)) if not isinstance(rate, Decimal) else rate
        if rate <= 0:
            raise LedgerError("a rate must be positive")
        quotes = self._quotes.setdefault((src, dst), [])
        days = [d for d, _ in quotes]
        i = bisect.bisect_left(days, day)
        if i < len(quotes) and quotes[i][0] == day:
            quotes[i] = (day, rate)
        else:
            quotes.insert(i, (day, rate))

    def _latest(self, src, dst, day):
        quotes = self._quotes.get((src, dst))
        if not quotes:
            return None
        i = bisect.bisect_left([d for d, _ in quotes], day)
        return quotes[i - 1] if i else None

    def convert(self, amount, day, src, dst):
        """`amount` of `src` in `dst` on `day`, unrounded. Uses the latest direct quote on or before
        the day; when there is none, divides by the latest reverse quote on or before the day."""
        if src == dst:
            return Decimal(amount)
        direct = self._latest(src, dst, day)
        reverse = self._latest(dst, src, day)
        # use the freshest quote we have, whichever way round it is
        if direct is not None and (reverse is None or direct[0] >= reverse[0]):
            return Decimal(amount) * direct[1]
        if reverse is not None:
            return Decimal(amount) / reverse[1]
        raise LedgerError(f"no {src}/{dst} rate on or before {day}")
