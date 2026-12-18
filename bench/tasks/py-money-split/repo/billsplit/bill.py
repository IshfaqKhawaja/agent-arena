"""Split a restaurant bill: each item between the people who had it, plus tax and tip."""
from billsplit.currency import exponent


def split_bill(items, people, tax_rate, tip_rate, currency):
    scale = 10 ** exponent(currency)
    subtotal = {p: 0.0 for p in people}
    for _description, price, consumers in items:
        who = consumers or people
        for p in who:
            subtotal[p] += float(price) / len(who)
    net = sum(subtotal.values())
    result = {}
    for p in people:
        share = subtotal[p] / net if net else 0.0
        tax = net * float(tax_rate) * share
        tip = net * float(tip_rate) * share
        result[p] = {
            "subtotal": round(subtotal[p] * scale),
            "tax": round(tax * scale),
            "tip": round(tip * scale),
            "total": round((subtotal[p] + tax + tip) * scale),
        }
    return result
