"""Random durations, additions, comparisons, intervals and repeating intervals, compared with a
reference implementation of the rules (seeded, so every run checks the same cases)."""

import random
import unittest
from datetime import date, datetime
from decimal import Decimal

import isodur
from bench_hidden import refisodur as ref

LETTERS = ["Y", "M", "D", "H", "M", "S"]


def outcome(fn):
    try:
        return ("ok", fn())
    except OverflowError:
        return ("error", "OverflowError")
    except ValueError as e:
        return ("error", "IncomparableError" if type(e).__name__ == "IncomparableError" else "ValueError")
    except TypeError:
        return ("error", "TypeError")
    except Exception as e:  # noqa: BLE001
        return ("error", repr(e))


def number(r, frac):
    n = str(r.choice([0, 1, 1, 2, 3, 5, 7, 12, 13, 24, 25, 30, 31, 59, 60, 61, 90, 100, 365, 400, 1000, 3600, 86400]))
    if r.random() < 0.1:
        n = "0" + n
    if frac:
        n += r.choice([".", ","]) + "".join(r.choice("0123456789") for _ in range(r.randint(1, 9)))
    return n


def duration_text(r):
    sign = r.choice(["", "", "", "-", "+"])
    if r.random() < 0.12:
        body = number(r, r.random() < 0.3) + "W"
    else:
        picked = [i for i in range(6) if r.random() < 0.35] or [r.randrange(6)]
        frac_ok = picked[-1] >= 2 and r.random() < 0.35
        body = ""
        for i in picked:
            if i >= 3 and "T" not in body:
                body += "T"
            body += number(r, frac_ok and i == picked[-1]) + LETTERS[i]
    text = sign + "P" + body
    if r.random() < 0.12:  # a likely mistake
        m = r.randrange(8)
        if m == 0:
            text = text.lower()
        elif m == 1:
            text = text.replace("T", "")
        elif m == 2:
            text += "T"
        elif m == 3:
            text = text.replace("P", "P1.5Y", 1)
        elif m == 4:
            text = text.replace("P", "P1W", 1)
        elif m == 5:
            text += " "
        elif m == 6:
            text = text.replace("P", "P0.5D", 1)
        else:
            text = text.replace("P", "P-", 1)
    return text


def moment(r, kind=None):
    kind = kind or r.choice(["date", "datetime"])
    k = r.random()
    if k < 0.03:
        y, mo = 9999, 12
    elif k < 0.06:
        y, mo = 1, 1
    else:
        y, mo = r.randint(2019, 2031), r.randint(1, 12)
    day = r.choice([1, 15, 28, 29, 30, 31, r.randint(1, 28)])
    while True:
        try:
            d = date(y, mo, day)
            break
        except ValueError:
            day -= 1
    if kind == "date":
        return d
    return datetime(d.year, d.month, d.day, r.randint(0, 23), r.choice([0, 30, 59]), r.choice([0, 0, 1, 59]),
                    r.choice([0, 0, 0, 500000, 1, 999999]))


def moment_text(r, m):
    if isinstance(m, datetime):
        text = m.strftime("%Y-%m-%dT%H:%M")
        if m.second or m.microsecond or r.random() < 0.3:
            text += m.strftime(":%S")
            if m.microsecond:
                text += r.choice([".", ","]) + f"{m.microsecond:06d}".rstrip("0")
        return text
    return m.isoformat()


def end_text(r, start, end):
    full = moment_text(r, end)
    if r.random() < 0.4:
        return full
    if isinstance(start, datetime) and isinstance(end, datetime):
        date_part, time_part = full.split("T")
        return r.choice([time_part, date_part[8:] + "T" + time_part, date_part[5:] + "T" + time_part])
    if not isinstance(start, datetime) and not isinstance(end, datetime):
        return r.choice([full[8:], full[5:]])
    return full


def interval_text(r):
    kind = r.choice(["date", "datetime"])
    start = moment(r, kind)
    form = r.random()
    if form < 0.4:
        other = moment(r, kind if r.random() < 0.9 else None)
        if r.random() < 0.7:
            try:
                other = other.replace(year=start.year, month=start.month if r.random() < 0.6 else other.month)
            except ValueError:
                pass
        return moment_text(r, start) + "/" + end_text(r, start, other)
    d = duration_text(r)
    if form < 0.75:
        return moment_text(r, start) + "/" + d
    return d + "/" + moment_text(r, start)


FIELDS = ("years", "months", "weeks", "days", "hours", "minutes", "seconds")


def describe(d):
    return (str(d), str(d.normalized()), tuple(str(Decimal(getattr(d, n)).normalize()) for n in FIELDS), d.negative)


def run_case(lib, r_state):
    r = random.Random(r_state)
    out = []
    texts = [duration_text(r) for _ in range(3)]
    ds = []
    for t in texts:
        res = outcome(lambda: lib.parse_duration(t))
        out.append(("parse", t, ("ok", describe(res[1])) if res[0] == "ok" else res))
        if res[0] == "ok":
            ds.append(res[1])
    for d in ds:
        for _ in range(2):
            m = moment(r)
            out.append(("add", str(d), m, outcome(lambda: lib.add(m, d))))
            out.append(("subtract", str(d), m, outcome(lambda: lib.subtract(m, d))))
        k = r.choice([-3, -1, 0, 2, 5])
        out.append(("mul", str(d), k, outcome(lambda: str(d * k))))
    for a in ds:
        for b in ds:
            out.append(("compare", str(a), str(b), outcome(lambda: lib.compare(a, b))))
            out.append(("eq", str(a), str(b), a == b, hash(a) == hash(b) if a == b else None))
    for _ in range(2):
        t = interval_text(r)
        res = outcome(lambda: lib.parse_interval(t))
        out.append(("interval", t, ("ok", (res[1].start, res[1].end, str(res[1].duration))) if res[0] == "ok" else res))
    t = "R" + r.choice(["", "0", "1", "3", "05", "12", "-1"]) + "/" + interval_text(r)
    limit = r.choice([None, None, 0, 2, 4])
    res = outcome(lambda: lib.parse_repeating(t))
    if res[0] == "ok":
        rep = res[1]
        out.append(("repeating", t, limit, rep.recurrences, outcome(lambda: rep.starts(limit))))
    else:
        out.append(("repeating", t, res))
    return out


class RandomCases(unittest.TestCase):
    def check(self, seed, count=250):
        r = random.Random(seed)
        for _ in range(count):
            state = r.random()
            want = run_case(ref, state)
            got = run_case(isodur, state)
            for g, w in zip(got, want):
                self.assertEqual(g, w)
            self.assertEqual(len(got), len(want), f"case {state}: {want[:3]}")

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
