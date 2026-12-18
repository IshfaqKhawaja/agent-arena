import unittest

from throttle import ManualClock, SlidingWindowLog, TokenBucket


class Limiters(unittest.TestCase):
    def test_window_limits_per_key(self):
        clock = ManualClock()
        lim = SlidingWindowLog(limit=2, window=10, clock=clock)
        self.assertEqual([lim.allow("a"), lim.allow("a"), lim.allow("a"), lim.allow("b")], [True, True, False, True])

    def test_bucket_refills(self):
        clock = ManualClock()
        bucket = TokenBucket(capacity=2, refill_rate=1, clock=clock)
        self.assertEqual([bucket.allow("a"), bucket.allow("a"), bucket.allow("a")], [True, True, False])
        clock.advance(1)
        self.assertTrue(bucket.allow("a"))


if __name__ == "__main__":
    unittest.main()
