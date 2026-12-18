import unittest

from iniconf import ConfigError, load


class Structure(unittest.TestCase):
    def assertLine(self, text, line):
        with self.assertRaises(ConfigError) as cm:
            load(text)
        self.assertEqual(cm.exception.line, line, text)
        self.assertIn(f"line {line}", str(cm.exception))

    def test_continuation_lines(self):
        self.assertEqual(load("a = one\n  two ; c\n\t three\nb = 2\n"), {"a": "one\ntwo\nthree", "b": 2})
        self.assertEqual(load("a =\n  x\n  ; comment\n# another\n  y\n\nb = 1\n"), {"a": "x\ny", "b": 1})

    def test_continued_value_is_a_string(self):
        self.assertEqual(load("a = 1\n  2\n"), {"a": "1\n2"})
        self.assertEqual(load("a = 1\n  b = 2\n"), {"a": "1\nb = 2"})

    def test_misplaced_indented_lines(self):
        self.assertLine("a = 1\n\n  x\n", 3)
        self.assertLine("[s]\n  x\n", 2)
        self.assertLine("  x = 1\n", 1)
        self.assertLine('a = "q"\n  more\n', 2)

    def test_names_are_case_insensitive(self):
        self.assertEqual(load("[A.B]\nX = 1\n[a]\ny = 2\n[a.b]\nz = 3\n"), {"a": {"b": {"x": 1, "z": 3}, "y": 2}})

    def test_duplicate_keys(self):
        self.assertLine("[a]\nx = 1\nX = 2\n", 3)
        self.assertLine("[a]\nx = 1\n[b]\n[a]\nx = 2\n", 5)
        self.assertLine("top = 1\n[s]\ntop = 2\n[S]\nTOP = 3\n", 5)

    def test_section_and_key_clash(self):
        self.assertLine("[a]\nb = 1\n[a.b]\nc = 2\n", 3)
        self.assertLine("[a.b]\nc = 2\n[a]\nb = 1\n", 4)

    def test_section_headers(self):
        self.assertEqual(load("[ a ] ; c\nx=1\n[b]\t# c\n"), {"a": {"x": 1}, "b": {}})
        self.assertLine("x = 1\n[a] x\n", 2)
        self.assertLine("x = 1\n[a\n", 2)
        self.assertLine("x = 1\n[]\n", 2)
        self.assertLine("x = 1\n[a..b]\n", 2)
        self.assertLine("x = 1\n[a];c\n", 2)

    def test_bad_lines(self):
        self.assertLine("[s]\nnoequals\n", 2)
        self.assertLine("[s]\nmy key = 1\n", 2)
        self.assertLine("[s]\na.b = 1\n", 2)
        self.assertLine("[s]\n= 5\n", 2)

    def test_crlf(self):
        self.assertEqual(load("a = 1\r\n[s]\r\nb = x\r\n  y\r\n"), {"a": 1, "s": {"b": "x\ny"}})
