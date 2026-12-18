import unittest
from decimal import Decimal as D

from numfmt import NumberPattern, PatternError, format_number

INF = float("inf")


def f(value, pattern):
    return format_number(value, pattern)


class Values(unittest.TestCase):
    def test_r01_types(self):
        self.assertEqual(f(0.1, "0.0###################"), "0.1")
        self.assertEqual(f(2.675, "0.00"), "2.68")
        self.assertEqual(f(1e16, "0"), "10000000000000000")
        self.assertEqual(f(1e-7, "0.0########"), "0.0000001")
        self.assertEqual(f(D("2.50"), "0"), "2")
        self.assertEqual(f(7, "0.00"), "7.00")
        for bad in (True, False, "1", None, [1]):
            with self.assertRaises(TypeError, msg=repr(bad)):
                f(bad, "0")

    def test_r02_exact_and_half_even(self):
        self.assertEqual(f(D("123456789012345678901234567890.125"), "#,##0.00"), "123,456,789,012,345,678,901,234,567,890.12")
        self.assertEqual(f(D("1234567890123456789012345678901234567890"), "0"), "1234567890123456789012345678901234567890")
        self.assertEqual(f(D("0.000000000000000000000000000015"), "0.#############################"), "0.00000000000000000000000000002")
        self.assertEqual(f(D("12345678901234567890123456789.5"), "0%"), "1234567890123456789012345678950%")
        self.assertEqual([f(v, "0.00") for v in (0.125, 0.135, 0.145, 1.005)], ["0.12", "0.14", "0.14", "1.00"])
        self.assertEqual([f(v, "0") for v in (0.5, 1.5, 2.5, -2.5, -3.5)], ["0", "2", "2", "-2", "-4"])

    def test_r03_nan_and_infinity(self):
        for nan in (float("nan"), D("NaN"), D("sNaN"), D("-NaN")):
            self.assertEqual(f(nan, "*x$#,##0.00 USD;(0)"), "NaN")
        self.assertEqual(f(INF, "$#,##0.00"), "$\u221e")
        self.assertEqual(f(-INF, "$#,##0.00"), "-$\u221e")
        self.assertEqual(f(D("-Infinity"), "0.00;(0)"), "(\u221e)")
        self.assertEqual(f(INF, "0.00E0%"), "\u221e%")
        self.assertEqual(f(INF, "@@@"), "\u221e")
        self.assertEqual(f(-INF, "*x#,##0"), "xxx-\u221e")

    def test_r04_negative_zero(self):
        self.assertEqual(f(-0.0, "0"), "-0")
        self.assertEqual(f(D("-0.000"), "0.0"), "-0.0")
        self.assertEqual(f(-0.001, "0.00"), "-0.00")
        self.assertEqual(f(-0.001, "0.00;(0)"), "(0.00)")
        self.assertEqual(f(0.0, "0"), "0")
        self.assertEqual(f(D("0E-5"), "0.0"), "0.0")
        self.assertEqual(f(-0.0, "@@"), "-0.0")


