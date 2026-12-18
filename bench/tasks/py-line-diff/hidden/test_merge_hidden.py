import unittest

from textdiff import merge3


def lines(*xs):
    return [x + "\n" for x in xs]


def block(ours, base, theirs, a="ours", b="theirs"):
    return [f"<<<<<<< {a}\n", *ours, "||||||| base\n", *base, "=======\n", *theirs, f">>>>>>> {b}\n"]


class Merge3(unittest.TestCase):
    def test_one_sided_changes_merge_cleanly(self):
        base = lines("a", "b", "c", "d", "e", "f")
        ours = lines("a", "B", "c", "d", "e", "f", "g")
        theirs = lines("a", "b", "c", "e", "f")
        self.assertEqual(merge3(base, ours, theirs), (lines("a", "B", "c", "e", "f", "g"), 0))
        self.assertEqual(merge3(base, base, theirs), (theirs, 0))
        self.assertEqual(merge3([], lines("x"), []), (lines("x"), 0))

    def test_same_change_on_both_sides(self):
        base = lines("a", "b", "c")
        self.assertEqual(merge3(base, lines("a", "X", "c"), lines("a", "X", "c")), (lines("a", "X", "c"), 0))
        self.assertEqual(merge3(base, lines("a", "c"), lines("a", "c")), (lines("a", "c"), 0))

    def test_conflict_block(self):
        base = lines("a", "b", "c")
        out = merge3(base, lines("a", "X", "c"), lines("a", "Y", "Z", "c"), ours_name="main", theirs_name="feature")
        self.assertEqual(out, (lines("a") + block(lines("X"), lines("b"), lines("Y", "Z"), "main", "feature") + lines("c"), 1))
        out = merge3(lines("1", "2", "3", "4", "5"), lines("1", "A", "3", "4", "E"), lines("1", "B", "3", "4", "F"))
        self.assertEqual(out[1], 2)

    def test_adjacent_changes_conflict(self):
        out = merge3(lines("a", "b", "c"), lines("a", "B", "c"), lines("a", "b"))
        self.assertEqual(out, (lines("a") + block(lines("B", "c"), lines("b", "c"), lines("b")), 1))
        out = merge3(lines("x", "y"), lines("y"), lines("x"))
        self.assertEqual(out, (block(lines("y"), lines("x", "y"), lines("x")), 1))

    def test_insertions_at_the_same_place(self):
        out = merge3(lines("a", "b"), lines("a", "b", "o"), lines("a", "b", "t"))
        self.assertEqual(out, (lines("a", "b") + block(lines("o"), [], lines("t")), 1))
        self.assertEqual(merge3([], lines("a"), lines("a")), (lines("a"), 0))
        self.assertEqual(merge3(lines("a"), lines("n", "a"), lines("n", "a")), (lines("n", "a"), 0))

    def test_missing_final_newline(self):
        base = lines("a") + ["b"]
        self.assertEqual(merge3(base, lines("a", "b", "o"), base), (lines("a", "b", "o"), 0))
        self.assertEqual(merge3(base, base, base), (base, 0))
        out = merge3(base, lines("a") + ["B"], lines("a") + ["C"])
        self.assertEqual(out, (lines("a") + block(lines("B"), lines("b"), lines("C")), 1))
        out = merge3(base, lines("a", "b", "o"), lines("a", "b", "t"))
        self.assertEqual(out, (lines("a") + block(lines("b", "o"), lines("b"), lines("b", "t")), 1))

    def test_alignment_follows_the_edit_script_rule(self):
        self.assertEqual(merge3(lines("x"), lines("x", "x"), lines("y", "x")), (lines("y", "x", "x"), 0))
        for bad in [(["a", "b\n"], [], []), ([], [""], []), ([], [], "a\n")]:
            with self.assertRaises(ValueError):
                merge3(*bad)
