"""Formatting numbers with a compiled pattern."""

from decimal import (ROUND_CEILING, ROUND_DOWN, ROUND_FLOOR, ROUND_HALF_DOWN, ROUND_HALF_EVEN, ROUND_HALF_UP, ROUND_UP,
                     Context, Decimal)

from .pattern import parse_pattern

INFINITY = "\u221e"
# Exact arithmetic whatever the number of digits (the default context keeps only 28).
CTX = Context(prec=5000, rounding=ROUND_HALF_EVEN, Emax=10**6, Emin=-(10**6))

MODES = {
    "half-even": ROUND_HALF_EVEN,
    "half-up": ROUND_HALF_UP,
    "half-down": ROUND_HALF_DOWN,
    "up": ROUND_UP,
    "down": ROUND_DOWN,
    "ceiling": ROUND_CEILING,
    "floor": ROUND_FLOOR,
}


def _to_decimal(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise TypeError(f"cannot format a {type(value).__name__}")
    if isinstance(value, float):
        return Decimal(repr(value))
    return Decimal(value)


def _magnitude_mode(mode, negative):
    """Magnitudes are rounded; ceiling and floor depend on the value's sign."""
    if mode == ROUND_CEILING:
        return ROUND_DOWN if negative else ROUND_UP
    if mode == ROUND_FLOOR:
        return ROUND_UP if negative else ROUND_DOWN
    return mode


def _round(mag, places, mode):
    """mag rounded to `places` digits after the point (negative places: before)."""
    return mag.quantize(Decimal(1).scaleb(-places, CTX), rounding=mode, context=CTX)


def _split(q):
    text = format(q, "f")
    int_digits, _, frac = text.partition(".")
    return int_digits.lstrip("0"), frac


def _group(digits, primary, secondary):
    if not primary or len(digits) <= primary:
        return digits
    groups = [digits[-primary:]]
    rest = digits[:-primary]
    while rest:
        groups.append(rest[-secondary:])
        rest = rest[:-secondary]
    return ",".join(reversed(groups))


def _trim(frac, keep):
    while len(frac) > keep and frac.endswith("0"):
        frac = frac[:-1]
    return frac


def _plain(mag, n, mode):
    if n.increment is not None:
        steps = CTX.divide(mag, n.increment).to_integral_value(rounding=mode, context=CTX)
        mag = CTX.multiply(steps, n.increment)
    q = _round(mag, n.max_frac, mode)
    int_digits, frac = _split(q)
    frac = _trim(frac, n.min_frac)
    int_digits = int_digits.rjust(n.min_int, "0")
    if not int_digits and not frac:
        int_digits = "0"
    dot = "." if frac or n.trailing_dot else ""
    return _group(int_digits, n.primary, n.secondary) + dot + frac, q == 0


def _scientific(mag, n, mode):
    if mag == 0:
        e = 0
        q = _round(Decimal(0), n.max_frac, mode)
    else:
        adj = mag.adjusted()
        k = n.int_digits
        e = (adj // k) * k if n.engineering else adj - (k - 1)
        q = _round(mag.scaleb(-e, CTX), n.max_frac, mode)
        if q >= Decimal(10) ** k:
            if n.engineering:
                e += k
                q = _round(Decimal(1), n.max_frac, mode)
            else:
                e += 1
                q = _round(Decimal(10) ** (k - 1), n.max_frac, mode)
    int_digits, frac = _split(q)
    width = n.int_digits if not n.engineering else max(n.min_int, 1)
    int_digits = int_digits.rjust(width, "0")
    frac = _trim(frac, n.min_frac)
    dot = "." if frac or n.trailing_dot else ""
    sign = "-" if e < 0 else ("+" if n.exp_plus else "")
    return int_digits + dot + frac + "E" + sign + str(abs(e)).rjust(n.exp_digits, "0"), q == 0


def _significant(mag, n, mode):
    if mag == 0:
        int_digits, frac = "0", "0" * (n.min_sig - 1)
    else:
        q = _round(mag, n.max_sig - 1 - mag.adjusted(), mode)
        int_digits, frac = _split(q)
        shown = (int_digits + frac).lstrip("0")
        count = len(shown)
        if count < n.min_sig:
            frac += "0" * (n.min_sig - count)
        while count > n.min_sig and frac.endswith("0"):
            frac = frac[:-1]
            count -= 1
        int_digits = int_digits or "0"
    dot = "." if frac else ""
    return _group(int_digits, n.primary, n.secondary) + dot + frac, mag == 0


def _body(mag, n, mode):
    """(number part text, whether the rounded magnitude is zero)."""
    if n.sig:
        return _significant(mag, n, mode)
    if n.exponent:
        return _scientific(mag, n, mode)
    return _plain(mag, n, mode)


class NumberPattern:
    def __init__(self, pattern, rounding="half-even"):
        if not isinstance(rounding, str) or rounding not in MODES:
            raise ValueError(f"unknown rounding mode {rounding!r}")
        self.pattern = pattern
        self.mode = MODES[rounding]
        self.positive, self.number, self.negative, self.zero = parse_pattern(pattern)
        p = self.positive
        self.width = len(p.prefix) + len(self.number.written) + len(p.suffix) if p.pad_char is not None else 0

    def _zero_text(self):
        if isinstance(self.zero, str):
            return self.zero
        affixes, number = self.zero
        return affixes.prefix + _body(Decimal(0), number, ROUND_HALF_EVEN)[0] + affixes.suffix

    def format(self, value):
        d = _to_decimal(value)
        if d.is_nan():
            return "NaN"
        negative = d.is_signed()
        mag = d.copy_abs()
        if mag.is_infinite():
            body = INFINITY
        else:
            mag = mag.scaleb(self.positive.scale, CTX)
            body, zero = _body(mag, self.number, _magnitude_mode(self.mode, negative))
            if zero and self.zero is not None:
                return self._zero_text()
        affixes = self.negative if negative and self.negative is not None else self.positive
        minus = "-" if negative and self.negative is None else ""
        parts = {"before_prefix": "", "after_prefix": "", "before_suffix": "", "after_suffix": ""}
        p = self.positive
        if p.pad_char is not None:
            length = len(minus) + len(affixes.prefix) + len(body) + len(affixes.suffix)
            parts[p.pad_pos] = p.pad_char * max(0, self.width - length)
        return (parts["before_prefix"] + minus + affixes.prefix + parts["after_prefix"] + body
                + parts["before_suffix"] + affixes.suffix + parts["after_suffix"])


def format_number(value, pattern, rounding="half-even"):
    return NumberPattern(pattern, rounding).format(value)
