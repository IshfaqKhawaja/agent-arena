"""Reference implementation of the recurrence rules, used only by the hidden tests."""

from .model import Event as RefEvent
from .expand import occurrences as ref_occurrences
from .rrule import parse_rule as ref_parse_rule
