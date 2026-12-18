import unittest

from textdiff import unified_diff

NL = "\\ No newline at end of file\n"


def lines(*xs):
    return [x + "\n" for x in xs]


def nums(n):
    return lines(*[str(i) for i in range(1, n + 1)])


class Format(unittest.TestCase):
    def test_identical_inputs(self):
        self.assertEqual(unified_diff([], []), "")
        self.assertEqual(unified_diff(nums(3), nums(3), context=0), "")
        self.assertEqual(unified_diff(["x"], ["x"]), "")

    def test_names_in_header(self):
        out = unified_diff(lines("x"), lines("y"), a_name="old/f.txt", b_name="new/f.txt")
        self.assertEqual(out, "--- old/f.txt\n+++ new/f.txt\n@@ -1 +1 @@\n-x\n+y\n")

    def test_change_near_start_and_end(self):
        a = nums(8)
        b = list(a)
        b[1] = "two\n"
        self.assertEqual(unified_diff(a, b), "--- a\n+++ b\n@@ -1,5 +1,5 @@\n 1\n-2\n+two\n 3\n 4\n 5\n")
        b = list(a)
        b[7] = "eight\n"
        self.assertEqual(unified_diff(a, b), "--- a\n+++ b\n@@ -5,4 +5,4 @@\n 5\n 6\n 7\n-8\n+eight\n")

    def test_empty_sides(self):
        self.assertEqual(unified_diff([], lines("x", "y")), "--- a\n+++ b\n@@ -0,0 +1,2 @@\n+x\n+y\n")
        self.assertEqual(unified_diff(lines("x", "y"), []), "--- a\n+++ b\n@@ -1,2 +0,0 @@\n-x\n-y\n")
        self.assertEqual(unified_diff([], lines("x")), "--- a\n+++ b\n@@ -0,0 +1 @@\n+x\n")

    def test_pure_insert_and_delete_without_context(self):
        a = nums(5)
        b = a[:3] + lines("new") + a[3:]
        self.assertEqual(unified_diff(a, b, context=0), "--- a\n+++ b\n@@ -3,0 +4 @@\n+new\n")
        b = a[:3] + a[4:]
        self.assertEqual(unified_diff(a, b, context=0), "--- a\n+++ b\n@@ -4 +3,0 @@\n-4\n")
        self.assertEqual(unified_diff(a, lines("0") + a, context=0), "--- a\n+++ b\n@@ -0,0 +1 @@\n+0\n")

    def test_hunks_that_touch_are_merged(self):
        a = nums(8)
        b = list(a)
        b[1], b[4] = "B\n", "E\n"
        expected = "--- a\n+++ b\n@@ -1,6 +1,6 @@\n 1\n-2\n+B\n 3\n 4\n-5\n+E\n 6\n"
        self.assertEqual(unified_diff(a, b, context=1), expected)

    def test_hunks_further_apart_are_split(self):
        a = nums(9)
        b = list(a)
        b[1], b[5] = "B\n", "F\n"
        expected = "--- a\n+++ b\n@@ -1,3 +1,3 @@\n 1\n-2\n+B\n 3\n@@ -5,3 +5,3 @@\n 5\n-6\n+F\n 7\n"
        self.assertEqual(unified_diff(a, b, context=1), expected)

    def test_zero_context_splits_on_one_kept_line(self):
        a = nums(4)
        b = lines("1", "X", "3", "Y")
        self.assertEqual(unified_diff(a, b, context=0), "--- a\n+++ b\n@@ -2 +2 @@\n-2\n+X\n@@ -4 +4 @@\n-4\n+Y\n")

    def test_large_context_one_hunk(self):
        a = nums(30)
        b = list(a)
        b[0], b[29] = "first\n", "last\n"
        out = unified_diff(a, b, context=100)
        self.assertEqual(out.count("@@ -"), 1)
        self.assertTrue(out.startswith("--- a\n+++ b\n@@ -1,30 +1,30 @@\n-1\n+first\n 2\n"))

    def test_missing_newline_on_changed_last_line(self):
        a = lines("p") + ["x"]
        b = lines("p") + ["y"]
        self.assertEqual(unified_diff(a, b), f"--- a\n+++ b\n@@ -1,2 +1,2 @@\n p\n-x\n{NL}+y\n{NL}")

    def test_only_the_final_newline_differs(self):
        self.assertEqual(unified_diff(["x"], lines("x")), f"--- a\n+++ b\n@@ -1 +1 @@\n-x\n{NL}+x\n")
        self.assertEqual(unified_diff(lines("x"), ["x"]), f"--- a\n+++ b\n@@ -1 +1 @@\n-x\n+x\n{NL}")

    def test_missing_newline_on_context_line(self):
        a = lines("1", "2", "3") + ["end"]
        b = lines("1", "two", "3") + ["end"]
        self.assertEqual(unified_diff(a, b), f"--- a\n+++ b\n@@ -1,4 +1,4 @@\n 1\n-2\n+two\n 3\n end\n{NL}")

    def test_carriage_returns_are_content(self):
        self.assertEqual(unified_diff(["a\r\n"], ["a\n"]), "--- a\n+++ b\n@@ -1 +1 @@\n-a\r\n+a\n")

    def test_invalid_input(self):
        bad_lines = [["a", "b\n"], ["a\nb\n"], [""], ["a\n", 3], "a\nb\n", ("a\n",), None]
        for a in bad_lines:
            with self.assertRaises(ValueError, msg=repr(a)):
                unified_diff(a, lines("x"))
            with self.assertRaises(ValueError, msg=repr(a)):
                unified_diff(lines("x"), a)
        for context in [-1, True, 1.0, "3"]:
            with self.assertRaises(ValueError, msg=repr(context)):
                unified_diff(lines("x"), lines("y"), context=context)
