import unittest
from datetime import date, datetime

from isodur import Duration, add, parse_duration, parse_interval, subtract


class Durations(unittest.TestCase):
    def test_parse_and_format(self):
        d = parse_duration("P1Y2M3DT4H5M6S")
        self.assertEqual((d.years, d.months, d.days, d.hours, d.minutes, d.seconds), (1, 2, 3, 4, 5, 6))
        self.assertFalse(d.negative)
        self.assertEqual(str(d), "P1Y2M3DT4H5M6S")
        self.assertEqual(str(parse_duration("-PT30M")), "-PT30M")
        self.assertEqual(str(Duration(days=2, hours=3)), "P2DT3H")

    def test_invalid(self):
        for bad in ("", "1D", "P1X"):
            with self.assertRaises(ValueError, msg=bad):
                parse_duration(bad)


class Adding(unittest.TestCase):
    def test_add_to_datetime(self):
        self.assertEqual(add(datetime(2026, 5, 4, 9), parse_duration("P1DT2H")), datetime(2026, 5, 5, 11))
        self.assertEqual(add(datetime(2026, 5, 4, 9), parse_duration("P1Y2M")), datetime(2027, 7, 4, 9))

    def test_add_to_date(self):
        self.assertEqual(add(date(2026, 5, 4), parse_duration("P10D")), date(2026, 5, 14))

    def test_subtract(self):
        self.assertEqual(subtract(datetime(2026, 5, 4, 9), parse_duration("PT10H")), datetime(2026, 5, 3, 23))


class Intervals(unittest.TestCase):
    def test_start_end(self):
        iv = parse_interval("2026-05-04T09:00:00/2026-05-04T17:30:00")
        self.assertEqual((iv.start, iv.end), (datetime(2026, 5, 4, 9), datetime(2026, 5, 4, 17, 30)))


if __name__ == "__main__":
    unittest.main()
