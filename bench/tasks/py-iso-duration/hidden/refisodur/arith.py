"""Adding durations to dates and datetimes, and comparing durations."""

import calendar
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_EVEN, Decimal, localcontext

from .duration import CTX, Duration


class IncomparableError(ValueError):
    """The order of two durations depends on the date they are added to."""


REFERENCES = (datetime(1696, 9, 1), datetime(1697, 2, 1), datetime(1903, 3, 1), datetime(1903, 7, 1))


def _check(moment, duration):
    if not isinstance(duration, Duration):
        raise TypeError("not a Duration")
    if isinstance(moment, datetime):
        if moment.tzinfo is not None:
            raise ValueError("aware datetimes are not supported")
    elif not isinstance(moment, date):
        raise TypeError("not a date or datetime")


def _calendar_steps(moment, d):
    """Steps (a) and (b): months, then whole days. Returns the moment and the exact seconds left."""
    s = -1 if d.negative else 1
    with localcontext(CTX):
        n = s * int(12 * d.years + d.months)
        index = moment.year * 12 + moment.month - 1 + n
        year, month = divmod(index, 12)
        month += 1
        if not 1 <= year <= 9999:
            raise OverflowError("date out of range")
        day = min(moment.day, calendar.monthrange(year, month)[1])
        moment = moment.replace(year=year, month=month, day=day)
        days = 7 * d.weeks + d.days
        whole = int(days)
        moment = moment + timedelta(days=s * whole)
        seconds = s * ((days - whole) * 86400 + d.hours * 3600 + d.minutes * 60 + d.seconds)
    return moment, seconds


def add(moment, duration):
    _check(moment, duration)
    if not isinstance(moment, datetime):
        d = duration
        with localcontext(CTX):
            days = 7 * d.weeks + d.days
            if days != int(days) or d.hours or d.minutes or d.seconds:
                raise ValueError("a date cannot take a time part")
        return _calendar_steps(moment, duration)[0]
    moment, seconds = _calendar_steps(moment, duration)
    with localcontext(CTX):
        micro = int((seconds * 1000000).to_integral_value(rounding=ROUND_HALF_EVEN))
    return moment + timedelta(microseconds=micro)


def subtract(moment, duration):
    _check(moment, duration)
    return add(moment, -duration)


def _exact(t, d):
    moment, seconds = _calendar_steps(t, d)
    with localcontext(CTX):
        return Decimal(moment.toordinal()) * 86400 + moment.hour * 3600 + moment.minute * 60 + moment.second + seconds


def compare(a, b):
    if not isinstance(a, Duration) or not isinstance(b, Duration):
        raise TypeError("not a Duration")
    signs = set()
    for t in REFERENCES:
        x, y = _exact(t, a), _exact(t, b)
        signs.add((x > y) - (x < y))
    if len(signs) > 1:
        raise IncomparableError(f"{a} and {b} are not comparable")
    return signs.pop()
