"""ISO 8601 durations: parsing, the canonical form, normalization, negation and multiplication."""

import re
from decimal import Context, Decimal, localcontext

# Exact arithmetic whatever the number of digits (the default context keeps only 28).
CTX = Context(prec=5000, Emax=10**6, Emin=-(10**6))

FIELDS = ("years", "months", "weeks", "days", "hours", "minutes", "seconds")
ZERO = Decimal(0)

_N = r"[0-9]+(?:[.,][0-9]+)?"
_DURATION = re.compile(
    rf"(?P<sign>[+-])?P(?:(?P<weeks>{_N})W|(?:(?P<years>{_N})Y)?(?:(?P<months>{_N})M)?(?:(?P<days>{_N})D)?"
    rf"(?P<t>T(?:(?P<hours>{_N})H)?(?:(?P<minutes>{_N})M)?(?:(?P<seconds>{_N})S)?)?)"
)


def _value(name, v):
    if isinstance(v, bool) or not isinstance(v, (int, Decimal)):
        raise TypeError(f"{name} must be an int or a Decimal")
    d = Decimal(v)
    if not d.is_finite():
        raise ValueError(f"{name} must be finite")
    if d < 0:
        raise ValueError(f"{name} must not be negative")
    return d + ZERO if d == 0 else d


def _whole(d):
    return d == d.to_integral_value()


class Duration:
    __slots__ = FIELDS + ("negative",)

    def __init__(self, years=0, months=0, weeks=0, days=0, hours=0, minutes=0, seconds=0, negative=False):
        values = [_value(n, v) for n, v in zip(FIELDS, (years, months, weeks, days, hours, minutes, seconds))]
        if not _whole(values[0]) or not _whole(values[1]):
            raise ValueError("years and months must be whole numbers")
        last = max((i for i, v in enumerate(values) if v != 0), default=-1)
        for i, v in enumerate(values):
            if i < last and not _whole(v):
                raise ValueError("only the smallest non-zero component may have a fraction")
        for n, v in zip(FIELDS, values):
            object.__setattr__(self, n, v)
        object.__setattr__(self, "negative", bool(negative) and last >= 0)

    def __setattr__(self, name, value):
        raise AttributeError("Duration is immutable")

    def _values(self):
        return [getattr(self, n) for n in FIELDS]

    def is_zero(self):
        return all(v == 0 for v in self._values())

    # -- canonical form --------------------------------------------------------------------
    def isoformat(self):
        y, mo, w, d, h, mi, s = self._values()
        if w and (y or mo or d or h or mi or s):
            d, w = d + 7 * w, ZERO
        out = "-P" if self.negative else "P"
        for v, c in ((y, "Y"), (mo, "M"), (w, "W"), (d, "D")):
            if v:
                out += _num(v) + c
        if h or mi or s:
            out += "T"
            for v, c in ((h, "H"), (mi, "M"), (s, "S")):
                if v:
                    out += _num(v) + c
        return out if out not in ("P", "-P") else "PT0S"

    __str__ = isoformat

    def __repr__(self):
        return f"Duration({self.isoformat()!r})"

    # -- normalization and equality --------------------------------------------------------
    def normalized(self):
        y, mo, w, d, h, mi, s = self._values()
        with localcontext(CTX):
            months = int(12 * y + mo)
            total = (7 * w + d) * 86400 + h * 3600 + mi * 60 + s
            days, rest = divmod(total, 86400)
            hours, rest = divmod(rest, 3600)
            minutes, rest = divmod(rest, 60)
        return Duration(years=months // 12, months=months % 12, days=days, hours=hours, minutes=minutes, seconds=rest,
                        negative=self.negative)

    def _key(self):
        n = self.normalized()
        return (n.negative,) + tuple(v.normalize(CTX) for v in n._values())

    def __eq__(self, other):
        if not isinstance(other, Duration):
            return NotImplemented
        return self._key() == other._key()

    def __hash__(self):
        return hash(self._key())

    # -- arithmetic --------------------------------------------------------------------------
    def __neg__(self):
        return Duration(*self._values(), negative=not self.negative)

    def __mul__(self, k):
        if isinstance(k, bool) or not isinstance(k, int):
            return NotImplemented
        with localcontext(CTX):
            values = [v * abs(k) for v in self._values()]
        return Duration(*values, negative=self.negative != (k < 0))

    __rmul__ = __mul__


def _num(v):
    if _whole(v):
        return str(int(v))
    return format(v.normalize(CTX), "f")


def parse_duration(text):
    if not isinstance(text, str):
        raise TypeError("a duration is a str")
    m = _DURATION.fullmatch(text)
    if not m:
        raise ValueError(f"invalid duration {text!r}")
    written = [n for n in FIELDS if m.group(n) is not None]
    if not written:
        raise ValueError("a duration needs at least one component")
    if m.group("t") is not None and not any(m.group(n) is not None for n in ("hours", "minutes", "seconds")):
        raise ValueError("T must be followed by a time component")
    for n in written[:-1]:
        if not m.group(n).isdigit():
            raise ValueError("only the last component may have a fraction")
    for n in ("years", "months"):
        if m.group(n) is not None and not m.group(n).isdigit():
            raise ValueError("years and months cannot have a fraction")
    values = {n: Decimal(m.group(n).replace(",", ".")) for n in written}
    return Duration(**values, negative=m.group("sign") == "-")
