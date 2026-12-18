"""Random sequences of postings, reversals and closings, checked against the specification's rules
(seeded, so every run checks the same sequences)."""

import random
import unittest
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal as D

from ledger import Ledger, LedgerError, trial_balance

ZONES = [timezone.utc, timezone(timedelta(hours=10)), timezone(timedelta(hours=-5)), timezone(timedelta(hours=5, minutes=30))]
DEC = {"USD": 2, "EUR": 2, "GBP": 2, "JPY": 0}
ACCOUNTS = [("1000", "asset"), ("1100", "asset"), ("1200", "asset"), ("2000", "liability"), ("4000", "income"), ("5000", "expense")]


def q(x, cur="USD"):
    return D(x).quantize(D(1).scaleb(-DEC[cur]), rounding=ROUND_HALF_UP)


class Model:
    """What the specification says, computed independently."""

    def __init__(self, r, tz):
        self.tz = tz
        self.quotes = defaultdict(dict)  # (src, dst) -> {day: rate}
        for k in range(12):
            day = date(2026, 3, 1) + timedelta(days=r.randint(-5, 20))
            pair = r.choice([("EUR", "USD"), ("USD", "EUR"), ("GBP", "USD"), ("USD", "GBP"), ("USD", "JPY")])
            rate = {"EUR": ["1.0857", "1.1", "1.2", "0.93"], "GBP": ["1.2713", "1.25", "0.79"], "JPY": ["150", "149.5", "151.25"]}
            cur = pair[0] if pair[0] != "USD" else pair[1]
            self.quotes[pair][day] = D(r.choice(rate[cur]))
        for pair, day, rate in [(("EUR", "USD"), date(2026, 2, 1), D("1.1")), (("GBP", "USD"), date(2026, 2, 1), D("1.27")), (("USD", "JPY"), date(2026, 2, 1), D("150"))]:
            self.quotes[pair].setdefault(day, rate)

    def convert(self, amount, day, src):
        if src == "USD":
            return amount
        direct = [d for d in self.quotes[(src, "USD")] if d <= day]
        if direct:
            return amount * self.quotes[(src, "USD")][max(direct)]
        rev = [d for d in self.quotes[("USD", src)] if d <= day]
        return amount / self.quotes[("USD", src)][max(rev)]

    def base_amounts(self, lines, day):
        out = [q(self.convert(D(a), day, c)) for _, a, c in lines]
        for cur in {c for _, _, c in lines}:
            idx = [i for i, (_, _, c) in enumerate(lines) if c == cur]
            diff = -sum(out[i] for i in idx)
            if diff:
                big = max(idx, key=lambda i: (abs(D(lines[i][1])), -i))
                out[big] += diff
        return out


def random_lines(r, accounts):
    lines = []
    for cur in r.sample(["USD", "EUR", "GBP", "JPY"], r.choice([1, 1, 2])):
        n = r.randint(2, 4)
        step = D(1).scaleb(-DEC[cur])
        amounts = [D(r.randint(1, 20000)) * step * r.choice([1, -1]) for _ in range(n - 1)]
        last = -sum(amounts)
        if last == 0:
            last = step
            amounts[0] -= step
            if amounts[0] == 0:
                continue
        amounts.append(last)
        for a in amounts:
            lines.append((r.choice(accounts), str(a), cur))
    return lines


def run(seed):
    r = random.Random(seed)
    tz = r.choice(ZONES)
    model = Model(r, tz)
    led = Ledger("USD", tz)
    for (src, dst), days in model.quotes.items():
        for day, rate in days.items():
            led.rates.add(day, src, dst, rate)
    for code, kind in ACCOUNTS:
        led.open_account(code, code, kind)
    closed = set()
    entries = []  # (timestamp, [(account, amount, cur, base)])
    open_codes = lambda: [c for c, _ in ACCOUNTS if c not in closed]  # noqa: E731
    for step in range(40):
        ts = datetime(2026, 3, 1, tzinfo=timezone.utc) + timedelta(days=r.randint(0, 20), hours=r.randint(0, 23), minutes=r.choice([0, 30]))
        ts = ts.astimezone(r.choice(ZONES))
        k = r.random()
        if k < 0.65:
            use_closed = closed and r.random() < 0.1
            accounts = list(closed) if use_closed else open_codes()
            if len(accounts) < 1:
                continue
            lines = random_lines(r, accounts)
            if not lines or len(lines) < 2:
                continue
            if use_closed:
                with_closed = any(a in closed for a, _, _ in lines)
                try:
                    led.post(ts, "x", lines)
                    yield ("posted to a closed account", with_closed, False)
                except LedgerError:
                    yield ("posting to a closed account refused", with_closed, True)
                continue
            t = led.post(ts, "x", lines)
            want = model.base_amounts(lines, ts.astimezone(tz).date())
            yield ("base amounts", [p.base_amount for p in t.postings], want)
            entries.append((t, ts, [(a, D(x), c, b) for (a, x, c), b in zip(lines, want)]))
        elif k < 0.8 and entries:
            t, _, posts = r.choice(entries)
            if t.reversed_by is not None or any(a in closed for a, *_ in posts):
                continue
            rev = led.reverse(t.id, ts)
            yield ("reversal", [(p.account, p.amount, p.currency, p.base_amount) for p in rev.postings], [(a, -x, c, -b) for a, x, c, b in posts])
            entries.append((rev, ts, [(a, -x, c, -b) for a, x, c, b in posts]))
        else:
            code = r.choice(open_codes() or ["1000"])
            if code in closed:
                continue
            per_cur = defaultdict(D)
            for _, _, posts in entries:
                for a, x, c, _ in posts:
                    if a == code:
                        per_cur[c] += x
            empty = all(v == 0 for v in per_cur.values())
            try:
                led.close_account(code, ts)
                ok = True
                closed.add(code)
            except LedgerError:
                ok = False
            yield (f"closing {code}", ok, empty)
        # balances and the trial balance as of a random day
        as_of = date(2026, 3, 1) + timedelta(days=r.randint(-1, 22))
        tally, base = defaultdict(lambda: defaultdict(D)), defaultdict(D)
        for _, when, posts in entries:
            if when.astimezone(tz).date() <= as_of:
                for a, x, c, b in posts:
                    tally[a][c] += x
                    base[a] += b
        code = r.choice(ACCOUNTS)[0]
        yield ("balance", led.balance(code, as_of), {c: v for c, v in sorted(tally[code].items()) if v != 0})
        tb = trial_balance(led, as_of)
        rows = [(c, base[c] if base[c] > 0 else D("0.00"), -base[c] if base[c] < 0 else D("0.00")) for c, _ in ACCOUNTS if base[c] != 0]
        yield ("trial balance rows", [(x.code, x.debit, x.credit) for x in tb.rows], rows)
        yield ("trial balance balances", tb.total_debit == tb.total_credit, True)


class RandomLedgers(unittest.TestCase):
    def check(self, seeds):
        for seed in seeds:
            for i, (what, got, want) in enumerate(run(seed)):
                self.assertEqual(got, want, f"seed {seed}, check {i}: {what}")

    def test_random_1(self):
        self.check(range(0, 15))

    def test_random_2(self):
        self.check(range(15, 30))

    def test_random_3(self):
        self.check(range(30, 45))


if __name__ == "__main__":
    unittest.main()
