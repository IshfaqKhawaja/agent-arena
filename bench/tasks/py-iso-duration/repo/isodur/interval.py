"""ISO 8601 time intervals written start/end."""

from datetime import date, datetime

from .duration import Duration


class Interval:
    def __init__(self, start, end, duration):
        self.start = start
        self.end = end
        self.duration = duration


def _moment(text):
    if "T" in text:
        return datetime.fromisoformat(text)
    return date.fromisoformat(text)


def parse_interval(text):
    a, b = text.split("/")
    start, end = _moment(a), _moment(b)
    delta = end - start
    return Interval(start, end, Duration(days=delta.days, seconds=delta.seconds))
