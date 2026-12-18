import unittest

from billsplit import format_minor, to_minor


class Currency(unittest.TestCase):
    def test_whole_minor_units_only(self):
        self.assertEqual(to_minor("12.500", "USD"), 1250)
        self.assertEqual(to_minor("1.0", "JPY"), 1)
        with self.assertRaises(ValueError):
            to_minor("12.505", "USD")
        with self.assertRaises(ValueError):
            to_minor("1.5", "JPY")

    def test_other_exponents(self):
        self.assertEqual(to_minor("1500", "JPY"), 1500)
        self.assertEqual(to_minor("-3", "KWD"), -3000)
        self.assertEqual(to_minor("0.001", "KWD"), 1)
        self.assertEqual(to_minor("1.234", "BHD"), 1234)

    def test_no_float_drift(self):
        self.assertEqual(to_minor("0.29", "USD"), 29)
        self.assertEqual(to_minor("1.15", "USD"), 115)
        self.assertEqual(to_minor("-0.05", "USD"), -5)
        self.assertEqual(to_minor("-0", "USD"), 0)
        self.assertEqual(to_minor("12345678901234567.89", "USD"), 1234567890123456789)

    def test_bad_input(self):
        for text in ["+1", " 1", "1 ", "1e3", "1,000", ".5", "5.", "", "-", "1.2.3", "abc", "--1", 1.5, 150, None]:
            with self.assertRaises(ValueError, msg=repr(text)):
                to_minor(text, "USD")
        with self.assertRaises(ValueError):
            to_minor("1.00", "XXX")
        with self.assertRaises(ValueError):
            to_minor("1.00", "usd")

    def test_format_minor(self):
        self.assertEqual(format_minor(-5, "USD"), "-0.05")
        self.assertEqual(format_minor(1234, "JPY"), "1234")
        self.assertEqual(format_minor(1, "KWD"), "0.001")
        self.assertEqual(format_minor(0, "USD"), "0.00")
        self.assertEqual(format_minor(-123456, "KWD"), "-123.456")
        self.assertEqual(format_minor(1234567890123456789, "USD"), "12345678901234567.89")
        for value in [1.0, True, "5"]:
            with self.assertRaises(ValueError, msg=repr(value)):
                format_minor(value, "USD")
        with self.assertRaises(ValueError):
            format_minor(5, "usd")
