import json
import os
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNNER = """
import json, sys
from resolver import ResolutionError, resolve
roots, registry = json.loads(sys.stdin.read())
try:
    print(json.dumps(["ok", resolve(roots, registry)]))
except ResolutionError as e:
    print(json.dumps(["error", e.package]))
"""


def run(roots, registry, timeout=10):
    """Resolve in a child process so a search that never ends fails this test instead of hanging."""
    p = subprocess.run([sys.executable, "-c", RUNNER], input=json.dumps([roots, registry]), capture_output=True,
                       text=True, cwd=ROOT, timeout=timeout)
    if p.returncode:
        raise AssertionError(p.stderr[-2000:])
    return json.loads(p.stdout)


def fillers(n, versions=3, deps=()):
    return {f"p{i:02d}": {str(v): list(deps) for v in range(1, versions + 1)} for i in range(n)}


class Performance(unittest.TestCase):
    def test_late_conflict_from_a_dependency_check(self):
        reg = {"a": {"2": ["q"], "1": []}, "q": {"1": ["r"]}, "r": {"1": ["a==1"]}, **fillers(16)}
        roots = ["a"] + sorted(fillers(16))
        status, out = run(roots, reg)
        self.assertEqual(status, "ok")
        self.assertEqual(out, {"a": "1", **{p: "3" for p in fillers(16)}})

    def test_late_conflict_from_a_constraint(self):
        reg = {"a": {"3": ["q"], "2": ["q"], "1": []}, "q": {"2": ["r>=2"], "1": ["r>=3"]}, "r": {"1": [], "2": ["s"]},
               "s": {"1": ["a<2"]}, "common": {"1": []}, **fillers(14, deps=["common"])}
        roots = ["a"] + sorted(fillers(14))
        status, out = run(roots, reg)
        self.assertEqual(status, "ok")
        self.assertEqual(out, {"a": "1", **{p: "3" for p in fillers(14)}, "common": "1"})

    def test_late_failure_is_reported_quickly(self):
        reg = {"a": {"2": ["q"], "1": ["q"]}, "q": {"1": ["r"]}, "r": {"1": ["a==3"]}, **fillers(16)}
        roots = ["a"] + sorted(fillers(16))
        self.assertEqual(run(roots, reg), ["error", "r"])
