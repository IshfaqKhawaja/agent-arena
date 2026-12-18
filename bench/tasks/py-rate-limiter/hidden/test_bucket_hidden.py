import math
import unittest

from bench_hidden.helpers import Clock
from throttle import TokenBucket


class Bucket(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()

    def make(self, capacity, rate, **kw):
        return TokenBucket(capacity, rate, clock=self.clock, **kw)

    def test_starts_full(self):
        b = self.make(3, 1)
        self.assertEqual([b.allow("k") for _ in range(4)], [True, True, True, False])
        self.assertTrue(b.allow("other", 3))

    def test_continuous_refill(self):
        b = self.make(4, 2)
        self.assertTrue(b.allow("k", 4))
        self.clock.t = 0.25
        self.assertFalse(b.allow("k"))
        self.assertEqual(b.retry_after("k"), 0.25)
        self.clock.t = 0.5
        self.assertTrue(b.allow("k"))
        self.assertFalse(b.allow("k"))

    def test_refill_capped_at_capacity(self):
        b = self.make(2, 1)
        self.assertTrue(b.allow("k", 2))
        self.clock.t = 100
        self.assertTrue(b.allow("k", 2))
        self.assertFalse(b.allow("k", 1))
        self.assertEqual(b.retry_after("k", 2), 2.0)

    def test_denied_request_takes_nothing(self):
        b = self.make(3, 1)
        self.assertEqual([b.allow("k", 2), b.allow("k", 2), b.allow("k", 1)], [True, False, True])

    def test_cost_above_capacity(self):
        b = self.make(5, 1)
        self.assertFalse(b.allow("k", 5.5))
        self.assertEqual(b.retry_after("k", 6), math.inf)
        self.assertEqual(b.tracked_keys(), set())
        self.assertTrue(b.allow("k", 5))

    def test_retry_after_formula(self):
        b = self.make(10, 4)
        self.assertTrue(b.allow("k", 10))
        self.clock.t = 0.5
        self.assertEqual(b.retry_after("k", 5), 0.75)
        self.assertEqual(b.retry_after("k", 2), 0.0)
        self.assertTrue(b.allow("k", 1.5))
        self.assertEqual(b.retry_after("k", 1), 0.125)
        b = self.make(1, 0.5)
        self.assertEqual([b.allow("f", 0.75), b.allow("f", 0.25), b.allow("f", 0.125)], [True, True, False])
        self.assertEqual(b.retry_after("f", 0.125), 0.25)

    def test_exact_arithmetic(self):
        b = self.make(1, 0.1)
        self.assertTrue(b.allow("k"))
        self.clock.t = 0.3
        self.assertEqual(b.retry_after("k", 0.5), 4.7)
        self.clock.t = 0.7
        self.assertEqual(b.retry_after("k"), 9.299999999999999)
        b = self.make(1, 1)
        self.clock.t = 0
        self.assertEqual([b.allow("t", 0.1) for _ in range(10)], [True] * 9 + [False])
