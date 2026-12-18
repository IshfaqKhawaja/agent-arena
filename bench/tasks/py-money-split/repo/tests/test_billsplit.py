import unittest

from billsplit import allocate, split_bill, to_minor


class BillSplit(unittest.TestCase):
    def test_allocate_even_three_ways(self):
        self.assertEqual(allocate(100, [1, 1, 1]), [34, 33, 33])

    def test_to_minor_usd(self):
        self.assertEqual(to_minor("12.50", "USD"), 1250)

    def test_split_two_people(self):
        out = split_bill([("pasta", "20.00", [])], ["ana", "ben"], "0.1", "0", "USD")
        self.assertEqual(out["ana"], {"subtotal": 1000, "tax": 100, "tip": 0, "total": 1100, "due": 1100})
        self.assertEqual(out["ben"], {"subtotal": 1000, "tax": 100, "tip": 0, "total": 1100, "due": 1100})


if __name__ == "__main__":
    unittest.main()
