import unittest
from decimal import Decimal

from billsplit import allocate


class Allocate(unittest.TestCase):
    def test_largest_remainder(self):
        self.assertEqual(allocate(100, [1, 1, 1]), [34, 33, 33])
        self.assertEqual(allocate(5, [1, 2]), [2, 3])

    def test_negative_is_symmetric(self):
        self.assertEqual(allocate(-100, [1, 1, 1]), [-34, -33, -33])
        self.assertEqual(allocate(-5, [1, 2]), [-2, -3])
        self.assertEqual(allocate(-7, [3, 1, 3]), [-3, -1, -3])

    def test_tie_break(self):
        self.assertEqual(allocate(2, [1, 3]), [0, 2])
        self.assertEqual(allocate(-2, [1, 3]), [0, -2])
        self.assertEqual(allocate(2, [1, 1, 1]), [1, 1, 0])
        self.assertEqual(allocate(7, [0, 1, 0, 1]), [0, 4, 0, 3])

    def test_zero_ratio_gets_nothing(self):
        self.assertEqual(allocate(10, [0, 3, 0]), [0, 10, 0])
        self.assertEqual(allocate(1, [0, 1, 1]), [0, 1, 0])

    def test_large_amounts_exact(self):
        self.assertEqual(allocate(10**18 + 1, [1, 1]), [5 * 10**17 + 1, 5 * 10**17])
        self.assertEqual(allocate(10**20, [1, 2]), [33333333333333333333, 66666666666666666667])

    def test_decimal_ratios(self):
        self.assertEqual(allocate(10, [Decimal("1.5"), Decimal("0.5")]), [8, 2])
        self.assertEqual(allocate(100, [Decimal("0.1"), Decimal("0.2")]), [33, 67])

    def test_shares_always_sum(self):
        for amount in [1, 7, 99, 1000, -1, -998, 123457]:
            for ratios in [[1], [1, 1], [3, 7, 11], [0, 5, 5, 1], [2, 2, 2, 2, 2, 2, 2]]:
                out = allocate(amount, ratios)
                self.assertEqual(sum(out), amount)
                self.assertTrue(all(isinstance(x, int) for x in out))
        self.assertEqual(allocate(0, [1, 2]), [0, 0])
        ratios = [3, 1, 2]
        allocate(10, ratios)
        self.assertEqual(ratios, [3, 1, 2])

    def test_bad_input(self):
        for ratios in [[], [1.5, 1], [True, 1], [-1, 2], [0, 0], [Decimal("NaN"), 1], ["1", 2]]:
            with self.assertRaises(ValueError, msg=repr(ratios)):
                allocate(10, ratios)
        for amount in [10.0, True, "10"]:
            with self.assertRaises(ValueError, msg=repr(amount)):
                allocate(amount, [1, 1])
