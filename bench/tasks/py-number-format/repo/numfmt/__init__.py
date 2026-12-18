"""Formatting numbers with ICU/Excel-like patterns such as "#,##0.00;(#,##0.00)"."""

from .pattern import PatternError
from .format import NumberPattern, format_number

__all__ = ["PatternError", "NumberPattern", "format_number"]
