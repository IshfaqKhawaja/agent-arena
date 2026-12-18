"""Clocks: any zero-argument callable returning seconds as a float."""
import time

monotonic = time.monotonic


class ManualClock:
    """A clock for tests: it only moves when told to."""

    def __init__(self, start=0.0):
        self.now = start

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds
