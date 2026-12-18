import math
import unittest

from bench_hidden.helpers import Clock
from throttle import AllOf, SlidingWindowLog, TokenBucket


class AllOfTests(unittest.TestCase):
    def test_consumes_from_all_or_none(self):
        clock = Clock()
        user = TokenBucket(2, 1, clock=clock)
        glob = SlidingWindowLog(3, 10, clock=clock)
        both = AllOf(user, glob)
        self.assertEqual([both.allow("u"), both.allow("u"), both.allow("u")], [True, True, False])
        self.assertTrue(glob.allow("u"))  # the denied AllOf call took nothing from glob
        self.assertFalse(glob.allow("u"))
        clock.t = 5
        self.assertFalse(both.allow("u"))  # glob is full now; user must keep its refilled tokens
        self.assertTrue(user.allow("u", 2))

    def test_retry_after_is_the_largest(self):
        clock = Clock()
        user = TokenBucket(2, 0.5, clock=clock)
        glob = SlidingWindowLog(2, 10, clock=clock)
        both = AllOf(glob, user)
        self.assertEqual(both.retry_after("u", 2), 0.0)
        self.assertTrue(both.allow("u", 2))
        clock.t = 1
        self.assertEqual(both.retry_after("u"), 9.0)
        self.assertEqual(both.retry_after("u", 2.5), math.inf)
        self.assertEqual(user.tracked_keys(), {"u"})

    def test_each_member_reads_its_clock_once(self):
        c1, c2 = Clock(), Clock()
        a = SlidingWindowLog(5, 10, clock=c1, idle_ttl=4)
        b = TokenBucket(5, 1, clock=c2)
        both = AllOf(a, b)
        both.allow("k")
        both.allow("k", 50)
        both.retry_after("k")
        self.assertEqual((c1.reads, c2.reads), (3, 3))
        c1.t = 4
        self.assertFalse(AllOf(a).allow("k", 50))
        self.assertEqual(a.tracked_keys(), set())

    def test_validation(self):
        a = SlidingWindowLog(5, 10, clock=Clock())
        for make in [lambda: AllOf(), lambda: AllOf(a, a), lambda: AllOf(a, "limiter"), lambda: AllOf(a, AllOf(a))]:
            with self.assertRaises(ValueError):
                make()
        for cost in [0, True, math.nan]:
            with self.assertRaises(ValueError):
                AllOf(a).allow("k", cost)
