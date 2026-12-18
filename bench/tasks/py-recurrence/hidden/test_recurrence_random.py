"""Random rules, exclusions, extra dates, moved occurrences and windows, compared with a reference
implementation of the rules (seeded, so every run checks the same cases)."""

import random
import unittest
from datetime import date, datetime, timedelta

from events import Event, occurrences
from bench_hidden.refevents import RefEvent, ref_occurrences

DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


def random_rule(r):
    freq = r.choice(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"])
    parts = [f"FREQ={freq}"]
    if r.random() < 0.4:
        parts.append(f"INTERVAL={r.randint(1, 3)}")
    bymonth = r.random() < 0.35
    if bymonth:
        parts.append("BYMONTH=" + ",".join(str(m) for m in r.sample(range(1, 13), r.randint(1, 3))))
    if freq in ("MONTHLY", "YEARLY"):
        k = r.random()
        top = 53 if freq == "YEARLY" and not bymonth else 5
        if k < 0.35:
            parts.append("BYDAY=" + ",".join(r.choice(["", "1", "2", "-1", "-2", str(top), "-" + str(top), "+3"]) + r.choice(DAYS) for _ in range(r.randint(1, 3))))
        elif k < 0.6:
            parts.append("BYDAY=" + ",".join(r.sample(DAYS, r.randint(1, 3))))
        if r.random() < 0.35:
            parts.append("BYMONTHDAY=" + ",".join(str(r.choice([1, 13, 15, 28, 29, 30, 31, -1, -2, -31])) for _ in range(r.randint(1, 3))))
    elif r.random() < 0.6:
        parts.append("BYDAY=" + ",".join(r.sample(DAYS, r.randint(1, 4))))
    if freq != "DAILY" and any(p.startswith("BY") for p in parts) and r.random() < 0.4:
        parts.append("BYSETPOS=" + ",".join(str(r.choice([1, 2, -1, -2, 3, 10, -10])) for _ in range(r.randint(1, 2))))
    if freq == "WEEKLY" and r.random() < 0.5:
        parts.append("WKST=" + r.choice(DAYS))
    if r.random() < 0.5:
        parts.append(f"COUNT={r.randint(1, 12)}")
    elif r.random() < 0.5:
        parts.append("UNTIL=20%02d%02d%02d" % (r.randint(26, 30), r.randint(1, 12), r.randint(1, 28)) + r.choice(["", "T120000", "T000000"]))
    r.shuffle(parts)
    text = ";".join(parts)
    return text.lower() if r.random() < 0.1 else text


def case(r):
    start = datetime(r.choice([2024, 2026, 2027]), r.randint(1, 12), r.randint(1, 28), r.choice([0, 9, 23]), r.choice([0, 30]))
    if r.random() < 0.15:
        try:
            start = start.replace(day=r.choice([29, 30, 31]))
        except ValueError:
            pass
    rule = random_rule(r) if r.random() < 0.95 else None
    duration = r.choice([timedelta(0), timedelta(0), timedelta(hours=1), timedelta(hours=30), timedelta(days=8)])
    base = RefEvent("e", start, duration, rule)
    seen = ref_occurrences(base, start - timedelta(days=30), start + timedelta(days=900))
    exdates, rdates, overrides = [], [], {}
    for _ in range(r.randint(0, 3)):
        if seen and r.random() < 0.7:
            x = r.choice(seen)
            exdates.append(x if r.random() < 0.7 else x.date())
        else:
            exdates.append(start + timedelta(days=r.randint(0, 60), hours=r.choice([0, 1])))
    for _ in range(r.randint(0, 3)):
        rdates.append(r.choice(seen) if seen and r.random() < 0.3 else start + timedelta(days=r.randint(-20, 400), hours=r.randint(0, 23)))
    for _ in range(r.randint(0, 3)):
        key = r.choice(seen) if seen and r.random() < 0.8 else start + timedelta(days=r.randint(0, 100))
        overrides[key] = None if r.random() < 0.3 else key + timedelta(days=r.randint(-40, 40), hours=r.randint(-5, 5))
    ws = start + timedelta(days=r.randint(-20, 500), hours=r.randint(0, 23))
    we = ws + timedelta(days=r.randint(0, 200), hours=r.randint(0, 23))
    return start, duration, rule, exdates, rdates, overrides, ws, we


def run(seed, count):
    r = random.Random(seed)
    for _ in range(count):
        start, duration, rule, exdates, rdates, overrides, ws, we = case(r)
        want = ref_occurrences(RefEvent("e", start, duration, rule, list(exdates), list(rdates), dict(overrides)), ws, we)
        try:
            got = occurrences(Event("e", start, duration, rule, list(exdates), list(rdates), dict(overrides)), ws, we)
        except Exception as e:  # noqa: BLE001
            got = f"raised {e!r}"
        yield (start, duration, rule, exdates, rdates, overrides, ws, we), got, want


class RandomCases(unittest.TestCase):
    def check(self, seed):
        for args, got, want in run(seed, 400):
            self.assertEqual(got, want, f"event start={args[0]} duration={args[1]} rule={args[2]!r} exdates={args[3]} rdates={args[4]} overrides={args[5]} window={args[6]}..{args[7]}")

    def test_random_1(self):
        self.check(1)

    def test_random_2(self):
        self.check(2)

    def test_random_3(self):
        self.check(3)

    def test_random_4(self):
        self.check(4)


if __name__ == "__main__":
    unittest.main()
