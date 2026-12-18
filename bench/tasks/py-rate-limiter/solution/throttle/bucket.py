"""Token buckets: each key holds up to `capacity` tokens, refilled at `refill_rate` per second."""
import math

from throttle.common import KeyedLimiter, positive


class TokenBucket(KeyedLimiter):
    def __init__(self, capacity, refill_rate, clock=None, idle_ttl=None):
        self.capacity = positive("capacity", capacity)
        self.refill_rate = positive("refill_rate", refill_rate)
        super().__init__(clock, idle_ttl)

    def _available(self, key, now):
        state = self._state.get(key)
        if state is None:
            return self.capacity
        tokens, last = state
        return min(self.capacity, tokens + (now - last) * self.refill_rate)

    def _check(self, key, cost, now):
        if cost > self.capacity:
            return None
        available = self._available(key, now)
        return (available,) if available >= cost else None

    def _commit(self, key, cost, now, pending):
        self._touch(key, (pending[0] - cost, now), now)

    def _wait(self, key, cost, now):
        if cost > self.capacity:
            return math.inf
        available = self._available(key, now)
        if available >= cost:
            return 0
        return (cost - available) / self.refill_rate
