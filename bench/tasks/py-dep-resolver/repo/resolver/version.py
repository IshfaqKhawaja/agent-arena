"""Dotted version numbers such as 1.4 or 2.10.3."""
from functools import total_ordering


@total_ordering
class Version:
    def __init__(self, text):
        self.text = text

    def __eq__(self, other):
        return self.text == other.text

    def __lt__(self, other):
        return self.text < other.text

    def __hash__(self):
        return hash(self.text)

    def __repr__(self):
        return f"Version({self.text!r})"

    def __str__(self):
        return self.text
