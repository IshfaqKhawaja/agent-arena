import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D

from isodur import (Duration, IncomparableError, add, compare, parse_duration, parse_interval, parse_repeating,
                    subtract)

P = parse_duration


def comps(d):
    return (d.years, d.months, d.weeks, d.days, d.hours, d.minutes, d.seconds, d.negative)


class Values(unittest.TestCase):
    def test_r01_components_and_types(self):
        d = Duration(hours=36)
        self.assertEqual(comps(d), (0, 0, 0, 0, 36, 0, 0, False))
        self.assertIsInstance(d.hours, D)
        self.assertIsInstance(d.years, D)
        self.assertEqual(Duration(seconds=D("1.25")).seconds, D("1.25"))
        for bad in (1.5, True, "1", None):
            with self.assertRaises(TypeError, msg=repr(bad)):
                Duration(days=bad)
        for bad in (-1, D("-0.5"), D("NaN"), D("Infinity")):
            with self.assertRaises(ValueError, msg=repr(bad)):
                Duration(days=bad)

    def test_r02_fractions(self):
        for kw in ({"years": D("1.5")}, {"months": D("0.5")}, {"days": D("1.5"), "hours": 2}, {"weeks": D("0.5"), "seconds": 1},
                   {"hours": D("1.5"), "minutes": 0, "seconds": D("0.5")}):
            with self.assertRaises(ValueError, msg=repr(kw)):
                Duration(**kw)
        Duration(days=1, hours=D("2.5"))
        Duration(days=D("1.0"), hours=2)
        Duration(years=D("2.0"), months=1)
        Duration(hours=D("1.5"), minutes=0)
        Duration(weeks=D("1.5"))

    def test_r03_zero_is_never_negative(self):
        self.assertFalse(Duration(negative=True).negative)
        self.assertFalse(P("-P0D").negative)
        self.assertFalse(P("-PT0.000S").negative)
        self.assertTrue(Duration(days=1, negative=True).negative)


class Parsing(unittest.TestCase):
    def test_r04_syntax(self):
        self.assertEqual(comps(P("P1Y2M3DT4H5M6S")), (1, 2, 0, 3, 4, 5, 6, False))
        self.assertEqual(comps(P("P2M")), (0, 2, 0, 0, 0, 0, 0, False))
        self.assertEqual(comps(P("PT2M")), (0, 0, 0, 0, 0, 2, 0, False))
        self.assertEqual(comps(P("P1MT1M")), (0, 1, 0, 0, 0, 1, 0, False))
        self.assertEqual(comps(P("-P3W")), (0, 0, 3, 0, 0, 0, 0, True))
        for bad in ("p1d", "P1d", "P1D ", " P1D", "P1D\n", "P1 D", "P1M2Y", "PT1S2M", "PT1H1H", "P1D1D", "P1H", "PT1D", "P1DT1H1D", "1D", "P1Y2W"):
            with self.assertRaises(ValueError, msg=repr(bad)):
                P(bad)
        with self.assertRaises(TypeError):
            P(5)

    def test_r05_required_parts_and_weeks(self):
        for bad in ("P", "PT", "-P", "+P", "P1DT", "P1W2D", "P1WT1H", "P1Y1W", ""):
            with self.assertRaises(ValueError, msg=repr(bad)):
                P(bad)

    def test_r06_numbers(self):
        self.assertEqual(P("P01D").days, 1)
        self.assertEqual(P("PT000.500S").seconds, D("0.5"))
        for bad in ("P.5D", "P1.D", "P1,D", "P-1D", "P+1D", "P\u0661D", "P1.2.3D", "P1e3D", "P1_000D", "PT1:30H"):
            with self.assertRaises(ValueError, msg=repr(bad)):
                P(bad)

    def test_r07_fraction_placement(self):
        self.assertEqual(P("P1DT2.5H").hours, D("2.5"))
        self.assertEqual(P("PT1.5M").minutes, D("1.5"))
        self.assertEqual(P("P1.5W").weeks, D("1.5"))
        self.assertEqual(P("P1Y2M3.5D").days, D("3.5"))
        for bad in ("P1.5DT2H", "PT1.0H2M", "P1.5Y", "P0.5M", "P1Y1.5M", "P1,5Y", "PT1.5H1.5M"):
            with self.assertRaises(ValueError, msg=repr(bad)):
                P(bad)

    def test_r08_values_as_written(self):
        self.assertEqual(comps(P("PT36H")), (0, 0, 0, 0, 36, 0, 0, False))
        self.assertEqual(P("P1,50D").days, D("1.5"))
        self.assertEqual(comps(P("+P1D")), (0, 0, 0, 1, 0, 0, 0, False))
        self.assertEqual(comps(P("-P1Y")), (1, 0, 0, 0, 0, 0, 0, True))
        self.assertEqual(P("P123456789012345678901234567890D").days, D("123456789012345678901234567890"))


class Canonical(unittest.TestCase):
    def test_r09_layout(self):
        self.assertEqual(str(P("P1Y2M3DT4H5M6S")), "P1Y2M3DT4H5M6S")
        self.assertEqual(str(P("P0Y1M0DT0H")), "P1M")
        self.assertEqual(str(P("P1DT0S")), "P1D")
        self.assertEqual(str(P("PT0H0M1S")), "PT1S")
        self.assertEqual(str(P("P0D")), "PT0S")
        self.assertEqual(str(Duration()), "PT0S")
        self.assertEqual(str(P("-PT5M")), "-PT5M")
        self.assertEqual(P("P1D").isoformat(), "P1D")

    def test_r10_weeks(self):
        self.assertEqual(str(Duration(weeks=1, days=2)), "P9D")
        self.assertEqual(str(Duration(weeks=1, hours=2)), "P7DT2H")
        self.assertEqual(str(Duration(weeks=2)), "P2W")
        self.assertEqual(str(Duration(years=1, weeks=1, negative=True)), "-P1Y7D")
        self.assertEqual(str(P("P1.5W")), "P1.5W")

    def test_r11_numbers(self):
        self.assertEqual(str(P("P1.50D")), "P1.5D")
        self.assertEqual(str(P("PT0,5S")), "PT0.5S")
        self.assertEqual(str(P("P1.0D")), "P1D")
        self.assertEqual(str(P("P007D")), "P7D")
        self.assertEqual(str(Duration(seconds=D("1E+2"))), "PT100S")
        self.assertEqual(str(Duration(seconds=D("1E-7"))), "PT0.0000001S")
        self.assertEqual(str(P("P123456789012345678901234567890.25D")), "P123456789012345678901234567890.25D")
        self.assertEqual(str(Duration(days=D("2.000"), hours=D("0.0"))), "P2D")


