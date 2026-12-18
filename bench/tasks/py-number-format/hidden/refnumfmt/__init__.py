"""Reference implementation of the number pattern rules, used only by the hidden tests."""

from .pattern import PatternError
from .format import NumberPattern, format_number

__all__ = ["PatternError", "NumberPattern", "format_number"]