class Reading(unittest.TestCase):
    def test_r05_quotes_and_escapes(self):
        self.assertEqual(f(5, "'#'0"), "#5")
        self.assertEqual(f(5, "0 'o''clock'"), "5 o'clock")
        self.assertEqual(f(5, "''0"), "'5")
        self.assertEqual(f(5, "0\\%"), "5%")
        self.assertEqual(f(0.5, "0'%'"), "0%")
        self.assertEqual(f(5, "\\\\0"), "\\5")
        self.assertEqual(f(5, "'a\\b'0"), "a\\b5")
        self.assertEqual(f(5, "'x;y'0"), "x;y5")
        self.assertEqual(f(5, "**###0"), "***5")
        self.assertEqual(f(5, "*;##0"), ";;5")
        self.assertEqual(f(5, "*'##0"), "''5")
        for bad, msg in [("'abc", "unterminated quote"), ("0 'x", "unterminated quote"), ("0\\", "dangling backslash"), ("0*", "dangling padding")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r06_subpatterns(self):
        self.assertEqual(f(-5, "0;(0)"), "(5)")
        self.assertEqual(f(0, "0;(0);z"), "z")
        for bad, msg in [("0;0;0;0", "too many subpatterns"), ("0;", "empty negative subpattern"), ("0;;z", "empty negative subpattern"),
                         ("0;(0);", "empty zero subpattern")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r07_number_part(self):
        self.assertEqual(f(5, "EUR 0"), "EUR 5")
        self.assertEqual(f(5, "'Q1 '0"), "Q1 5")
        self.assertEqual(f(7, "Q\\1 0"), "Q1 7")
        self.assertEqual(f(5, "a-b+c 0 x-y"), "a-b+c 5 x-y")
        for bad, msg in [("", "missing number part"), ("abc", "missing number part"), ("0;abc", "missing number part"),
                         ("'0'", "missing number part"), (".", "no digits in number part"), ("#,##0;,", "no digits in number part")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)
        self.assertTrue(issubclass(PatternError, ValueError))

    def test_r08_suffix(self):
        self.assertEqual(f(5, "0 E"), "5 E")
        self.assertEqual(f(5, "0 '#'"), "5 #")
        for bad, msg in [("0 #", "unexpected # in suffix"), ("0 0", "unexpected 0 in suffix"), ("0x,", "unexpected , in suffix"),
                         ("0 x.", "unexpected . in suffix"), ("0E0@", "unexpected @ in suffix"), ("0 5", "unexpected 5 in suffix"), ("0E01", "unexpected 1 in suffix")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r09_percent_and_permille(self):
        self.assertEqual(f(0.256, "0.0%"), "25.6%")
        self.assertEqual(f(0.0025, "0\u2030"), "2\u2030")
        self.assertEqual(f(0.0035, "%0"), "%0")
        self.assertEqual(f(0.125, "#,##0.0%"), "12.5%")
        self.assertEqual(f(D("0.00125"), "0.0%"), "0.1%")
        self.assertEqual(f(5, "0'%'"), "5%")
        self.assertEqual(f(-5, "0;(0%)"), "(5%)")
        self.assertEqual(f(-0.5, "0%;(0)"), "(50)")
        for bad in ("%0%", "0%\u2030", "0;%0%"):
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), "multiple percent signs")


class Negative(unittest.TestCase):
    def test_r10_r11_implicit_minus(self):
        self.assertEqual(f(-1234.5, "$#,##0.00"), "-$1,234.50")
        self.assertEqual(f(-0.5, "0%"), "-50%")
        self.assertEqual(f(-5, "(0)"), "-(5)")

    def test_r12_negative_subpattern(self):
        self.assertEqual(f(-3, "0.00;(#)"), "(3.00)")
        self.assertEqual(f(-1234567, "#,##0;#-"), "1,234,567-")
        self.assertEqual(f(-12345, "0.0E0;'neg '0"), "neg 1.2E4")
        self.assertEqual(f(3, "0.00;(#)"), "3.00")
        for bad, msg in [("0;0.0.0", "multiple decimal separators"), ("0;0E", "invalid exponent"), ("0;*x0", "padding in negative subpattern"),
                         ("0;0*x", "padding in negative subpattern"), ("0;#0#", "# after digit in integer part")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)


class Plain(unittest.TestCase):
    def test_r13_separators(self):
        for bad, msg in [("0.0.0", "multiple decimal separators"), ("0.0,0", "grouping separator in fraction part"), ("#.,#", "grouping separator in fraction part")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r14_digit_order(self):
        self.assertEqual(f(5, "##00.00##"), "05.00")
        self.assertEqual(f(5, "#,#0,0"), "0,5")
        for bad, msg in [("#0#", "# after digit in integer part"), ("0,#00", "# after digit in integer part"), ("#5#", "# after digit in integer part"), ("0.#0", "digit after # in fraction part"), ("0.#5", "digit after # in fraction part")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r15_integer_digits(self):
        self.assertEqual(f(5, "000"), "005")
        self.assertEqual(f(12345, "00"), "12345")
        self.assertEqual(f(0.5, "#.##"), ".5")
        self.assertEqual(f(12, "#"), "12")
        self.assertEqual(f(0.999, "#.##"), "1")
        self.assertEqual(f(0.5, ".00"), ".50")

    def test_r16_r17_fraction_digits(self):
        self.assertEqual([f(v, "0.0#") for v in (1.5, 1.256, 2, 1.995)], ["1.5", "1.26", "2.0", "2.0"])
        self.assertEqual(f(1.25, "0.0"), "1.2")
        self.assertEqual(f(D("1.2500001"), "0.0"), "1.3")
        self.assertEqual(f(1234.5678, "0"), "1235")

    def test_r18_rounding_increment(self):
        self.assertEqual([f(v, "0.05") for v in (0.075, 0.125, 1.03, 1.025, 1.075)], ["0.10", "0.10", "1.05", "1.00", "1.10"])
        self.assertEqual(f(1.1, "#,##0.05"), "1.10")
        self.assertEqual(f(1234.5678, "#,##0.25"), "1,234.50")
        self.assertEqual([f(v, "#,#50") for v in (1225, 1275, 1234, 24)], ["1,200", "1,300", "1,250", "00"])
        self.assertEqual([f(v, "#.5") for v in (0.3, 0.25, 0.75, 2)], [".5", ".0", "1.0", "2.0"])
        self.assertEqual(f(7.4, "1.0"), "7.0")
        self.assertEqual(f(12, "#3"), "12")
        self.assertEqual(f(13.5, "#3"), "12")
        self.assertEqual(f(-0.024, "0.05"), "-0.00")
        self.assertEqual(f(0.0049, "0.5%"), "0.5%")
        self.assertEqual(f(-1.03, "0.05;(0)"), "(1.05)")
        self.assertEqual(f(D("12345678901234567890123456789.03"), "0.05"), "12345678901234567890123456789.05")
        self.assertEqual(f(1.03, "0.05#"), "1.05")
        self.assertEqual(f(1, "*x0.25"), "1.00")

    def test_r19_decimal_separator(self):
        self.assertEqual(f(5, "#,##0."), "5.")
        self.assertEqual(f(5.5, "0."), "6.")
        self.assertEqual(f(5, "0.##"), "5")
        self.assertEqual(f(5.01, "0.#"), "5")

    def test_r20_nothing_shown(self):
        self.assertEqual(f(0.3, "#"), "0")
        self.assertEqual(f(0.001, "#.##"), "0")
        self.assertEqual(f(0, "#."), "0.")
        self.assertEqual(f(-0.3, "#"), "-0")
        self.assertEqual(f(0, ".##"), "0")


class Grouping(unittest.TestCase):
    def test_r21_sizes(self):
        self.assertEqual(f(12345678, "#,##,##0"), "1,23,45,678")
        self.assertEqual(f(123456789, "#,####"), "1,2345,6789")
        self.assertEqual(f(123456789, "#,##,###,##0"), "123,456,789")
        self.assertEqual(f(1234567, ",##0"), "1,234,567")
        self.assertEqual(f(1234567, "#,#"), "1,2,3,4,5,6,7")
        self.assertEqual(f(123, "#,##0"), "123")
        for bad in ("#,", "#,,##0", "#,##0,.00", "0,,0"):
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), "grouping size zero")

    def test_r22_grouping_applies_to_padded_zeros(self):
        self.assertEqual(f(5, "0,000"), "0,005")
        self.assertEqual(f(5, "0,0,0,0"), "0,0,0,5")
        self.assertEqual(f(1000, "#,##0"), "1,000")
        self.assertEqual(f(999.9, "#,##0"), "1,000")
        self.assertEqual(f(-1234567.891, "#,##,##0.00"), "-12,34,567.89")


class Scientific(unittest.TestCase):
    def test_r23_exponent_syntax(self):
        self.assertEqual(f(7, "0'E'"), "7E")
        self.assertEqual(f(7, "0 E"), "7 E")
        self.assertEqual(f(7, "0\\E"), "7E")
        with self.assertRaises(PatternError) as cm:
            NumberPattern("0 E0")
        self.assertEqual(str(cm.exception), "unexpected 0 in suffix")
        for bad in ("0E", "0E+", "0EUR", "0E-0", "0.0E+#"):
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), "invalid exponent")

    def test_r24_exponent_restrictions(self):
        for bad, msg in [("#,##0E0", "grouping not allowed with exponent"), ("@@E0", "significant digits not allowed with exponent"),
                         (".00E0", "exponent needs an integer digit"), ("0.0#0E0", "digit after # in fraction part"), ("0.5E0", "rounding increment not allowed with exponent"), ("#,##0;0.5E0", "rounding increment not allowed with exponent")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r25_fixed_form(self):
        self.assertEqual(f(9.996, "0.00E0"), "1.00E1")
        self.assertEqual(f(12345, "0.00E0"), "1.23E4")
        self.assertEqual(f(0.0012, "00.0E0"), "12.0E-4")
        self.assertEqual(f(99999, "00.0E0"), "10.0E4")
        self.assertEqual(f(1.5, "0E0"), "2E0")
        self.assertEqual(f(2.5, "0E0"), "2E0")
        self.assertEqual(f(-250, "0.#E0"), "-2.5E2")

    def test_r26_engineering_form(self):
        self.assertEqual(f(12345, "##0.##E0"), "12.34E3")
        self.assertEqual(f(0.00012, "##0.##E0"), "120E-6")
        self.assertEqual(f(1, "##0.##E0"), "1E0")
        self.assertEqual(f(999999, "##0.#E0"), "1E6")
        self.assertEqual(f(999999, "##0.0E0"), "1.0E6")
        self.assertEqual(f(1, "#00.0E0"), "01.0E0")
        self.assertEqual(f(12345, "#E0"), "1E4")
        self.assertEqual(f(123456, "##E0"), "12E4")
        self.assertEqual(f(0.5, "##0E0"), "500E-3")

    def test_r27_zero(self):
        self.assertEqual(f(0, "00.#E+00"), "00E+00")
        self.assertEqual(f(0, "0.00E0"), "0.00E0")
        self.assertEqual(f(0, "##0.0#E0"), "0.0E0")
        self.assertEqual(f(0, "##0.##E0"), "0E0")
        self.assertEqual(f(0, "#00E0"), "00E0")
        self.assertEqual(f(-0.0, "0.0E0"), "-0.0E0")

    def test_r28_exponent_output(self):
        self.assertEqual(f(0.0012, "0.0E00"), "1.2E-03")
        self.assertEqual(f(1234567, "0.###E+0"), "1.235E+6")
        self.assertEqual(f(1, "0.0E+00"), "1.0E+00")
        self.assertEqual(f(D("1E+123"), "0E00"), "1E123")
        self.assertEqual(f(5, "0.E0"), "5.E0")
        self.assertEqual(f(0.25, "0.0E0%"), "2.5E1%")


class Significant(unittest.TestCase):
    def test_r29_syntax(self):
        self.assertEqual(f(1234567, "#,#@@"), "1,200,000")
        for bad in ("@0", "@.#", "@#@", "0@", "@@.", "#@#0", "@5", "#,#5@"):
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), "invalid significant digits pattern")

    def test_r30_rounding_and_display(self):
        self.assertEqual(f(12345, "@@"), "12000")
        self.assertEqual(f(0.00012345, "@@#"), "0.000123")
        self.assertEqual(f(99.96, "@@@"), "100")
        self.assertEqual(f(1, "@@@"), "1.00")
        self.assertEqual(f(1.5, "@@@#"), "1.50")
        self.assertEqual(f(120, "@@"), "120")
        self.assertEqual(f(99.96, "@@@#"), "99.96")
        self.assertEqual(f(D("1.0"), "@@#"), "1.0")
        self.assertEqual(f(D("12.25"), "@@@"), "12.2")
        self.assertEqual(f(D("12.35"), "@@@"), "12.4")
        self.assertEqual(f(100, "@@@@"), "100.0")
        self.assertEqual(f(0.5, "#@"), "0.5")
        self.assertEqual(f(-0.000999, "@@"), "-0.0010")

    def test_r31_zero_and_grouping(self):
        self.assertEqual(f(0, "@@@"), "0.00")
        self.assertEqual(f(0, "@"), "0")
        self.assertEqual(f(D("0.000"), "@@##"), "0.0")
        self.assertEqual(f(123456789, "#,##,#@@@"), "1,23,00,0000")
        self.assertEqual(f(1234567, "#,##,#@@#"), "1,23,0000")


