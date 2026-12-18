"""Limit each key to `limit` units of cost per `window` seconds (a sliding window log)."""
import math
from bisect import bisect_left

from throttle.common import KeyedLimiter, positive


class _Log:
    """Accepted requests, oldest first, with running totals so retry_after can binary-search."""

    __slots__ = ("times", "totals", "head")

    def __init__(self):
        self.times = []  # time of each entry
        self.totals = []  # total cost of all entries up to and including this one
        self.head = 0  # entries before head have expired

    def expire(self, now, window):
        while self.head < len(self.times) and now - self.times[self.head] >= window:
            self.head += 1
        if self.head > 64 and self.head * 2 > len(self.times):
            del self.times[: self.head], self.totals[: self.head]
            self.head = 0

    def used(self):
        if self.head == len(self.totals):
            return 0
        before = self.totals[self.head - 1] if self.head else 0
        return self.totals[-1] - before

    def append(self, now, cost):
        self.times.append(now)
        self.totals.append((self.totals[-1] if self.totals else 0) + cost)


class SlidingWindowLog(KeyedLimiter):
    def __init__(self, limit, window, clock=None, idle_ttl=None):
        self.limit = positive("limit", limit)
        self.window = positive("window", window)
        super().__init__(clock, idle_ttl)

    def _check(self, key, cost, now):
        if cost > self.limit:
            return None
        log = self._state.get(key)
        if log is not None:
            log.expire(now, self.window)
        used = log.used() if log is not None else 0
        return (log,) if used + cost <= self.limit else None

    def _commit(self, key, cost, now, pending):
        log = pending[0] or _Log()
        log.append(now, cost)
        self._touch(key, log, now)

    def _wait(self, key, cost, now):
        if cost > self.limit:
            return math.inf
        log = self._state.get(key)
        if log is None:
            return 0
        log.expire(now, self.window)
        used = log.used()
        if used + cost <= self.limit:
            return 0
        # The first entry whose expiry frees enough: its running total must reach this.
        before = log.totals[log.head - 1] if log.head else 0
        need = before + used + cost - self.limit
        e = bisect_left(log.totals, need, log.head)
        return log.times[e] + self.window - now