class Normalization(unittest.TestCase):
    def test_r12_normalized(self):
        cases = {"P14M": "P1Y2M", "PT36H": "P1DT12H", "P2W": "P14D", "PT0.5H": "PT30M", "P1.5D": "P1DT12H", "-PT90M": "-PT1H30M",
                 "PT3601.5S": "PT1H1.5S", "P400D": "P400D", "P1Y13M": "P2Y1M", "P0.1W": "PT16H48M", "PT86400S": "P1D",
                 "-P0.5D": "-PT12H", "P1M45D": "P1M45D", "P0D": "PT0S", "PT59.9999999S": "PT59.9999999S"}
        for text, want in cases.items():
            self.assertEqual(str(P(text).normalized()), want, text)
        n = P("PT36H").normalized()
        self.assertEqual(comps(n), (0, 0, 0, 1, 12, 0, 0, False))
        self.assertEqual(str(P("PT36H")), "PT36H")

    def test_r13_equality(self):
        self.assertEqual(P("PT24H"), P("P1D"))
        self.assertEqual(P("P1Y"), P("P12M"))
        self.assertEqual(P("PT60M"), P("PT1H"))
        self.assertEqual(P("P1W"), P("P7D"))
        self.assertEqual(P("P1.50D"), P("P1DT12H"))
        self.assertNotEqual(P("P1M"), P("P30D"))
        self.assertNotEqual(P("P1D"), P("-P1D"))
        self.assertEqual(P("-P0D"), P("PT0S"))
        self.assertEqual(hash(P("PT60M")), hash(P("PT1H")))
        self.assertEqual(hash(P("P1.50D")), hash(P("PT36H")))
        self.assertEqual(len({P("P1W"), P("P7D"), P("PT168H")}), 1)
        self.assertNotEqual(P("P1D"), "P1D")
        self.assertFalse(P("P1D") == 1)

    def test_r14_negation_and_multiplication(self):
        self.assertEqual(str(-P("P1D")), "-P1D")
        self.assertEqual(str(-P("-PT36H")), "PT36H")
        self.assertFalse((-Duration()).negative)
        self.assertEqual(str(P("P1M15D") * 3), "P3M45D")
        self.assertEqual(str(3 * P("P1M15D")), "P3M45D")
        self.assertEqual(str(P("-PT1H") * -2), "PT2H")
        self.assertEqual(str(P("PT1H") * -2), "-PT2H")
        self.assertEqual(str(P("P1.5W") * 2), "P3W")
        z = P("P1D") * 0
        self.assertEqual(str(z), "PT0S")
        self.assertFalse(z.negative)
        self.assertFalse((P("-P1D") * 0).negative)
        for bad in (1.5, True, D(2), "2"):
            with self.assertRaises(TypeError, msg=repr(bad)):
                P("P1D") * bad


