"""ISO 8601 time intervals (start/end, start/duration, duration/end) and repeating intervals."""

import re
from datetime import date, datetime
from decimal import Decimal

from .arith import add, subtract
from .duration import Duration, parse_duration

_DATE = r"(?P<y>[0-9]{4})-(?P<mo>[0-9]{2})-(?P<d>[0-9]{2})"
_TIME = r"(?P<h>[0-9]{2}):(?P<mi>[0-9]{2})(?::(?P<s>[0-9]{2})(?:[.,](?P<f>[0-9]{1,6}))?)?"
FULL_DATE = re.compile(_DATE)
FULL_DATETIME = re.compile(_DATE + "T" + _TIME)
END_DATE = (re.compile(r"(?P<d>[0-9]{2})"), re.compile(r"(?P<mo>[0-9]{2})-(?P<d>[0-9]{2})"), FULL_DATE)
END_DATETIME = (re.compile(_TIME), re.compile(r"(?P<d>[0-9]{2})T" + _TIME), re.compile(r"(?P<mo>[0-9]{2})-(?P<d>[0-9]{2})T" + _TIME),
                FULL_DATETIME)


def _is_duration(text):
    return text[:1] == "P" or text[:2] in ("+P", "-P")


def _build(m, base, with_time):
    g = m.groupdict()
    year = int(g["y"]) if g.get("y") is not None else base.year
    month = int(g["mo"]) if g.get("mo") is not None else base.month
    day = int(g["d"]) if g.get("d") is not None else base.day
    if not with_time:
        return date(year, month, day)
    frac = g.get("f") or ""
    return datetime(year, month, day, int(g["h"]), int(g["mi"]), int(g["s"] or 0), int(frac.ljust(6, "0")) if frac else 0)


def parse_moment(text):
    """A full date (YYYY-MM-DD) or datetime (YYYY-MM-DDThh:mm[:ss[.f]])."""
    m = FULL_DATETIME.fullmatch(text)
    if m:
        return _build(m, None, True)
    m = FULL_DATE.fullmatch(text)
    if m:
        return _build(m, None, False)
    raise ValueError(f"invalid date or datetime {text!r}")


def _parse_end(text, start):
    with_time = isinstance(start, datetime)
    for pattern in END_DATETIME if with_time else END_DATE:
        m = pattern.fullmatch(text)
        if m:
            return _build(m, start, with_time)
    raise ValueError(f"invalid end {text!r} for start {start}")


class Interval:
    def __init__(self, start, end, duration, backward=False):
        self.start = start
        self.end = end
        self.duration = duration
        self._backward = backward

    def __repr__(self):
        return f"Interval({self.start!r}, {self.end!r}, {self.duration})"


def _difference(start, end):
    if isinstance(start, datetime):
        delta = end - start
        seconds = Decimal(delta.days) * 86400 + delta.seconds + Decimal(delta.microseconds) / 1000000
        return Duration(seconds=seconds).normalized()
    return Duration(days=(end - start).days)


def parse_interval(text):
    if not isinstance(text, str):
        raise TypeError("an interval is a str")
    parts = text.split("/")
    if len(parts) != 2:
        raise ValueError("an interval has exactly one /")
    a, b = parts
    if _is_duration(a) and _is_duration(b):
        raise ValueError("an interval cannot be two durations")
    if _is_duration(a):
        d = parse_duration(a)
        if d.negative:
            raise ValueError("negative duration in an interval")
        end = parse_moment(b)
        return Interval(subtract(end, d), end, d, backward=True)
    start = parse_moment(a)
    if _is_duration(b):
        d = parse_duration(b)
        if d.negative:
            raise ValueError("negative duration in an interval")
        return Interval(start, add(start, d), d)
    end = _parse_end(b, start)
    if end < start:
        raise ValueError("the end is before the start")
    return Interval(start, end, _difference(start, end))


class RepeatingInterval:
    def __init__(self, recurrences, interval):
        self.recurrences = recurrences
        self.interval = interval

    def starts(self, limit=None):
        if limit is not None:
            if isinstance(limit, bool) or not isinstance(limit, int):
                raise TypeError("limit must be an int")
            if limit < 0:
                raise ValueError("limit must not be negative")
        if self.recurrences is None and limit is None:
            raise ValueError("an unbounded series needs a limit")
        count = self.recurrences if limit is None else (limit if self.recurrences is None else min(limit, self.recurrences))
        iv = self.interval
        if iv._backward:
            return [subtract(iv.end, iv.duration * (k + 1)) for k in range(count)]
        return [add(iv.start, iv.duration * k) for k in range(count)]


_REPEAT = re.compile(r"R(?P<n>[0-9]*)/(?P<rest>.*)", re.DOTALL)


def parse_repeating(text):
    if not isinstance(text, str):
        raise TypeError("a repeating interval is a str")
    m = _REPEAT.fullmatch(text)
    if not m:
        raise ValueError(f"invalid repeating interval {text!r}")
    n = int(m.group("n")) if m.group("n") else None
    return RepeatingInterval(n, parse_interval(m.group("rest")))
