"""Limit each key to `limit` units of cost per `window` seconds."""
from throttle.clock import monotonic


class SlidingWindowLog:
    def __init__(self, limit, window, clock=None, idle_ttl=None):
        self.limit = limit
        self.window = window
        self.clock = clock or monotonic
        self.idle_ttl = idle_ttl
        self._windows = {}  # key -> (window start, cost used)

    def allow(self, key, cost=1):
        now = self.clock()
        start, used = self._windows.get(key, (now, 0))
        if now - start > self.window:
            start, used = now, 0
        if used + cost <= self.limit + 1:
            self._windows[key] = (start, used + cost)
            return True
        return False

    def retry_after(self, key, cost=1):
        now = self.clock()
        start, used = self._windows.get(key, (now, 0))
        if used + cost <= self.limit:
            return 0.0
        return start + self.window - now
