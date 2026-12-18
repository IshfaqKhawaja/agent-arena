"""Split a restaurant bill: each item between the people who had it, plus tax and tip."""
from decimal import ROUND_HALF_EVEN, Decimal, InvalidOperation

from billsplit.allocate import allocate
from billsplit.currency import cash_increment, to_minor


def _rate(rate):
    if isinstance(rate, bool) or not isinstance(rate, (str, int, Decimal)):
        raise ValueError(f"rate must be a str, int or Decimal: {rate!r}")
    try:
        d = Decimal(rate)
    except InvalidOperation:
        raise ValueError(f"not a rate: {rate!r}") from None
    if not d.is_finite() or d < 0:
        raise ValueError(f"bad rate: {rate!r}")
    return d


def _round(value):
    return int(value.to_integral_value(rounding=ROUND_HALF_EVEN))


def _share(total, parts, net, what):
    """Share `total` by abs(parts) after checking every part has the sign of `net`."""
    for p in parts:
        if p and (net == 0 or (p > 0) != (net > 0)):
            raise ValueError(f"a {what} subtotal has a different sign from the {what} total")
    if net == 0:
        return [0] * len(parts)
    return allocate(total, [abs(p) for p in parts])


def split_bill(items, people, tax_rate, tip_rate, currency, cash=False):
    inc = cash_increment(currency)
    rates = {k: _rate(v) for k, v in tax_rate.items()} if isinstance(tax_rate, dict) else _rate(tax_rate)
    tip_rate = _rate(tip_rate)
    if not isinstance(people, list) or not people or len(set(people)) != len(people):
        raise ValueError("people must be a non-empty list of distinct names")
    index = {p: i for i, p in enumerate(people)}
    n = len(people)
    subtotal = [0] * n
    by_group = {}  # tax group -> per-person subtotals
    for item in items:
        if len(item) == 3:
            (_description, price, consumers), category = item, "standard"
        elif len(item) == 4:
            _description, price, consumers, category = item
        else:
            raise ValueError(f"bad item {item!r}")
        amount = to_minor(price, currency)
        if isinstance(consumers, dict):
            weights = dict(consumers)
        else:
            if len(set(consumers)) != len(consumers):
                raise ValueError("a name is listed twice in one item")
            weights = {p: 1 for p in consumers}
        if not weights:
            weights = {p: 1 for p in people}
        for p in weights:
            if p not in index:
                raise ValueError(f"unknown person {p!r}")
        who = sorted(weights, key=index.__getitem__)
        if isinstance(rates, dict):
            if category not in rates:
                raise ValueError(f"no tax rate for category {category!r}")
            group = category
        else:
            group = None
        parts = by_group.setdefault(group, [0] * n)
        for p, share in zip(who, allocate(amount, [weights[p] for p in who])):
            subtotal[index[p]] += share
            parts[index[p]] += share
    net = sum(subtotal)
    tips = _share(_round(net * tip_rate), subtotal, net, "bill")
    taxes = [0] * n
    for group, parts in by_group.items():
        group_net = sum(parts)
        rate = rates[group] if group is not None else rates
        for i, t in enumerate(_share(_round(group_net * rate), parts, group_net, "tax category")):
            taxes[i] += t
    totals = [subtotal[i] + taxes[i] + tips[i] for i in range(n)]
    if cash:
        grand = sum(totals)
        units = _round(Decimal(grand) / inc)
        dues = [inc * u for u in _share(units, totals, grand, "bill")]
    else:
        dues = totals
    return {
        p: {"subtotal": subtotal[i], "tax": taxes[i], "tip": tips[i], "total": totals[i], "due": dues[i]}
        for i, p in enumerate(people)
    }
