"""Adding durations to dates and datetimes, and comparing durations."""

from datetime import timedelta


def _sign(d):
    return -1 if d.negative else 1


def add(moment, duration):
    s = _sign(duration)
    moment = moment + timedelta(
        weeks=s * duration.weeks, days=s * duration.days, hours=s * duration.hours,
        minutes=s * duration.minutes, seconds=s * duration.seconds,
    )
    months = moment.month - 1 + s * (12 * duration.years + duration.months)
    return moment.replace(year=moment.year + months // 12, month=months % 12 + 1)


def subtract(moment, duration):
    return add(moment, -duration)


def _approx_seconds(d):
    days = d.years * 365 + d.months * 30 + d.weeks * 7 + d.days
    return _sign(d) * (days * 86400 + d.hours * 3600 + d.minutes * 60 + d.seconds)


def compare(a, b):
    x, y = _approx_seconds(a), _approx_seconds(b)
    return (x > y) - (x < y)