class Padding(unittest.TestCase):
    def test_r32_placement(self):
        self.assertEqual(f(5, "*x$0"), "$5")
        for bad, msg in [("a*xb0", "misplaced padding"), ("0a*xb", "misplaced padding"), ("*x*y0", "multiple padding"), ("*x0*y", "multiple padding")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)

    def test_r33_width(self):
        self.assertEqual(f(1, "*x#,##0.00"), "xxxx1.00")
        self.assertEqual(f(1, "*x'$'#,##0"), "xxxx$1")
        self.assertEqual(f(1, "*x0.0E+00"), "1.0E+00")
        self.assertEqual(f(1, "*x###0.0E+00"), "xxx1.0E+00")
        self.assertEqual(f(1234567, "*x#,##0"), "1,234,567")
        self.assertEqual(f(1, "*x##0\\%"), "xx1%")

    def test_r34_positions(self):
        self.assertEqual(f(12, "*x#,##0"), "xxx12")
        self.assertEqual(f(-12, "*x#,##0"), "xx-12")
        self.assertEqual(f(-5, "$*x###0"), "-$xx5")
        self.assertEqual(f(-5, "*x$###0"), "xx-$5")
        self.assertEqual(f(-12, "#,##0*x"), "-12xx")
        self.assertEqual(f(12, "#,##0*x USD"), "12xxx USD")
        self.assertEqual(f(12, "#,##0 USD*x"), "12 USDxxx")
        self.assertEqual(f(-1, "*x####0.00;(0)"), "xx(1.00)")
        self.assertEqual(f(-1, "####0.00*x;(0)"), "(1.00xx)")
        self.assertEqual(f(-1, "####0.00*x;<0>>>>>"), "<1.00>>>>>")


