import unittest

from iniconf import ConfigError, load


class Values(unittest.TestCase):
    def test_booleans(self):
        self.assertEqual(load("a = TRUE\nb = False\nc = yes\nd = off\n"), {"a": True, "b": False, "c": "yes", "d": "off"})

    def test_integers_with_underscores(self):
        out = load("a = 1_000\nb = 1__0\nc = _1\nd = 1_\ne = +5\nf = -0\ng = 007\n")
        self.assertEqual(out, {"a": 1000, "b": "1__0", "c": "_1", "d": "1_", "e": 5, "f": 0, "g": 7})
        self.assertIs(type(out["a"]), int)

    def test_floats(self):
        out = load("a = 1.5\nb = .5\nc = 5.\nd = 1e3\ne = 1_0.2_5\nf = inf\ng = nan\nh = 1.5E-2\ni = -2.0e+1\nj = 1.5e\n")
        self.assertEqual(out, {"a": 1.5, "b": ".5", "c": "5.", "d": 1000.0, "e": 10.25, "f": "inf", "g": "nan",
                               "h": 0.015, "i": -20.0, "j": "1.5e"})
        self.assertIs(type(out["d"]), float)

    def test_empty_and_bare_strings(self):
        self.assertEqual(load("a =\nb =    \nc =   hello world   \n"), {"a": "", "b": "", "c": "hello world"})

    def test_quoted_values_are_strings(self):
        self.assertEqual(load('a = "true"\nb = "42"\nc = "  padded  "\n'), {"a": "true", "b": "42", "c": "  padded  "})
        self.assertEqual(load('a = "x\\ty\\n\\"q\\"\\\\"\n'), {"a": 'x\ty\n"q"\\'})

    def test_quoted_errors(self):
        for text in ['a = 1\nb = "x\\q"\n', 'a = 1\nb = "abc\n', 'a = 1\nb = "abc" x\n', 'a = 1\nb = "abc";c\n']:
            with self.assertRaises(ConfigError, msg=text) as cm:
                load(text)
            self.assertEqual(cm.exception.line, 2, text)

    def test_inline_comment_needs_whitespace(self):
        out = load("a = b#c\nb = b #c\nc = x\t;y\nd = http://h/#frag ; note\n")
        self.assertEqual(out, {"a": "b#c", "b": "b", "c": "x", "d": "http://h/#frag"})
        self.assertEqual(load("c = #x\nd =#x\ne =;y\n"), {"c": "", "d": "#x", "e": ";y"})

    def test_comment_chars_inside_quotes(self):
        self.assertEqual(load('f = "a ; b # c" ; real comment\n'), {"f": "a ; b # c"})

    def test_full_line_comments(self):
        self.assertEqual(load("; one\n# two\n   ; three\n[s]\n\t# four\nk = v\n"), {"s": {"k": "v"}})
