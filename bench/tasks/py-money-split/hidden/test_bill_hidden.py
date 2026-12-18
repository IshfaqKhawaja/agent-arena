import unittest
from decimal import Decimal

from billsplit import split_bill

PEOPLE = ["alice", "bob", "carol"]


def col(out, field):
    return [out[p][field] for p in out]


def row(subtotal, tax, tip, due=None):
    total = subtotal + tax + tip
    return {"subtotal": subtotal, "tax": tax, "tip": tip, "total": total, "due": total if due is None else due}


class SplitBill(unittest.TestCase):
    def test_item_split_in_people_order(self):
        out = split_bill([("pizza", "10.00", ["bob", "carol", "alice"])], PEOPLE, "0", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [334, 333, 333])

    def test_empty_consumers_means_everyone(self):
        out = split_bill([("wine", "0.10", [])], PEOPLE, "0", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [4, 3, 3])
        out = split_bill([("x", "3.00", {})], ["zed", "amy"], "0", "0", "USD")
        self.assertEqual(list(out), ["zed", "amy"])
        self.assertEqual(out["zed"], row(150, 0, 0))

    def test_tax_rounds_half_to_even(self):
        self.assertEqual(split_bill([("a", "1.25", [])], ["solo"], "0.1", "0", "USD")["solo"]["tax"], 12)
        self.assertEqual(split_bill([("a", "1.35", [])], ["solo"], "0.1", "0", "USD")["solo"]["tax"], 14)
        out = split_bill([("refund", "-1.25", [])], ["solo"], "0.1", "0", "USD")
        self.assertEqual(out["solo"], row(-125, -12, 0))

    def test_tip_is_on_pre_tax_amount(self):
        out = split_bill([("a", "10.00", [])], ["solo"], "0.1", "0.2", "USD")
        self.assertEqual(out["solo"], row(1000, 100, 200))

    def test_tax_shared_by_subtotal(self):
        items = [("steak", "30.00", ["alice"]), ("salad", "10.00", ["bob"]), ("soup", "0.00", ["carol"])]
        out = split_bill(items, PEOPLE, "0.0825", "0.15", "USD")
        self.assertEqual(col(out, "tax"), [248, 82, 0])
        self.assertEqual(col(out, "tip"), [450, 150, 0])
        items = [("menu", "30.00", []), ("voucher", "-3.00", ["alice"])]
        out = split_bill(items, PEOPLE, "0.1", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [700, 1000, 1000])
        self.assertEqual(col(out, "tax"), [70, 100, 100])

    def test_other_exponents(self):
        out = split_bill([("ramen", "1001", [])], ["a", "b"], "0.1", "0", "JPY")
        self.assertEqual(col(out, "subtotal"), [501, 500])
        self.assertEqual(col(out, "tax"), [50, 50])
        out = split_bill([("tea", "1.234", ["a"]), ("cake", "0.001", ["b"])], ["a", "b"], "0", "0", "KWD")
        self.assertEqual(col(out, "subtotal"), [1234, 1])
        with self.assertRaises(ValueError):
            split_bill([("tea", "1.234", [])], ["a"], "0", "0", "USD")

    def test_refund_bill(self):
        out = split_bill([("refund", "-10.00", [])], PEOPLE, "0.1", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [-334, -333, -333])
        self.assertEqual(col(out, "tax"), [-34, -33, -33])
        self.assertEqual(col(out, "total"), [-368, -366, -366])

    def test_sign_rules(self):
        with self.assertRaises(ValueError):
            split_bill([("a", "10.00", ["alice"]), ("b", "-5.00", ["bob"])], PEOPLE, "0.1", "0", "USD")
        with self.assertRaises(ValueError):
            split_bill([("a", "5.00", ["alice"]), ("b", "-5.00", ["bob"])], PEOPLE, "0.1", "0", "USD")
        out = split_bill([("a", "5.00", ["alice"]), ("a back", "-5.00", ["alice"])], PEOPLE, "0.1", "0.2", "USD")
        self.assertEqual(list(out.values()), [row(0, 0, 0)] * 3)
        self.assertEqual(col(split_bill([], ["a"], "0.1", "0", "USD"), "total"), [0])

    def test_rates(self):
        out = split_bill([("a", "2.00", [])], ["a", "b"], Decimal("0.05"), 0, "USD")
        self.assertEqual(col(out, "tax"), [5, 5])
        for rate in [0.1, "abc", "-0.1", "NaN", True]:
            with self.assertRaises(ValueError, msg=repr(rate)):
                split_bill([("a", "1.00", [])], ["a"], rate, "0", "USD")
            with self.assertRaises(ValueError, msg=repr(rate)):
                split_bill([("a", "1.00", [])], ["a"], {"standard": rate}, "0", "USD")

    def test_bad_people(self):
        for consumers in [["dave"], ["bob", "bob"], {"dave": 1}, {"bob": 0}]:
            with self.assertRaises(ValueError, msg=repr(consumers)):
                split_bill([("a", "1.00", consumers)], PEOPLE, "0", "0", "USD")
        with self.assertRaises(ValueError):
            split_bill([("a", "1.00", [])], ["bob", "bob"], "0", "0", "USD")
        with self.assertRaises(ValueError):
            split_bill([("a", "1.00", [])], ["a"], "0", "0", "CAD")

    def test_weighted_consumers(self):
        out = split_bill([("wine", "10.00", {"carol": 1, "alice": 2})], PEOPLE, "0", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [667, 0, 333])
        out = split_bill([("cake", "0.02", {"carol": 3, "bob": 1, "alice": 0})], PEOPLE, "0", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [0, 0, 2])
        out = split_bill([("cake", "0.02", {"carol": Decimal("1.5"), "alice": Decimal("1.5")})], PEOPLE, "0", "0", "USD")
        self.assertEqual(col(out, "subtotal"), [1, 0, 1])

    def test_tax_per_category_is_rounded_per_category(self):
        rates = {"food": "0.1", "drink": "0.1"}
        out = split_bill([("a", "1.25", [], "food"), ("b", "1.25", [], "drink")], ["solo"], rates, "0", "USD")
        self.assertEqual(out["solo"], row(250, 24, 0))
        out = split_bill([("a", "1.25", []), ("b", "1.25", [])], ["solo"], "0.1", "0", "USD")
        self.assertEqual(out["solo"]["tax"], 25)
        out = split_bill([("a", "1.25", [], "food"), ("b", "1.25", [], "drink")], ["solo"], "0.1", "0", "USD")
        self.assertEqual(out["solo"]["tax"], 25)

    def test_category_tax_shared_within_category(self):
        items = [("steak", "30.00", ["alice"], "food"), ("beer", "8.00", ["bob", "alice"], "alcohol"), ("bread", "1.00", ["carol"])]
        out = split_bill(items, PEOPLE, {"food": "0.07", "alcohol": "0.2", "standard": "0.05"}, "0.1", "USD")
        self.assertEqual(list(out.values()), [row(3400, 290, 340), row(400, 80, 40), row(100, 5, 10)])
        self.assertEqual(sum(col(out, "total")), 3900 + 210 + 160 + 5 + 390)

    def test_category_errors(self):
        with self.assertRaises(ValueError):
            split_bill([("a", "1.00", [], "food")], ["a"], {"drink": "0.1"}, "0", "USD")
        with self.assertRaises(ValueError):
            split_bill([("a", "1.00", [])], ["a"], {"food": "0.1"}, "0", "USD")
        items = [("steak", "10.00", ["alice"], "food"), ("voucher", "-2.00", ["bob"], "food"), ("wine", "9.00", ["bob"], "drink")]
        with self.assertRaises(ValueError):
            split_bill(items, PEOPLE, {"food": "0.1", "drink": "0.1"}, "0", "USD")

    def test_cash_rounding_chf(self):
        out = split_bill([("fondue", "10.01", [])], PEOPLE, "0", "0", "CHF", cash=True)
        self.assertEqual(list(out.values()), [row(334, 0, 0, 335), row(334, 0, 0, 335), row(333, 0, 0, 330)])

    def test_cash_rounding_half_even_in_increments(self):
        out = split_bill([("sill", "1.50", [])], ["a", "b"], "0", "0", "SEK", cash=True)
        self.assertEqual(col(out, "due"), [100, 100])
        out = split_bill([("sill", "2.50", [])], ["a", "b"], "0", "0", "SEK", cash=True)
        self.assertEqual(col(out, "due"), [100, 100])
        out = split_bill([("sill", "-2.50", [])], ["a", "b"], "0", "0", "SEK", cash=True)
        self.assertEqual(col(out, "due"), [-100, -100])
        out = split_bill([("sill", "3.49", ["b"]), ("kaffe", "1.00", ["a"])], ["a", "b"], "0.12", "0", "SEK", cash=True)
        self.assertEqual(list(out.values()), [row(100, 12, 0, 100), row(349, 42, 0, 400)])

    def test_cash_without_increment_and_default(self):
        out = split_bill([("x", "1.01", [])], ["a", "b"], "0", "0", "USD", cash=True)
        self.assertEqual(col(out, "due"), [51, 50])
        out = split_bill([("fondue", "10.01", [])], PEOPLE, "0", "0", "CHF")
        self.assertEqual(col(out, "due"), [334, 334, 333])
