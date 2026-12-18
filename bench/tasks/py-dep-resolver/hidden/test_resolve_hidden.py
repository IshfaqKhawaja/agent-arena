import unittest

from resolver import ResolutionError, resolve


class Resolve(unittest.TestCase):
    def test_backtracks_on_conflict(self):
        reg = {
            "app": {"1.0": ["lib", "tool"]},
            "lib": {"2.0": ["core>=2"], "1.0": ["core<2"]},
            "tool": {"1.0": ["core<2"]},
            "core": {"1.0": [], "2.0": []},
        }
        self.assertEqual(resolve(["app"], reg), {"app": "1.0", "lib": "1.0", "tool": "1.0", "core": "1.0"})

    def test_numeric_versions(self):
        reg = {"lib": {"1.9": [], "1.10": [], "1.2": []}}
        self.assertEqual(resolve(["lib"], reg), {"lib": "1.10"})

    def test_root_constraints_combine(self):
        reg = {"lib": {"1.2": [], "1.5": [], "1.9": [], "1.10": []}}
        self.assertEqual(resolve(["lib>=1.2", "lib<1.10", "lib!=1.9"], reg), {"lib": "1.5"})

    def test_decided_in_order_of_first_need(self):
        reg = {
            "a": {"1": ["x"]},
            "b": {"2": ["x==1"], "1": []},
            "x": {"1": [], "2": []},
        }
        out = resolve(["a", "b"], reg)
        self.assertEqual(out, {"a": "1", "b": "2", "x": "1"})
        self.assertEqual(list(out), ["a", "b", "x"])

    def test_dependency_on_decided_package_is_checked(self):
        reg = {"a": {"1.0": []}, "b": {"2.0": ["a>=2"], "1.0": []}}
        self.assertEqual(resolve(["a", "b"], reg), {"a": "1.0", "b": "1.0"})

    def test_self_dependency(self):
        reg = {"a": {"2": ["a<2"], "1": ["a"]}}
        self.assertEqual(resolve(["a"], reg), {"a": "1"})

    def test_cycle_is_fine(self):
        reg = {"a": {"1": ["b"]}, "b": {"1": ["a"]}}
        self.assertEqual(resolve(["a"], reg), {"a": "1", "b": "1"})

    def test_cycle_with_backtracking(self):
        reg = {"a": {"2": ["b"], "1": ["b"]}, "b": {"1": ["a<2"]}}
        self.assertEqual(resolve(["a"], reg), {"a": "1", "b": "1"})

    def test_only_reachable_packages(self):
        reg = {"a": {"1": []}, "unused": {"1": []}}
        self.assertEqual(resolve(["a"], reg), {"a": "1"})
        self.assertEqual(resolve([], reg), {})

    def test_undone_decisions_leave_nothing_behind(self):
        reg = {"a": {"2": ["ghost"], "1": ["c"]}, "c": {"1": []}}
        self.assertEqual(resolve(["a"], reg), {"a": "1", "c": "1"})

    def test_constraints_of_undone_decisions_are_dropped(self):
        reg = {
            "a": {"1": []},
            "b": {"2": ["c<2", "z"], "1": ["c"]},
            "c": {"1": [], "2": []},
        }
        self.assertEqual(resolve(["a", "b"], reg), {"a": "1", "b": "1", "c": "2"})

    def test_deep_backtracking(self):
        reg = {
            "top": {"3": ["mid"], "2": ["mid"], "1": ["mid"]},
            "mid": {"2": ["leaf>=2"], "1": ["leaf"]},
            "leaf": {"1": ["top<2"], "2": ["top<3"], "3": ["top<2"]},
        }
        self.assertEqual(resolve(["top"], reg), {"top": "2", "mid": "2", "leaf": "2"})

    def test_names_normalized(self):
        reg = {"Foo_Bar": {"1.0": []}, "app": {"1.0": ["foo-bar>=1", "FOO.BAR<2"]}}
        self.assertEqual(resolve(["APP", "foo__bar"], reg), {"app": "1.0", "Foo_Bar": "1.0"})

    def test_returns_registry_spelling_of_version(self):
        reg = {"lib": {"1.2.0": [], "1.1": []}}
        self.assertEqual(resolve(["lib==1.2"], reg), {"lib": "1.2.0"})

    def test_conflict_names_package(self):
        reg = {"a": {"2": ["b==2"], "1": ["b==3"]}, "b": {"1": [], "2": [], "3": []}}
        with self.assertRaises(ResolutionError) as cm:
            resolve(["a", "b==1"], reg)
        self.assertEqual(cm.exception.package, "b")
        self.assertIn("b", str(cm.exception))
        self.assertIsInstance(cm.exception, Exception)

    def test_conflict_reports_first_dead_end(self):
        reg = {
            "a": {"2": ["bee>=5"], "1": ["cee"]},
            "bee": {"1": [], "3": []},
            "cee": {"1": ["a>=2"]},
        }
        with self.assertRaises(ResolutionError) as cm:
            resolve(["a"], reg)
        self.assertEqual(cm.exception.package, "bee")
        self.assertIn("bee", str(cm.exception))

    def test_unknown_package_spelling(self):
        with self.assertRaises(ResolutionError) as cm:
            resolve(["Ghost_Pkg>=1"], {"a": {"1": []}})
        self.assertEqual(cm.exception.package, "Ghost_Pkg")
        reg = {"app": {"1": ["Shared.Lib>=3"]}, "shared-lib": {"1": []}}
        with self.assertRaises(ResolutionError) as cm:
            resolve(["app"], reg)
        self.assertEqual(cm.exception.package, "shared-lib")

    def test_invalid_root_requirement(self):
        with self.assertRaises(ValueError):
            resolve(["lib>="], {"lib": {"1": []}})
