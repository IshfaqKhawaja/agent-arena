"""The event record."""

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional

from .rrule import parse_rule


def check_naive(value, what):
    if isinstance(value, datetime) and value.tzinfo is not None:
        raise ValueError(f"{what} must be a naive local time")


@dataclass
class Event:
    title: str
    start: datetime  # naive local time
    duration: timedelta = timedelta(0)
    rrule: Optional[str] = None
    exdates: List[datetime] = field(default_factory=list)
    rdates: List[datetime] = field(default_factory=list)
    overrides: Dict[datetime, Optional[datetime]] = field(default_factory=dict)

    def __post_init__(self):
        check_naive(self.start, "start")
        for x in self.exdates:
            check_naive(x, "an exdate")
        for x in self.rdates:
            check_naive(x, "an rdate")
        for k, v in self.overrides.items():
            check_naive(k, "an override")
            check_naive(v, "an override")
        if self.duration < timedelta(0):
            raise ValueError("duration cannot be negative")
        self.rule = parse_rule(self.rrule) if self.rrule is not None else None

    @property
    def end(self):
        return self.start + self.duration

    @property
    def recurring(self):
        return self.rrule is not None
