"""AllOf: a request must pass several limiters at once (for example per-user and global)."""


class AllOf:
    def __init__(self, *limiters):
        self.limiters = limiters

    def allow(self, key, cost=1):
        return all(lim.allow(key, cost) for lim in self.limiters)

    def retry_after(self, key, cost=1):
        return max(lim.retry_after(key, cost) for lim in self.limiters)
