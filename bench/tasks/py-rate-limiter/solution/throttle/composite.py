"""AllOf: a request must pass several limiters at once (for example per-user and global)."""
import math
from contextlib import ExitStack

from throttle.common import KeyedLimiter, positive


class AllOf:
    def __init__(self, *limiters):
        if not limiters:
            raise ValueError("AllOf needs at least one limiter")
        if any(not isinstance(lim, KeyedLimiter) for lim in limiters):
            raise ValueError("AllOf takes SlidingWindowLog and TokenBucket instances")
        if len({id(lim) for lim in limiters}) != len(limiters):
            raise ValueError("the same limiter is given twice")
        self.limiters = limiters
        # Every caller takes locks in the same global order, so overlapping AllOfs cannot deadlock.
        self._ordered = sorted(limiters, key=id)

    def _locked(self):
        stack = ExitStack()
        for lim in self._ordered:
            stack.enter_context(lim._lock)
        return stack

    def allow(self, key, cost=1):
        cost = positive("cost", cost)
        with self._locked():
            nows = [lim._now() for lim in self.limiters]
            pending = [lim._check(key, cost, now) for lim, now in zip(self.limiters, nows)]
            if any(p is None for p in pending):
                return False
            for lim, now, p in zip(self.limiters, nows, pending):
                lim._commit(key, cost, now, p)
            return True

    def retry_after(self, key, cost=1):
        cost = positive("cost", cost)
        with self._locked():
            wait = max(lim._wait(key, cost, lim._now()) for lim in self.limiters)
        return wait if wait == math.inf else float(wait)