class Adding(unittest.TestCase):
    def test_r15_types(self):
        self.assertEqual(type(add(date(2026, 1, 1), P("P1D"))), date)
        self.assertEqual(type(add(datetime(2026, 1, 1), P("P1D"))), datetime)
        with self.assertRaises(ValueError):
            add(datetime(2026, 1, 1, tzinfo=timezone.utc), P("P1D"))
        for bad in ("2026-01-01", 5, None):
            with self.assertRaises(TypeError, msg=repr(bad)):
                add(bad, P("P1D"))
        with self.assertRaises(TypeError):
            add(date(2026, 1, 1), timedelta(days=1))

    def test_r16_order_and_clamping(self):
        self.assertEqual(add(date(2026, 1, 31), P("P1M")), date(2026, 2, 28))
        self.assertEqual(add(date(2024, 1, 31), P("P1M")), date(2024, 2, 29))
        self.assertEqual(add(add(date(2026, 1, 31), P("P1M")), P("P1M")), date(2026, 3, 28))
        self.assertEqual(add(date(2026, 1, 31), P("P2M")), date(2026, 3, 31))
        self.assertEqual(add(date(2024, 2, 29), P("P1Y")), date(2025, 2, 28))
        self.assertEqual(add(date(2026, 1, 31), P("P1M1D")), date(2026, 3, 1))
        self.assertEqual(add(datetime(2026, 1, 30, 23), P("P1MT2H")), datetime(2026, 3, 1, 1))
        self.assertEqual(add(datetime(2026, 1, 31, 12), P("P1Y1M")), datetime(2027, 2, 28, 12))
        self.assertEqual(add(date(2026, 11, 30), P("P3M")), date(2027, 2, 28))
        self.assertEqual(add(datetime(2026, 1, 1), P("P0.1W")), datetime(2026, 1, 1, 16, 48))
        self.assertEqual(add(datetime(2026, 1, 1), P("P1.5D")), datetime(2026, 1, 2, 12))
        self.assertEqual(add(datetime(2026, 1, 1), P("PT36H")), datetime(2026, 1, 2, 12))

    def test_r16_microsecond_rounding(self):
        t = datetime(2026, 1, 1)
        self.assertEqual(add(t, P("PT0.0000005S")), t)
        self.assertEqual(add(t, P("PT0.0000015S")), t + timedelta(microseconds=2))
        self.assertEqual(add(t, P("-PT0.0000025S")), t - timedelta(microseconds=2))
        self.assertEqual(add(t, P("PT0.0000025S")), t + timedelta(microseconds=2))
        self.assertEqual(add(t, P("PT0.00000250001S")), t + timedelta(microseconds=3))
        self.assertEqual(add(t, P("P0.0000000000173611D")), t + timedelta(microseconds=1))
        self.assertEqual(add(t, P("PT0.0000000001H")), t)

    def test_r17_subtract(self):
        self.assertEqual(subtract(date(2026, 3, 31), P("P1M1D")), date(2026, 2, 27))
        self.assertEqual(subtract(date(2026, 3, 31), P("P1M")), date(2026, 2, 28))
        self.assertEqual(subtract(date(2026, 3, 1), P("-P1M")), date(2026, 4, 1))
        self.assertEqual(add(date(2026, 3, 31), P("-P1M1D")), date(2026, 2, 27))
        self.assertEqual(subtract(datetime(2026, 3, 1, 1), P("P1MT2H")), datetime(2026, 1, 31, 23))

    def test_r18_dates_take_no_time(self):
        for text in ("PT24H", "P0.5D", "P1.5W", "PT1S", "P1DT0.000001S", "-PT1H"):
            with self.assertRaises(ValueError, msg=text):
                add(date(2026, 1, 1), P(text))
        self.assertEqual(add(date(2026, 1, 1), P("PT0S")), date(2026, 1, 1))
        self.assertEqual(add(date(2026, 1, 1), P("P1.0D")), date(2026, 1, 2))
        self.assertEqual(add(date(2026, 1, 1), P("P0.5W") * 2), date(2026, 1, 8))
        with self.assertRaises(ValueError):
            add(date(9999, 12, 31), P("P1DT1H"))
        with self.assertRaises(ValueError):
            subtract(date(1, 1, 1), P("P1Y0.5D"))

    def test_r19_overflow(self):
        for moment, text in [(date(9999, 12, 31), "P1D"), (date(9999, 12, 15), "P1M"), (date(1, 1, 15), "-P1M"),
                             (datetime(9999, 12, 31, 23), "PT2H"), (date(2026, 1, 1), "P8000Y"), (datetime(1, 1, 1), "-PT1S")]:
            with self.assertRaises(OverflowError, msg=f"{moment} {text}"):
                add(moment, P(text))


class Comparing(unittest.TestCase):
    def test_r20_compare(self):
        cases = [("P1M", "P27D", 1), ("P1M", "P32D", -1), ("P1Y", "P364D", 1), ("P1Y", "P367D", -1), ("PT24H", "P1D", 0),
                 ("P2M", "P63D", -1), ("P2M", "P58D", 1), ("PT0.0000001S", "PT0S", 1), ("P1Y", "P12M", 0),
                 ("-P1M", "-P27D", -1), ("P5M", "P1Y", -1), ("PT1H", "PT59M60S", 0), ("-P1D", "PT0S", -1)]
        for a, b, want in cases:
            self.assertEqual(compare(P(a), P(b)), want, f"{a} vs {b}")
        for a, b in [("P1M", "P30D"), ("P1Y", "P365D"), ("P2M", "P62D"), ("P2M", "P59D"), ("-P1M", "-P30D"), ("P1M", "P28D"), ("P1M", "P31D")]:
            with self.assertRaises(IncomparableError, msg=f"{a} vs {b}"):
                compare(P(a), P(b))
        self.assertTrue(issubclass(IncomparableError, ValueError))
        with self.assertRaises(TypeError):
            compare(P("P1D"), "P1D")


