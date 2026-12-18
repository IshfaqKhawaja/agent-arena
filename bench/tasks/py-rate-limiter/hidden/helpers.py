class Clock:
    """A test clock that counts how often it is read."""

    def __init__(self, t=0.0):
        self.t = t
        self.reads = 0

    def __call__(self):
        self.reads += 1
        return self.t
