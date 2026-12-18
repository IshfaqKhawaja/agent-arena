"""Split an amount into parts in proportion to some ratios."""
from decimal import Decimal
from fractions import Fraction


def _ratio(r):
    if isinstance(r, bool) or not isinstance(r, (int, Decimal)):
        raise ValueError(f"ratio must be an int or Decimal: {r!r}")
    if isinstance(r, Decimal) and not r.is_finite():
        raise ValueError(f"ratio must be finite: {r!r}")
    if r < 0:
        raise ValueError(f"ratio must not be negative: {r!r}")
    return Fraction(r)


def allocate(amount, ratios):
    if isinstance(amount, bool) or not isinstance(amount, int):
        raise ValueError(f"amount must be an int: {amount!r}")
    if not isinstance(ratios, (list, tuple)) or not ratios:
        raise ValueError("ratios must be a non-empty list")
    rs = [_ratio(r) for r in ratios]
    total = sum(rs)
    if total == 0:
        raise ValueError("all ratios are zero")
    a = abs(amount)
    exact = [a * r / total for r in rs]
    shares = [int(x) for x in exact]  # floor: everything is non-negative
    left = a - sum(shares)
    order = sorted(range(len(rs)), key=lambda i: (-(exact[i] - shares[i]), -rs[i], i))
    for i in order[:left]:
        shares[i] += 1
    return [-s for s in shares] if amount < 0 else shares
