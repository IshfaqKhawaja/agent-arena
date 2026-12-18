"""Split an amount into parts in proportion to some ratios."""


def allocate(amount, ratios):
    total = sum(ratios)
    shares = [round(amount * r / total) for r in ratios]
    # Whatever rounding lost or gained goes to the last person.
    shares[-1] += amount - sum(shares)
    return shares