class RoundingModes(unittest.TestCase):
    def test_r35_argument(self):
        self.assertEqual(format_number(2.5, "0", "half-up"), "3")
        self.assertEqual(NumberPattern("0", rounding="half-up").format(2.5), "3")
        self.assertEqual(format_number(2.5, "0", rounding="half-even"), "2")
        self.assertEqual(NumberPattern("0").format(2.5), "2")
        for bad in ("HALF_EVEN", "half_even", "round", "", None, 5):
            with self.assertRaises(ValueError, msg=repr(bad)):
                NumberPattern("0", bad)
            with self.assertRaises(ValueError, msg=repr(bad)):
                format_number(1, "0", bad)

    def test_r36_modes(self):
        def g(v, p, m):
            return format_number(v, p, m)
        self.assertEqual([g(v, "0", "half-up") for v in (2.5, -2.5, 2.4999, 3.5)], ["3", "-3", "2", "4"])
        self.assertEqual([g(v, "0", "half-down") for v in (2.5, -2.5, 2.51, 3.5)], ["2", "-2", "3", "3"])
        self.assertEqual([g(v, "0", "up") for v in (1.01, -1.01, 1.0, 0.001)], ["2", "-2", "1", "1"])
        self.assertEqual([g(v, "0", "down") for v in (1.99, -1.99, 0.999)], ["1", "-1", "0"])
        self.assertEqual([g(v, "0.00", "ceiling") for v in (1.001, -1.001, -1.009, -0.001)], ["1.01", "-1.00", "-1.00", "-0.00"])
        self.assertEqual([g(v, "0.00", "floor") for v in (1.009, -1.001, 0.001, -0.0)], ["1.00", "-1.01", "0.00", "-0.00"])
        self.assertEqual(g(9.991, "0.00E0", "up"), "1.00E1")
        self.assertEqual(g(-9.991, "0.00E0", "floor"), "-1.00E1")
        self.assertEqual(g(-9.999, "0.00E0", "ceiling"), "-9.99E0")
        self.assertEqual(g(999001, "##0E0", "ceiling"), "1E6")
        self.assertEqual(g(12001, "@@", "up"), "13000")
        self.assertEqual(g(-12999, "@@", "ceiling"), "-12000")
        self.assertEqual(g(1.01, "0.05", "up"), "1.05")
        self.assertEqual(g(-1.01, "0.05", "floor"), "-1.05")
        self.assertEqual(g(1.025, "0.05", "half-up"), "1.05")
        self.assertEqual(g(1.025, "0.05", "half-down"), "1.00")
        self.assertEqual(g(0.0012, "0.0%", "ceiling"), "0.2%")
        self.assertEqual(g(-1.001, "0.00;(0.00)", "floor"), "(1.01)")


