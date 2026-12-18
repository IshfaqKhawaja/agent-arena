import unittest

from resolver import Version, parse_requirement


def allows(req, *versions):
    r = parse_requirement(req)
    return [r.allows(v) for v in versions]


class Versions(unittest.TestCase):
    def test_numeric_order(self):
        self.assertGreater(Version("1.10"), Version("1.9"))
        self.assertLess(Version("1.9.9"), Version("1.10"))
        self.assertGreater(Version("2"), Version("1.99.99"))

    def test_missing_components_are_zero(self):
        self.assertEqual(Version("1.2"), Version("1.2.0"))
        self.assertEqual(hash(Version("1.2")), hash(Version("1.2.0.0")))
        self.assertLess(Version("1.2"), Version("1.2.0.1"))
        self.assertEqual(str(Version("1.2.0")), "1.2.0")

    def test_invalid_versions(self):
        for text in ["1.a", "", "1..2", ".1", "1.", "v1", "-1", "1 .2"]:
            with self.assertRaises(ValueError, msg=text):
                Version(text)


class Requirements(unittest.TestCase):
    def test_whitespace_allowed(self):
        self.assertEqual(allows("  lib >= 1.2 ,  < 2.0 ", "1.5", "2.0", "1.1"), [True, False, False])

    def test_all_operators(self):
        self.assertEqual(allows("lib!=1.5", "1.5", "1.5.0", "1.6"), [False, False, True])
        self.assertEqual(allows("lib<=1.5", "1.5.0", "1.5.1", "1.4"), [True, False, True])
        self.assertEqual(allows("lib>1.5", "1.5", "1.5.1", "1.10"), [False, True, True])
        self.assertEqual(allows("lib==1.2", "1.2.0", "1.2.1"), [True, False])
        self.assertEqual(allows("lib", "0.1", "99"), [True, True])

    def test_wildcards(self):
        self.assertEqual(allows("lib==1.4.*", "1.4", "1.4.0.1", "1.4.9", "1.40", "1.5", "1"), [True, True, True, False, False, False])
        self.assertEqual(allows("lib!=1.4.*", "1.4.2", "1.3", "1.40"), [False, True, True])
        self.assertEqual(allows("lib==1.*", "1", "1.9.9", "2.0"), [True, True, False])

    def test_compatible_release(self):
        self.assertEqual(allows("lib~=1.4.2", "1.4.2", "1.4.9", "1.4.1", "1.5", "1.4.10"), [True, True, False, False, True])
        self.assertEqual(allows("lib~=2.1", "2.1", "2.9", "3.0", "2.0", "2.10.1"), [True, True, False, False, True])

    def test_invalid_requirements(self):
        bad = ["lib>=", "lib>=1,", "lib 1.0", "lib=>1", "lib===1", "lib~=1", "lib>=1.*", ">=1", "",
               "lib>=1,,<2", "-lib", "lib,", "lib==1.*.2", "lib>=1.0a"]
        for text in bad:
            with self.assertRaises(ValueError, msg=text):
                parse_requirement(text)

    def test_name_kept_as_written(self):
        self.assertEqual(parse_requirement(" Foo_Bar.baz >=1").name, "Foo_Bar.baz")
