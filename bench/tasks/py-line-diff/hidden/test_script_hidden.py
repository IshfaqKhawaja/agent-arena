import hashlib
import json
import os
import random
import subprocess
import sys
import unittest

from textdiff import unified_diff

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def lines(*xs):
    return [x + "\n" for x in xs]


def body(a, b, context=3):
    """The diff without its two header lines."""
    return unified_diff(a, b, context=context).split("\n", 2)[2]


class EditScript(unittest.TestCase):
    def test_deletions_before_insertions(self):
        self.assertEqual(body(lines("a", "b"), lines("c", "d")), "@@ -1,2 +1,2 @@\n-a\n-b\n+c\n+d\n")

    def test_matches_as_early_as_possible(self):
        self.assertEqual(body(lines("x"), lines("x", "x")), "@@ -1 +1,2 @@\n x\n+x\n")
        self.assertEqual(body(lines("x", "x"), lines("x")), "@@ -1,2 +1 @@\n x\n-x\n")
        self.assertEqual(body(lines("a", "x", "b"), lines("x", "x")), "@@ -1,3 +1,2 @@\n-a\n x\n-b\n+x\n")

    def test_swap(self):
        self.assertEqual(body(lines("a", "b"), lines("b", "a")), "@@ -1,2 +1,2 @@\n-a\n b\n+a\n")

    def test_minimal_not_greedy(self):
        a = lines("a", "b", "c", "d")
        b = lines("d", "a", "b", "c")
        self.assertEqual(body(a, b), "@@ -1,4 +1,4 @@\n+d\n a\n b\n c\n-d\n")

    def test_common_suffix_is_not_matched_first(self):
        self.assertEqual(body(lines("p", "x"), lines("x", "q", "x")), "@@ -1,2 +1,3 @@\n-p\n x\n+q\n+x\n")
        self.assertEqual(body(lines("x", "q"), lines("x", "q", "x", "q"), context=0), "@@ -2,0 +3,2 @@\n+x\n+q\n")

    def test_insertion_when_deletion_is_not_minimal(self):
        a = lines("b", "a", "b")
        b = lines("a", "b", "a", "c")
        self.assertEqual(body(a, b, context=0), "@@ -1 +0,0 @@\n-b\n@@ -3,0 +3,2 @@\n+a\n+c\n")
        a = lines("c", "a", "b")
        b = lines("a", "c", "b")
        self.assertEqual(body(a, b), "@@ -1,3 +1,3 @@\n-c\n a\n+c\n b\n")

    def test_duplicate_heavy_example(self):
        a = lines(*"abcabba")
        b = lines(*"cbabac")
        self.assertEqual(body(a, b), "@@ -1,7 +1,6 @@\n-a\n-b\n c\n-a\n b\n+a\n b\n a\n+c\n")


SCRIPT = """
import hashlib, json, random, sys, time
from textdiff import unified_diff
seed, n, edits, alphabet = json.loads(sys.argv[1])
rng = random.Random(seed)
a = [rng.choice(alphabet) + "\\n" for _ in range(n)]
b = list(a)
for _ in range(edits):
    p = rng.randrange(len(b))
    r = rng.random()
    if r < 0.4:
        b[p] = rng.choice(alphabet) + "\\n"
    elif r < 0.7:
        del b[p]
    else:
        b.insert(p, rng.choice(alphabet) + "\\n")
start = time.perf_counter()
out = unified_diff(a, b)
print(json.dumps([hashlib.sha256(out.encode()).hexdigest(), time.perf_counter() - start]))
"""


def limit_memory():
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (3 * 1024**3, 3 * 1024**3))
    except (ImportError, ValueError, OSError):
        pass


def run_big(seed, n, edits, alphabet, timeout=20):
    p = subprocess.run([sys.executable, "-c", SCRIPT, json.dumps([seed, n, edits, alphabet])], capture_output=True,
                       text=True, cwd=ROOT, timeout=timeout, preexec_fn=limit_memory)
    if p.returncode:
        raise AssertionError(p.stderr[-2000:])
    return json.loads(p.stdout)


class LargeInputs(unittest.TestCase):
    def test_large_file_few_changes(self):
        digest, seconds = run_big(1, 30000, 60, [f"word{i}" for i in range(5000)])
        self.assertEqual(digest[:16], "9edf7df114aea885")
        self.assertLess(seconds, 10)

    def test_large_file_with_many_equal_lines(self):
        digest, seconds = run_big(2, 30000, 60, ["a", "b", "c", "d"])
        self.assertEqual(digest[:16], "1b059042c4e1a562")
        self.assertLess(seconds, 10)