class ZeroSubpattern(unittest.TestCase):
    def test_r37_when_used(self):
        p = "0.00;(0.00);'zero'"
        self.assertEqual([f(v, p) for v in (0.004, 0.005, -0.004, -0.0, 0, D("-0E-9"))], ["zero"] * 6)
        self.assertEqual([f(v, p) for v in (0.006, -0.006, 0.015)], ["0.01", "(0.01)", "0.02"])
        self.assertEqual(format_number(0.001, p, "ceiling"), "0.01")
        self.assertEqual(format_number(-0.001, p, "ceiling"), "zero")
        self.assertEqual(format_number(-0.001, p, "floor"), "(0.01)")
        self.assertEqual(f(0.02, "0.05;(0);z"), "z")
        self.assertEqual(f(0.03, "0.05;(0);z"), "0.05")
        self.assertEqual(f(0.00004, "0.00%;(0);z"), "z")
        self.assertEqual(f(0.00005, "0.00%;(0);z"), "z")
        self.assertEqual(f(0.000051, "0.00%;(0);z"), "0.01%")
        self.assertEqual(f(1e-30, "0.0E0;(0);z"), "1.0E-30")
        self.assertEqual(f(0, "0.0E0;(0);z"), "z")
        self.assertEqual(f(1e-30, "@@;(0);z"), "0.0000000000000000000000000000010")
        self.assertEqual(f(-0.4, "0;(0);z"), "z")
        self.assertEqual(f(float("nan"), "0;(0);z"), "NaN")
        self.assertEqual(f(float("-inf"), "0;(0);z"), "(\u221e)")
        self.assertEqual(f(0.2, "*x#,##0;(0);'nil'"), "nil")
        self.assertEqual(f(-0.2, "*x#,##0;-0;'nil'"), "nil")

    def test_r38_forms(self):
        self.assertEqual(f(0, "#,##0;-#,##0;-"), "-")
        self.assertEqual(f(0, "0;(0);'n/a'"), "n/a")
        self.assertEqual(f(0, "0;(0);'0'"), "0")
        self.assertEqual(f(0, "0;(0);%%\u2030"), "%%\u2030")
        self.assertEqual(f(0, "0;(0);E\\'x"), "E'x")
        self.assertEqual(f(0, "0;(0);[0.00]"), "[0.00]")
        self.assertEqual(f(0, "0;(0);@@@"), "0.00")
        self.assertEqual(f(0, "0;(0);0.0E0 'x'"), "0.0E0 x")
        self.assertEqual(f(0, "0;(0);#,##0.00#%"), "0.00%")
        self.assertEqual(f(0, "0;(0);#.##"), "0")
        self.assertEqual(f(0.001, "0.00;(0);0.0 'Z'"), "0.0 Z")
        for bad, msg in [("0;(0);*xz", "padding in zero subpattern"), ("0;(0);0*x", "padding in zero subpattern"), ("0;(0);0 #", "unexpected # in suffix"),
                         ("0;(0);0.0.0", "multiple decimal separators"), ("0;(0);%0%", "multiple percent signs"), ("0;(0);'z", "unterminated quote")]:
            with self.assertRaises(PatternError, msg=bad) as cm:
                NumberPattern(bad)
            self.assertEqual(str(cm.exception), msg)


if __name__ == "__main__":
    unittest.main()