class Intervals(unittest.TestCase):
    def test_r21_forms(self):
        iv = parse_interval("2026-01-31/P1M")
        self.assertEqual((iv.start, iv.end, str(iv.duration)), (date(2026, 1, 31), date(2026, 2, 28), "P1M"))
        for bad in ("P1D/P2D", "2026-01-01", "2026-01-01/2026-01-02/2026-01-03", "/P1D", "2026-01-01/", "a/b"):
            with self.assertRaises(ValueError, msg=bad):
                parse_interval(bad)
        with self.assertRaises(TypeError):
            parse_interval(None)

    def test_r22_moments(self):
        iv = parse_interval("2026-01-01T10:00:00.5/PT0.25S")
        self.assertEqual((iv.start, iv.end), (datetime(2026, 1, 1, 10, 0, 0, 500000), datetime(2026, 1, 1, 10, 0, 0, 750000)))
        self.assertEqual(parse_interval("2026-01-01T10:00:00,000001/P1D").start, datetime(2026, 1, 1, 10, 0, 0, 1))
        self.assertEqual(parse_interval("2026-01-01T10:00/P1D").start, datetime(2026, 1, 1, 10, 0))
        self.assertEqual(type(parse_interval("2026-01-01/P1D").start), date)
        for bad in ("2026-01-01T10:00Z/P1D", "2026-01-01T10:00+01:00/P1D", "2026-02-30/P1D", "2026-01-01T24:00/P1D",
                    "2026-01-01T10:00:00.1234567/P1D", "2026-1-01/P1D", "20260101/P1D", "2026-01-01 10:00/P1D", "2026-W01-1/P1D",
                    "2026-001/P1D", "2026-01-01T10/P1D", "2026-01-01T10:00:00./P1D", "P1D/2026-13-01", "+2026-01-01/P1D"):
            with self.assertRaises(ValueError, msg=bad):
                parse_interval(bad)

    def test_r23_abbreviated_end(self):
        self.assertEqual(parse_interval("2026-02-10T09:00/17:30").end, datetime(2026, 2, 10, 17, 30))
        self.assertEqual(parse_interval("2026-02-10/15").end, date(2026, 2, 15))
        self.assertEqual(parse_interval("2026-02-10/03-01").end, date(2026, 3, 1))
        self.assertEqual(parse_interval("2026-01-31T22:00/02-01T06:00").end, datetime(2026, 2, 1, 6))
        self.assertEqual(parse_interval("2026-02-10T09:00:00.25/12T10:00:30,5").end, datetime(2026, 2, 12, 10, 0, 30, 500000))
        self.assertEqual(parse_interval("2026-02-10T09:00/2027-01-01T00:00").end, datetime(2027, 1, 1))
        for bad in ("2026-02-10/2026-02-15T10:00", "2026-02-10T09:00/2026-02-15", "2026-02-10/15T10:00", "2026-02-10T09:00/15",
                    "2026-02-10/02-30", "2026-02-10/5", "2026-02-10T09:00/9:30", "2026-02-10/2-15", "2026-02-10/31"):
            with self.assertRaises(ValueError, msg=bad):
                parse_interval(bad)

    def test_r24_start_end_duration(self):
        self.assertEqual(str(parse_interval("2026-02-10/03-01").duration), "P19D")
        self.assertEqual(str(parse_interval("2026-01-01T00:00/2026-02-01T12:00").duration), "P31DT12H")
        self.assertEqual(str(parse_interval("2026-01-01T00:00/2027-01-01T00:00:00.5").duration), "P365DT0.5S")
        self.assertEqual(str(parse_interval("2026-03-01/2026-03-01").duration), "PT0S")
        self.assertEqual(str(parse_interval("2026-02-10T09:00/17:30").duration), "PT8H30M")
        for bad in ("2026-02-10/09", "2026-02-10T09:00/08:59"):
            with self.assertRaises(ValueError, msg=bad):
                parse_interval(bad)

    def test_r25_with_duration(self):
        iv = parse_interval("P1M/2026-03-31")
        self.assertEqual((iv.start, iv.end), (date(2026, 2, 28), date(2026, 3, 31)))
        iv = parse_interval("2026-01-01T00:00/PT36H")
        self.assertEqual(iv.end, datetime(2026, 1, 2, 12))
        self.assertEqual(str(iv.duration), "PT36H")
        iv = parse_interval("PT36H/2026-01-03T00:00")
        self.assertEqual(iv.start, datetime(2026, 1, 1, 12))
        self.assertEqual(parse_interval("2026-01-01/-P0D").end, date(2026, 1, 1))
        self.assertEqual(parse_interval("2026-01-01/+P1D").end, date(2026, 1, 2))
        for bad in ("2026-01-01/-P1D", "-P1D/2026-01-01", "-P20000Y/2026-01-01", "2026-01-01/-P20000Y", "2026-01-01/PT1H", "PT1H/2026-01-01", "2026-01-01/P1DT"):
            with self.assertRaises(ValueError, msg=bad):
                parse_interval(bad)


