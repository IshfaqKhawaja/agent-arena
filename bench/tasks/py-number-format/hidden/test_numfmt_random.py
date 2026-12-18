"""Random patterns and values compared with a reference implementation of the rules (seeded, so
every run checks the same cases)."""

import random
import unittest
from decimal import Decimal

from numfmt import NumberPattern, PatternError
from bench_hidden.refnumfmt import NumberPattern as RefPattern, PatternError as RefPatternError

PREFIXES = ["", "", "", "$", "'#'", "\\%", "EUR ", "(", "'it''s' ", "-", "a+b"]
SUFFIXES = ["", "", "", " ", " USD", " 'E'", "\\#", "'o''clock'", ")", " E", "x-"]
PADS = ["x", " ", "*", "0", "'", ";"]


def group(digits, r):
    """Insert commas into a string of digit characters (always valid grouping)."""
    if len(digits) < 2 or r.random() < 0.4:
        return digits
    p = r.randint(1, min(4, len(digits) - 1))
    head, tail = digits[:-p], digits[-p:]
    if len(head) >= 2 and r.random() < 0.5:
        s = r.randint(1, len(head) - 1)
        return head[:-s] + "," + head[-s:] + "," + tail
    return head + "," + tail


def number_part(r):
    kind = r.random()
    if kind < 0.6:  # plain
        h, z = r.randint(0, 3), r.randint(0, 4)
        a, b = r.randint(0, 3), r.randint(0, 3)
        if h + z + a + b == 0:
            z = 1
        text = group("#" * h + "0" * z, r)
        if a + b or r.random() < 0.1:
            text += "." + "0" * a + "#" * b
        if "0" in text and r.random() < 0.25:  # a rounding increment
            i = text.rindex("0") if r.random() < 0.7 else text.index("0")
            text = text[:i] + r.choice("123456789") + text[i + 1:]
        return text
    if kind < 0.8:  # exponent
        if r.random() < 0.5:
            ints = "0" * r.randint(1, 3)
        else:
            k = r.randint(1, 3)
            z = r.randint(0, k - 1)
            ints = "#" * (k - z) + "0" * z
        frac = ""
        if r.random() < 0.7:
            frac = "." + "0" * r.randint(0, 3) + "#" * r.randint(0, 3)
        return ints + frac + "E" + r.choice(["", "+"]) + "0" * r.randint(1, 3)
    text = "#" * r.randint(0, 2) + "@" * r.randint(1, 4) + "#" * r.randint(0, 3)
    return group(text, r)


def positive_subpattern(r):
    prefix, suffix = r.choice(PREFIXES), r.choice(SUFFIXES)
    sign = r.random()
    if sign < 0.15:
        suffix += "%"
    elif sign < 0.2:
        prefix = "\u2030" + prefix
    elif sign < 0.25:
        prefix += "%"
    if r.random() < 0.35:
        spec = "*" + r.choice(PADS)
        where = r.randint(0, 3)
        if where == 0:
            prefix = spec + prefix
        elif where == 1:
            prefix = prefix + spec
        elif where == 2:
            suffix = spec + suffix
        else:
            suffix = suffix + spec
    return prefix + number_part(r) + suffix


def random_pattern(r):
    text = positive_subpattern(r)
    zero = r.random() < 0.25
    if zero or r.random() < 0.35:
        text += ";" + r.choice(["(", "-", "neg ", "'['", "", "\u2212"]) + r.choice(["#", "0.0", "0", "#,##0"]) + r.choice([")", "", " CR", "'];'", "%"])
    if zero:
        text += ";" + r.choice(["-", "'zero'", "nil", "%%", "[0.00]", "@@@", "#.##", "0.0E0 'z'", "'0'", "\\-"])
    return text


MODES = ["half-even", "half-up", "half-down", "up", "down", "ceiling", "floor"]


def random_value(r):
    k = r.random()
    if k < 0.05:
        return r.choice([float("nan"), float("inf"), float("-inf"), Decimal("NaN"), Decimal("-Infinity"), Decimal("Infinity")])
    if k < 0.12:
        return r.choice([0, 0.0, -0.0, Decimal("0"), Decimal("-0"), Decimal("-0.000"), Decimal("0E+3")])
    sign = -1 if r.random() < 0.4 else 1
    if k < 0.35:
        return sign * r.choice([r.randint(0, 9), r.randint(0, 99999), r.randint(0, 10**12), r.randint(0, 10**30)])
    if k < 0.6:
        x = r.uniform(0, 1) * 10 ** r.randint(-8, 12)
        return sign * float(repr(round(x, r.randint(0, 6)))) if r.random() < 0.5 else sign * x
    if k < 0.8:
        digits = "".join(r.choice("0123456789") for _ in range(r.randint(1, 40)))
        exp = r.randint(-35, 10)
        d = Decimal(digits).scaleb(exp)
        return -d if sign < 0 else d
    # ties and near-ties
    base = Decimal(r.randint(0, 9999)) + Decimal(r.choice(["0.5", "0.05", "0.005", "0.25", "0.125", "0.0005", "0.95", "0.995"]))
    d = base.scaleb(r.randint(-4, 3))
    return -d if sign < 0 else d


def garbage(r):
    alphabet = "0#@,.;E+%\u2030*'\\ x$0#0.5"
    return "".join(r.choice(alphabet) for _ in range(r.randint(0, 9)))


def run_one(make, pattern, values, rounding="half-even"):
    try:
        p = make(pattern, rounding)
    except (PatternError, RefPatternError):
        return "PatternError"
    except Exception as e:  # noqa: BLE001
        return f"raised {type(e).__name__}"
    out = []
    for v in values:
        try:
            out.append(p.format(v))
        except Exception as e:  # noqa: BLE001
            out.append(f"raised {type(e).__name__}")
    return out


class RandomCases(unittest.TestCase):
    def check(self, seed, count=300):
        r = random.Random(seed)
        for _ in range(count):
            pattern = random_pattern(r)
            values = [random_value(r) for _ in range(6)]
            mode = "half-even" if r.random() < 0.5 else r.choice(MODES)
            want = run_one(RefPattern, pattern, values, mode)
            got = run_one(NumberPattern, pattern, values, mode)
            self.assertEqual(got, want, f"pattern {pattern!r} rounding {mode!r} values {values!r}")

    def test_random_1(self):
        self.check(1)

    def test_random_2(self):
        self.check(2)

    def test_random_3(self):
        self.check(3)

    def test_random_4(self):
        self.check(4)

    def test_random_validity(self):
        """Arbitrary strings: valid or not exactly as the rules say (not which message)."""
        r = random.Random(5)
        for _ in range(1500):
            pattern = garbage(r)
            want = run_one(RefPattern, pattern, [1234.5, -0.25])
            got = run_one(NumberPattern, pattern, [1234.5, -0.25])
            self.assertEqual(got, want, f"pattern {pattern!r}")


if __name__ == "__main__":
    unittest.main()
