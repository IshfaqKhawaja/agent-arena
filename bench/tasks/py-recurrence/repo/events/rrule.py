"""Parsing recurrence rules like FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import List, Optional

from .timeutil import WEEKDAYS, parse_datetime

FREQS = ("DAILY", "WEEKLY")


@dataclass
class Rule:
    freq: str
    interval: int = 1
    count: Optional[int] = None
    until: Optional[datetime] = None
    byday: List[str] = field(default_factory=list)


def parse_rule(text):
    if text.startswith("RRULE:"):
        text = text[len("RRULE:"):]
    parts = {}
    for part in text.split(";"):
        if not part:
            continue
        key, _, value = part.partition("=")
        parts[key] = value
    if "FREQ" not in parts:
        raise ValueError("a rule needs FREQ")
    freq = parts["FREQ"]
    if freq not in FREQS:
        raise ValueError(f"unsupported FREQ {freq}")
    rule = Rule(freq)
    if "INTERVAL" in parts:
        rule.interval = int(parts["INTERVAL"])
    if "COUNT" in parts:
        rule.count = int(parts["COUNT"])
    if "UNTIL" in parts:
        rule.until = parse_datetime(parts["UNTIL"])
    if "BYDAY" in parts:
        for day in parts["BYDAY"].split(","):
            if day not in WEEKDAYS:
                raise ValueError(f"bad BYDAY {day}")
            rule.byday.append(day)
    return rule
