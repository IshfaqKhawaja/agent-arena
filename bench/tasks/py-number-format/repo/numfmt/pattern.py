"""Parsing number patterns like "#,##0.00" into what the formatter needs."""

import re
from dataclasses import dataclass

NUMBER = re.compile(r"[0#,.]+")


class PatternError(ValueError):
    """An invalid pattern."""


@dataclass
class Pattern:
    prefix: str
    suffix: str
    min_int: int
    min_frac: int
    max_frac: int
    grouping: bool
    percent: bool


def parse_pattern(pattern):
    positive = pattern.split(";")[0]
    m = NUMBER.search(positive)
    if not m:
        raise PatternError("missing number part")
    number = m.group(0)
    int_part, _, frac = number.partition(".")
    return Pattern(
        prefix=positive[: m.start()],
        suffix=positive[m.end():],
        min_int=int_part.count("0"),
        min_frac=frac.count("0"),
        max_frac=len(frac),
        grouping="," in int_part,
        percent="%" in positive,
    )
