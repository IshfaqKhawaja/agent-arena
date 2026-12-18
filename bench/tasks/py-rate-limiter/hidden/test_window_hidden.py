import math
import unittest

from bench_hidden.helpers import Clock
from throttle import SlidingWindowLog


def at(clock, t):
    clock.t = t
    return clock


class SlidingWindow(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()

    def make(self, limit, window, **kw):
        return SlidingWindowLog(limit, window, clock=self.clock, **kw)

    def test_entry_expires_exactly_at_window(self):
        lim = self.make(1, 10)
        self.assertTrue(lim.allow("k"))
        at(self.clock, 9.5)
        self.assertFalse(lim.allow("k"))
        at(self.clock, 10)
        self.assertTrue(lim.allow("k"))

    def test_window_slides_and_denials_are_not_logged(self):
        lim = self.make(2, 10)
        got = []
        for t in [0, 5, 9, 10, 12, 15]:
            at(self.clock, t)
            got.append(lim.allow("k"))
        self.assertEqual(got, [True, True, False, True, False, True])
        lim = self.make(1, 10)
        at(self.clock, 0)
        self.assertTrue(lim.allow("d"))
        at(self.clock, 5)
        self.assertFalse(lim.allow("d"))
        at(self.clock, 10)
        self.assertTrue(lim.allow("d"))

    def test_costs(self):
        lim = self.make(5, 10)
        self.assertEqual([lim.allow("k", 3), lim.allow("k", 3), lim.allow("k", 2), lim.allow("k", 1)], [True, False, True, False])
        lim = self.make(1, 10)
        self.assertEqual([lim.allow("f", 0.5), lim.allow("f", 0.25), lim.allow("f", 0.25), lim.allow("f", 0.25)], [True, True, True, False])

    def test_cost_above_limit(self):
        lim = self.make(5, 10)
        self.assertFalse(lim.allow("k", 6))
        self.assertEqual(lim.retry_after("k", 6), math.inf)
        self.assertEqual(lim.retry_after("k", 5.5), math.inf)
        self.assertTrue(lim.allow("k", 5))
        self.assertEqual(lim.tracked_keys(), {"k"})

    def test_retry_after_walks_oldest_first(self):
        lim = self.make(6, 10)
        for t, cost in [(0, 3), (1, 2), (2, 1)]:
            at(self.clock, t)
            self.assertTrue(lim.allow("k", cost))
        at(self.clock, 5)
        self.assertEqual(lim.retry_after("k", 4), 6.0)
        self.assertEqual(lim.retry_after("k", 1), 5.0)
        self.assertEqual(lim.retry_after("k", 6), 7.0)
        at(self.clock, 10.5)
        self.assertEqual(lim.retry_after("k", 3), 0.0)
        self.assertEqual(lim.retry_after("k", 4), 0.5)
        self.assertEqual(lim.retry_after("k", 6), 1.5)
        lim = self.make(2, 10)
        at(self.clock, 20)
        self.assertTrue(lim.allow("same"))
        self.assertTrue(lim.allow("same"))
        at(self.clock, 23)
        self.assertEqual(lim.retry_after("same", 1), 7.0)
        self.assertEqual(lim.retry_after("same", 2), 7.0)

    def test_retry_after_changes_nothing(self):
        lim = self.make(3, 10)
        r = lim.retry_after("nobody")
        self.assertEqual(r, 0.0)
        self.assertIsInstance(r, float)
        self.assertEqual(lim.tracked_keys(), set())
        self.assertTrue(lim.allow("k", 2))
        self.assertEqual(lim.retry_after("k", 1), 0.0)
        self.assertEqual(lim.retry_after("k", 2), 10.0)
        self.assertTrue(lim.allow("k", 1))
        self.assertFalse(lim.allow("k", 1))

    def test_exact_arithmetic(self):
        lim = self.make(1, 10)
        self.assertEqual([lim.allow("tenths", 0.1) for _ in range(10)], [True] * 9 + [False])
        lim = self.make(1, 1.1)
        at(self.clock, 0.2)
        self.assertTrue(lim.allow("k"))
        at(self.clock, 1.3)
        self.assertFalse(lim.allow("k"))
        lim = self.make(1, 0.3)
        at(self.clock, 0.1)
        self.assertTrue(lim.allow("r"))
        at(self.clock, 0.2)
        self.assertEqual(lim.retry_after("r"), 0.19999999999999998)
