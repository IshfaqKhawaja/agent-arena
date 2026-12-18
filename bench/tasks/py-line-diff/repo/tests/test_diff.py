import unittest

from textdiff import merge3, unified_diff


def lines(*xs):
    return [x + "\n" for x in xs]


class UnifiedDiff(unittest.TestCase):
    def test_identical(self):
        self.assertEqual(unified_diff(lines("a", "b"), lines("a", "b")), "")

    def test_one_changed_line(self):
        a = lines(*"abcdefghij")
        b = lines(*"abcdeXghij")
        expected = "--- a\n+++ b\n@@ -3,7 +3,7 @@\n c\n d\n e\n-f\n+X\n g\n h\n i\n"
        self.assertEqual(unified_diff(a, b), expected)

    def test_merge_without_conflict(self):
        base = lines("a", "b", "c", "d")
        ours = lines("A", "b", "c", "d")
        theirs = lines("a", "b", "c", "D")
        self.assertEqual(merge3(base, ours, theirs), (lines("A", "b", "c", "D"), 0))


if __name__ == "__main__":
    unittest.main()
