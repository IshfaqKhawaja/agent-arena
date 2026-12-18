"""Expanding an event into its occurrences."""

from datetime import date, datetime, timedelta

from .model import check_naive
from .timeutil import add_months, days_in_month


def _weekday_days(byday, days):
    """The days (sorted dates) matching any BYDAY item; ordinals count within `days`."""
    out = set()
    for ordinal, wd in byday:
        matching = [d for d in days if d.weekday() == wd]
        if ordinal is None:
            out.update(matching)
        elif 0 < ordinal <= len(matching):
            out.add(matching[ordinal - 1])
        elif ordinal < 0 and -ordinal <= len(matching):
            out.add(matching[ordinal])
    return out


def _monthday_days(bymonthday, year, months):
    out = set()
    for m in months:
        n = days_in_month(year, m)
        for md in bymonthday:
            d = md if md > 0 else n + 1 + md
            if 1 <= d <= n:
                out.add(date(year, m, d))
    return out


def _month_days(rule, year, month, default_day):
    days = [date(year, month, d) for d in range(1, days_in_month(year, month) + 1)]
    chosen = None
    if rule.bymonthday:
        chosen = _monthday_days(rule.bymonthday, year, [month])
    if rule.byday:
        wd = _weekday_days(rule.byday, days)
        chosen = wd if chosen is None else chosen & wd
    if chosen is None:
        chosen = {date(year, month, default_day)} if default_day <= len(days) else set()
    return chosen


def _year_days(rule, year, start):
    if not (rule.bymonth or rule.bymonthday or rule.byday):
        return _month_days(rule, year, start.month, start.day)
    if rule.byday and not rule.bymonth:
        days = [date(year, 1, 1) + timedelta(days=i) for i in range((date(year + 1, 1, 1) - date(year, 1, 1)).days)]
        chosen = _weekday_days(rule.byday, days)
        if rule.bymonthday:
            chosen &= _monthday_days(rule.bymonthday, year, range(1, 13))
        return chosen
    months = rule.bymonth or range(1, 13)
    chosen = set()
    for m in months:
        chosen |= _month_days(rule, year, m, start.day)
    return chosen


def _setpos(rule, days):
    days = sorted(days)
    if not rule.bysetpos:
        return days
    out = set()
    for p in rule.bysetpos:
        if 0 < p <= len(days):
            out.add(days[p - 1])
        elif p < 0 and -p <= len(days):
            out.add(days[p])
    return sorted(out)


def _periods(rule, first):
    """Candidate days, one period (day, week, month or year) at a time: (period start, sorted days)."""
    k = 0
    in_months = lambda d: not rule.bymonth or d.month in rule.bymonth  # noqa: E731
    if rule.freq == "DAILY":
        weekdays = {wd for _, wd in rule.byday}
        while True:
            d = first + timedelta(days=k * rule.interval)
            yield d, [d] if (not weekdays or d.weekday() in weekdays) and in_months(d) else []
            k += 1
    elif rule.freq == "WEEKLY":
        weekdays = {wd for _, wd in rule.byday} or {first.weekday()}
        week0 = first - timedelta(days=(first.weekday() - rule.wkst) % 7)
        while True:
            ws = week0 + timedelta(weeks=k * rule.interval)
            days = [ws + timedelta(days=i) for i in range(7)]
            yield ws, _setpos(rule, [d for d in days if d.weekday() in weekdays and in_months(d)])
            k += 1
    elif rule.freq == "MONTHLY":
        while True:
            y, m = add_months(first.year, first.month, k * rule.interval)
            days = _month_days(rule, y, m, first.day) if not rule.bymonth or m in rule.bymonth else set()
            yield date(y, m, 1), _setpos(rule, days)
            k += 1
    else:
        while True:
            y = first.year + k * rule.interval
            if y > 9999:
                return
            yield date(y, 1, 1), _setpos(rule, _year_days(rule, y, first))
            k += 1


def _generate(event, rule, stop):
    """Occurrence starts produced by the rule, in order, from the event start; ends at COUNT, UNTIL
    or the first start at or after `stop`."""
    t = event.start.time()
    n = 0
    for period_start, days in _periods(rule, event.start.date()):
        if datetime.combine(period_start, t) >= stop and period_start > event.start.date():
            return
        for d in days:
            dt = datetime.combine(d, t)
            if dt < event.start:
                continue
            if rule.until is not None and dt > rule.until:
                return
            if dt >= stop:
                return
            yield dt
            n += 1
            if rule.count is not None and n >= rule.count:
                return


def _excluded(dt, exdates):
    for x in exdates:
        if isinstance(x, datetime):
            if x == dt:
                return True
        elif isinstance(x, date) and x == dt.date():
            return True
    return False


def occurrences(event, start, end):
    """Start times of the event's occurrences that overlap [start, end), sorted."""
    check_naive(start, "start")
    check_naive(end, "end")
    if start > end:
        raise ValueError("the window ends before it starts")
    dur = event.duration
    stop = end
    if event.overrides:
        stop = max(end, max(event.overrides) + timedelta(microseconds=1))
    base = set(_generate(event, event.rule, stop)) if event.rule is not None else {event.start}
    base |= set(event.rdates)
    out = set()
    for s in sorted(base):
        if _excluded(s, event.exdates):
            continue
        if s in event.overrides:
            s = event.overrides[s]
            if s is None:
                continue
        inside = s < end and (s + dur > start if dur > timedelta(0) else s >= start)
        if inside:
            out.add(s)
    return sorted(out)
