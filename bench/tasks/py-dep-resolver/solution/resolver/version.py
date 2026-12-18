"""Dotted version numbers such as 1.4 or 2.10.3."""
import re
from functools import total_ordering

_VERSION = re.compile(r"[0-9]+(\.[0-9]+)*")


@total_ordering
class Version:
    def __init__(self, text):
        if isinstance(text, Version):
            text = text.text
        if not isinstance(text, str) or not _VERSION.fullmatch(text):
            raise ValueError(f"invalid version {text!r}")
        self.text = text
        self.parts = tuple(int(p) for p in text.split("."))
        key = list(self.parts)
        while len(key) > 1 and key[-1] == 0:
            key.pop()
        self.key = tuple(key)

    def padded(self, n):
        return self.parts + (0,) * (n - len(self.parts))

    def __eq__(self, other):
        if not isinstance(other, Version):
            return NotImplemented
        return self.key == other.key

    def __lt__(self, other):
        if not isinstance(other, Version):
            return NotImplemented
        return self.key < other.key

    def __hash__(self):
        return hash(self.key)

    def __repr__(self):
        return f"Version({self.text!r})"

    def __str__(self):
        return self.text