class Repeating(unittest.TestCase):
    def test_r26_syntax(self):
        r = parse_repeating("R5/2026-01-01/P1D")
        self.assertEqual(r.recurrences, 5)
        self.assertEqual(r.interval.start, date(2026, 1, 1))
        self.assertIsNone(parse_repeating("R/2026-01-01/P1D").recurrences)
        self.assertEqual(parse_repeating("R007/2026-01-01/P1D").recurrences, 7)
        self.assertEqual(parse_repeating("R0/2026-01-01/P1D").starts(), [])
        for bad in ("R-1/2026-01-01/P1D", "R5", "5/2026-01-01/P1D", "r5/2026-01-01/P1D", "R5/P1D", "R5//2026-01-01/P1D",
                    "R 5/2026-01-01/P1D", "R1.5/2026-01-01/P1D", "R5/P1D/P1D"):
            with self.assertRaises(ValueError, msg=bad):
                parse_repeating(bad)
        with self.assertRaises(TypeError):
            parse_repeating(5)

    def test_r27_forward(self):
        self.assertEqual(parse_repeating("R4/2026-01-31/P1M").starts(),
                         [date(2026, 1, 31), date(2026, 2, 28), date(2026, 3, 31), date(2026, 4, 30)])
        self.assertEqual(parse_repeating("R3/2026-01-31/2026-02-02").starts(), [date(2026, 1, 31), date(2026, 2, 2), date(2026, 2, 4)])
        self.assertEqual(parse_repeating("R3/2026-01-01T09:00/10:30").starts(),
                         [datetime(2026, 1, 1, 9), datetime(2026, 1, 1, 10, 30), datetime(2026, 1, 1, 12)])
        self.assertEqual(parse_repeating("R3/2024-02-29/P1Y").starts(), [date(2024, 2, 29), date(2025, 2, 28), date(2026, 2, 28)])

    def test_r28_backward(self):
        self.assertEqual(parse_repeating("R3/P1M/2026-03-31").starts(), [date(2026, 2, 28), date(2026, 1, 31), date(2025, 12, 31)])
        self.assertEqual(parse_repeating("R2/PT1H/2026-01-01T00:30").starts(), [datetime(2025, 12, 31, 23, 30), datetime(2025, 12, 31, 22, 30)])

    def test_r29_limit(self):
        r = parse_repeating("R5/2026-01-01/P1D")
        self.assertEqual(len(r.starts(2)), 2)
        self.assertEqual(len(r.starts(9)), 5)
        self.assertEqual(r.starts(0), [])
        self.assertEqual(parse_repeating("R/2026-01-01/P1W").starts(3), [date(2026, 1, 1), date(2026, 1, 8), date(2026, 1, 15)])
        with self.assertRaises(ValueError):
            parse_repeating("R/2026-01-01/P1D").starts()
        with self.assertRaises(ValueError):
            r.starts(-1)
        for bad in (1.5, "2", True):
            with self.assertRaises(TypeError, msg=repr(bad)):
                r.starts(bad)


if __name__ == "__main__":
    unittest.main()
