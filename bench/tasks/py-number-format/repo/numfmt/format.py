"""Formatting numbers with a compiled pattern."""

from .pattern import parse_pattern


class NumberPattern:
    def __init__(self, pattern):
        self.pattern = pattern
        self.p = parse_pattern(pattern)

    def format(self, value):
        p = self.p
        x = float(value)
        if p.percent:
            x *= 100
        negative = x < 0
        x = round(abs(x), p.max_frac)
        text = f"{x:.{p.max_frac}f}"
        int_digits, _, frac = text.partition(".")
        while len(frac) > p.min_frac and frac.endswith("0"):
            frac = frac[:-1]
        int_digits = int_digits.lstrip("0").rjust(p.min_int, "0")
        if p.grouping:
            int_digits = f"{int(int_digits or 0):,}" if int_digits else ""
        body = int_digits + ("." + frac if frac else "")
        return ("-" if negative else "") + p.prefix + body + p.suffix


def format_number(value, pattern):
    return NumberPattern(pattern).format(value)
