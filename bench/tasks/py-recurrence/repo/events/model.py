"""The event record."""

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import List, Optional


@dataclass
class Event:
    title: str
    start: datetime  # naive local time
    duration: timedelta = timedelta(0)
    rrule: Optional[str] = None
    exdates: List[datetime] = field(default_factory=list)

    @property
    def end(self):
        return self.start + self.duration

    @property
    def recurring(self):
        return self.rrule is not None
