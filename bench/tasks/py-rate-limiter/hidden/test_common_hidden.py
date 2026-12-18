import math
import unittest

from bench_hidden.helpers import Clock
from throttle import SlidingWindowLog, TokenBucket


def both(clock, **kw):
    return [SlidingWindowLog(4, 10, clock=clock, **kw), TokenBucket(4, 0.0625, clock=clock, **kw)]


class Common(unittest.TestCase):
    def test_idle_keys_dropped(self):
        for lim in both(clock := Clock(), idle_ttl=5):
            clock.t = 0
            lim.allow("a")
            clock.t = 3
            lim.allow("b")
            clock.t = 4.5
            self.assertEqual(lim.tracked_keys(), {"a", "b"}, type(lim).__name__)
            clock.t = 5
            self.assertEqual(lim.tracked_keys(), {"b"}, type(lim).__name__)
            clock.t = 8
            self.assertEqual(lim.tracked_keys(), set(), type(lim).__name__)

    def test_cleanup_happens_before_the_decision(self):
        clock = Clock()
        win = SlidingWindowLog(1, 10, clock=clock, idle_ttl=5)
        bucket = TokenBucket(2, 0.0625, clock=clock, idle_ttl=5)
        self.assertTrue(win.allow("k"))
        self.assertTrue(bucket.allow("k", 2))
        clock.t = 6
        self.assertEqual(win.retry_after("k"), 0.0)
        self.assertTrue(win.allow("k"))
        self.assertTrue(bucket.allow("k", 2))

    def test_only_accepted_requests_count_as_activity(self):
        clock = Clock()
        win = SlidingWindowLog(1, 10, clock=clock, idle_ttl=5)
        bucket = TokenBucket(1, 0.0625, clock=clock, idle_ttl=5)
        for lim in (win, bucket):
            self.assertTrue(lim.allow("k"))
        clock.t = 4
        for lim in (win, bucket):
            self.assertFalse(lim.allow("k"))
            lim.retry_after("k")
            self.assertFalse(lim.allow("never-accepted", 2))
        clock.t = 5
        for lim in (win, bucket):
            self.assertEqual(lim.tracked_keys(), set(), type(lim).__name__)

    def test_clock_never_goes_backwards(self):
        clock = Clock(10)
        bucket = TokenBucket(1, 1, clock=clock)
        win = SlidingWindowLog(1, 10, clock=clock)
        self.assertTrue(bucket.allow("k"))
        self.assertTrue(win.allow("k"))
        clock.t = 5
        self.assertFalse(bucket.allow("k"))
        self.assertEqual(bucket.retry_after("k"), 1.0)
        self.assertEqual(win.retry_after("k"), 10.0)
        clock.t = 10.5
        self.assertEqual(bucket.retry_after("k"), 0.5)
        self.assertEqual(win.retry_after("k"), 9.5)

    def test_clock_read_once_per_call(self):
        for lim in both(clock := Clock(), idle_ttl=5):
            clock.reads = 0
            lim.allow("k")
            lim.allow("k", 100)
            lim.retry_after("k")
            lim.retry_after("k", 100)
            lim.tracked_keys()
            self.assertEqual(clock.reads, 5, type(lim).__name__)

    def test_invalid_arguments(self):
        for lim in both(Clock()):
            for cost in [0, -1, True, math.nan, math.inf, "1", None]:
                with self.assertRaises(ValueError, msg=f"{type(lim).__name__} {cost!r}"):
                    lim.allow("k", cost)
                with self.assertRaises(ValueError, msg=f"{type(lim).__name__} {cost!r}"):
                    lim.retry_after("k", cost)
        bad = [
            lambda: SlidingWindowLog(0, 10), lambda: SlidingWindowLog(5, -1), lambda: SlidingWindowLog(True, 10),
            lambda: SlidingWindowLog(5, 10, idle_ttl=0), lambda: TokenBucket(0, 1), lambda: TokenBucket(5, 0),
            lambda: TokenBucket(5, math.inf), lambda: TokenBucket(5, 1, idle_ttl=-2), lambda: TokenBucket("5", 1),
        ]
        for make in bad:
            with self.assertRaises(ValueError):
                make()
