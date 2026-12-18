"""Parsing recurrence rules like FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10."""

import re
from dataclasses import dataclass, field
from datetime import datetime, time
from typing import List, Optional, Tuple

from .timeutil import WEEKDAYS, parse_datetime

FREQS = ("DAILY", "WEEKLY", "MONTHLY", "YEARLY")
KEYS = ("FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST")
_BYDAY = re.compile(r"^([+-]?)(\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$")
_INT = re.compile(r"^[+-]?\d+$")


@dataclass
class Rule:
    freq: str
    interval: int = 1
    count: Optional[int] = None
    until: Optional[datetime] = None  # inclusive
    byday: List[Tuple[Optional[int], int]] = field(default_factory=list)  # (ordinal or None, weekday 0=MO)
    bymonthday: List[int] = field(default_factory=list)
    bymonth: List[int] = field(default_factory=list)
    bysetpos: List[int] = field(default_factory=list)
    wkst: int = 0


def _positive(key, value):
    if not re.fullmatch(r"\d+", value) or int(value) < 1:
        raise ValueError(f"{key} must be a positive integer, got {value!r}")
    return int(value)


def parse_rule(text):
    text = text.strip().upper()
    if text.startswith("RRULE:"):
        text = text[len("RRULE:"):]
    parts = {}
    for part in text.split(";"):
        if not part:
            continue
        key, eq, value = part.partition("=")
        if not eq or not value:
            raise ValueError(f"bad rule part {part!r}")
        if key not in KEYS:
            raise ValueError(f"unknown rule part {key}")
        if key in parts:
            raise ValueError(f"{key} given twice")
        parts[key] = value
    if "FREQ" not in parts:
        raise ValueError("a rule needs FREQ")
    freq = parts["FREQ"]
    if freq not in FREQS:
        raise ValueError(f"unsupported FREQ {freq}")
    rule = Rule(freq)
    if "INTERVAL" in parts:
        rule.interval = _positive("INTERVAL", parts["INTERVAL"])
    if "COUNT" in parts:
        rule.count = _positive("COUNT", parts["COUNT"])
    if "UNTIL" in parts:
        if "COUNT" in parts:
            raise ValueError("COUNT and UNTIL cannot both be given")
        v = parts["UNTIL"]
        rule.until = parse_datetime(v)
        if len(v) == 8:
            rule.until = datetime.combine(rule.until.date(), time.max)
    if "BYDAY" in parts:
        for item in parts["BYDAY"].split(","):
            m = _BYDAY.match(item)
            if not m:
                raise ValueError(f"bad BYDAY {item!r}")
            sign, num, code = m.groups()
            ordinal = None
            if num is not None:
                n = int(num) if len(num) <= 2 else 99
                if freq not in ("MONTHLY", "YEARLY"):
                    raise ValueError("BYDAY ordinals are only allowed with FREQ=MONTHLY or YEARLY")
                limit = 53 if freq == "YEARLY" and "BYMONTH" not in parts else 5
                if not 1 <= n <= limit:
                    raise ValueError(f"bad BYDAY ordinal {item!r}")
                ordinal = -n if sign == "-" else n
            elif sign:
                raise ValueError(f"bad BYDAY {item!r}")
            entry = (ordinal, WEEKDAYS.index(code))
            if entry not in rule.byday:
                rule.byday.append(entry)
    if "BYMONTHDAY" in parts:
        if freq not in ("MONTHLY", "YEARLY"):
            raise ValueError("BYMONTHDAY is only allowed with FREQ=MONTHLY or YEARLY")
        for item in parts["BYMONTHDAY"].split(","):
            if not _INT.match(item):
                raise ValueError(f"bad BYMONTHDAY {item!r}")
            n = int(item)
            if n == 0 or not -31 <= n <= 31:
                raise ValueError(f"bad BYMONTHDAY {item!r}")
            rule.bymonthday.append(n)
    if "BYMONTH" in parts:
        for item in parts["BYMONTH"].split(","):
            if not re.fullmatch(r"\d+", item) or not 1 <= int(item) <= 12:
                raise ValueError(f"bad BYMONTH {item!r}")
            if int(item) not in rule.bymonth:
                rule.bymonth.append(int(item))
    if "BYSETPOS" in parts:
        if freq == "DAILY":
            raise ValueError("BYSETPOS is not allowed with FREQ=DAILY")
        if not (rule.byday or rule.bymonthday or rule.bymonth):
            raise ValueError("BYSETPOS needs BYDAY, BYMONTHDAY or BYMONTH")
        for item in parts["BYSETPOS"].split(","):
            if not _INT.match(item) or int(item) == 0 or not -366 <= int(item) <= 366:
                raise ValueError(f"bad BYSETPOS {item!r}")
            rule.bysetpos.append(int(item))
    if "WKST" in parts:
        if parts["WKST"] not in WEEKDAYS:
            raise ValueError(f"bad WKST {parts['WKST']!r}")
        rule.wkst = WEEKDAYS.index(parts["WKST"])
    return rule
