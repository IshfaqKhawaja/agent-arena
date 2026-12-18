"""Expanding an event into its occurrences."""

from datetime import datetime, timedelta

from .rrule import parse_rule
from .timeutil import weekday_code


def _generate(event, rule, until):
    """Occurrence starts of a recurring event, in order, up to `until`."""
    d = event.start
    n = 0
    days = rule.byday or [weekday_code(event.start)]
    step = timedelta(days=1)
    while d <= until:
        if rule.until is not None and d >= rule.until:
            return
        if rule.freq == "DAILY" or weekday_code(d) in days:
            if d.date() not in {x.date() for x in event.exdates}:
                yield d
                n += 1
                if rule.count is not None and n >= rule.count:
                    return
        d += step


def occurrences(event, start, end):
    """Start times of the event's occurrences between `start` and `end`."""
    if not event.recurring:
        return [event.start] if start <= event.start <= end else []
    rule = parse_rule(event.rrule)
    return [d for d in _generate(event, rule, end) if start <= d <= end]
