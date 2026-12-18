"""ISO 8601 durations like P1Y2M3DT4H5M6S."""

import re

FIELDS = ("years", "months", "weeks", "days", "hours", "minutes", "seconds")

_DURATION = re.compile(
    r"(-)?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$"
)


class Duration:
    def __init__(self, years=0, months=0, weeks=0, days=0, hours=0, minutes=0, seconds=0, negative=False):
        self.years = years
        self.months = months
        self.weeks = weeks
        self.days = days
        self.hours = hours
        self.minutes = minutes
        self.seconds = seconds
        self.negative = negative

    def isoformat(self):
        out = "-P" if self.negative else "P"
        for v, c in ((self.years, "Y"), (self.months, "M"), (self.weeks, "W"), (self.days, "D")):
            if v:
                out += f"{v}{c}"
        if self.hours or self.minutes or self.seconds:
            out += "T"
            for v, c in ((self.hours, "H"), (self.minutes, "M"), (self.seconds, "S")):
                if v:
                    out += f"{v}{c}"
        return out

    __str__ = isoformat

    def __repr__(self):
        return f"Duration({self.isoformat()!r})"

    def __eq__(self, other):
        if not isinstance(other, Duration):
            return NotImplemented
        return all(getattr(self, n) == getattr(other, n) for n in FIELDS) and self.negative == other.negative

    def __neg__(self):
        return Duration(*(getattr(self, n) for n in FIELDS), negative=not self.negative)


def parse_duration(text):
    m = _DURATION.match(text)
    if not m:
        raise ValueError(f"invalid duration {text!r}")
    sign, y, mo, w, d, h, mi, s = m.groups()
    return Duration(
        years=int(y or 0), months=int(mo or 0), weeks=int(w or 0), days=int(d or 0),
        hours=int(h or 0), minutes=int(mi or 0), seconds=float(s or 0), negative=bool(sign),
    )
