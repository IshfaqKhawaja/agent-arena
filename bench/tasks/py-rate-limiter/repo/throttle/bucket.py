"""Token buckets: each key holds up to `capacity` tokens, refilled at `refill_rate` per second."""


class TokenBucket:
    def __init__(self, capacity, refill_rate, clock=None, idle_ttl=None):
        raise NotImplementedError

    def allow(self, key, cost=1):
        raise NotImplementedError

    def retry_after(self, key, cost=1):
        raise NotImplementedError
