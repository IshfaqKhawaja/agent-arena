"""Date helpers. All times in this package are naive local times."""

import calendar
from datetime import date, datetime, timedelta

WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]  # index = date.weekday()


def weekday_code(d):
    return WEEKDAYS[d.weekday()]


def days_in_month(year, month):
    return calendar.monthrange(year, month)[1]


def add_months(year, month, n):
    """(year, month) n months later."""
    m = year * 12 + (month - 1) + n
    return m // 12, m % 12 + 1


def parse_datetime(text):
    """YYYYMMDD or YYYYMMDDTHHMMSS, as a naive datetime (a date alone is midnight)."""
    text = text.strip()
    if len(text) == 8:
        return datetime.strptime(text, "%Y%m%d")
    if len(text) == 15 and text[8] == "T":
        return datetime.strptime(text, "%Y%m%dT%H%M%S")
    raise ValueError(f"bad date-time {text!r}")


def daterange(start, stop):
    d = start
    while d < stop:
        yield d
        d += timedelta(days=1)
