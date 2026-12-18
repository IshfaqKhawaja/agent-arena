import unittest
from decimal import Decimal

from numfmt import NumberPattern, PatternError, format_number


class Basics(unittest.TestCase):
    def test_grouping_and_fraction(self):
        self.assertEqual(format_number(1234.5, "#,##0.00"), "1,234.50")
        self.assertEqual(format_number(1234567, "#,##0"), "1,234,567")
        self.assertEqual(format_number(0, "#,##0.00"), "0.00")

    def test_optional_fraction_digits(self):
        self.assertEqual(format_number(3.14159, "0.###"), "3.142")
        self.assertEqual(format_number(2, "0.###"), "2")

    def test_prefix_suffix_and_percent(self):
        self.assertEqual(format_number(1234.5, "$#,##0.00"), "$1,234.50")
        self.assertEqual(format_number(0.25, "0%"), "25%")

    def test_negative_without_negative_subpattern(self):
        self.assertEqual(format_number(-1234, "#,##0"), "-1,234")

    def test_int_and_decimal(self):
        self.assertEqual(format_number(42, "0.0"), "42.0")
        self.assertEqual(format_number(Decimal("7.25"), "0.0"), "7.2")

    def test_compiled_pattern(self):
        p = NumberPattern("#,##0.0")
        self.assertEqual([p.format(v) for v in (1, 1000, 12.34)], ["1.0", "1,000.0", "12.3"])

    def test_missing_number_part(self):
        with self.assertRaises(PatternError):
            NumberPattern("abc")


if __name__ == "__main__":
    unittest.main()
