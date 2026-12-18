"""What all limiters share: argument checks, exact time, per-key state and idle cleanup.

All arithmetic is exact: every number is turned into a Fraction (floats convert exactly), and only
retry_after's result is rounded, once, back to a float.
"""
import math
import threading
from collections import OrderedDict
from fractions import Fraction

from throttle.clock import monotonic


def positive(name, value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a positive finite number, got {value!r}")
    return Fraction(value)


class KeyedLimiter:
    def __init__(self, clock, idle_ttl):
        self.clock = clock or monotonic
        self.idle_ttl = None if idle_ttl is None else positive("idle_ttl", idle_ttl)
        self._lock = threading.Lock()
        self._latest = None
        # key -> state, ordered by the time of the key's last accepted request (oldest first).
        self._state = OrderedDict()
        self._last = {}

    # The methods below expect the lock to be held.

    def _now(self):
        """Read the clock once; never let time go backwards. Then drop idle keys."""
        t = Fraction(self.clock())
        if self._latest is None or t > self._latest:
            self._latest = t
        now = self._latest
        if self.idle_ttl is not None:
            while self._state:
                key = next(iter(self._state))
                if now - self._last[key] < self.idle_ttl:
                    break
                del self._state[key], self._last[key]
        return now

    def _touch(self, key, state, now):
        self._state[key] = state
        self._state.move_to_end(key)
        self._last[key] = now

    def _check(self, key, cost, now):
        """A pending acceptance (any object) if allow would succeed, else None."""
        raise NotImplementedError

    def _commit(self, key, cost, now, pending):
        raise NotImplementedError

    def _wait(self, key, cost, now):
        """Exact seconds until the request would be allowed (a Fraction), or math.inf."""
        raise NotImplementedError

    # Public API.

    def allow(self, key, cost=1):
        cost = positive("cost", cost)
        with self._lock:
            now = self._now()
            pending = self._check(key, cost, now)
            if pending is None:
                return False
            self._commit(key, cost, now, pending)
            return True

    def retry_after(self, key, cost=1):
        cost = positive("cost", cost)
        with self._lock:
            wait = self._wait(key, cost, self._now())
        return wait if wait == math.inf else float(wait)

    def tracked_keys(self):
        with self._lock:
            self._now()
            return set(self._state)
