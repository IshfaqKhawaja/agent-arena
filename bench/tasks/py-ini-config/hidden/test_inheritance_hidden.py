import unittest

from iniconf import ConfigError, load


class Inheritance(unittest.TestCase):
    def assertLine(self, text, line):
        with self.assertRaises(ConfigError) as cm:
            load(text)
        self.assertEqual(cm.exception.line, line, text)

    def test_missing_keys_are_copied(self):
        out = load("[a]\nx = 1\nshared = a\n[b : a]\ny = 2\nshared = b\n[c:b]\nz = 3\n")
        self.assertEqual(out["b"], {"y": 2, "shared": "b", "x": 1})
        self.assertEqual(out["c"], {"z": 3, "y": 2, "shared": "b", "x": 1})
        self.assertEqual(out["a"], {"x": 1, "shared": "a"})
        out = load("[c : b]\nz = 3\n[b : a]\ny = 2\n[A]\nx = 1\n")
        self.assertEqual(out, {"c": {"z": 3, "y": 2, "x": 1}, "b": {"y": 2, "x": 1}, "a": {"x": 1}})

    def test_subsections_merge_and_copies_are_independent(self):
        out = load("[base]\nk = 1\n[base.sub]\np = 1\nq = 2\n[child : base]\n[child.sub]\np = 9\n[other : base]\n")
        self.assertEqual(out["child"], {"sub": {"p": 9, "q": 2}, "k": 1})
        self.assertEqual(out["other"], {"k": 1, "sub": {"p": 1, "q": 2}})
        self.assertIsNot(out["other"]["sub"], out["base"]["sub"])

    def test_inheritance_errors(self):
        self.assertLine("x = 1\n[a : nope]\n", 2)
        self.assertLine("x = 1\n[a : x]\n", 2)
        self.assertLine("[a : b]\n[b]\n[c]\n[a : c]\n", 4)
        self.assertLine("[a.b : a]\n", 1)
        self.assertLine("[a]\n[a.b]\n[a : a.b]\n", 3)
        self.assertLine("[q]\n[a : b]\n[b : c]\n[c : b]\n", 3)
        self.assertLine("[q]\n[a : b]\n[c : b]\n[b : c]\n", 3)
        self.assertEqual(load("[a : b]\n[b]\n[a : b]\nk=1\n[a]\nj=2\n"), {"a": {"k": 1, "j": 2}, "b": {}})

    def test_relative_references(self):
        out = load("top = 1\nref = ${.top}\n[s]\nx = ${.y}\ny = 5\n[s.t]\nz = ${.w} ${.W}\nw = ${s.y}\n")
        self.assertEqual(out, {"top": 1, "ref": 1, "s": {"x": 5, "y": 5, "t": {"z": "5 5", "w": 5}}})
        with self.assertRaises(ConfigError):
            load("[s]\nx = ${.nope}\n[t]\nnope = 1\n")

    def test_inherited_relative_references_bind_to_the_child(self):
        text = "[base]\nhost = h\nport = 1\nurl = ${.host}:${.port}\nabs = ${base.port}\n[child : base]\nport = 2\n"
        out = load(text)
        self.assertEqual(out["base"], {"host": "h", "port": 1, "url": "h:1", "abs": 1})
        self.assertEqual(out["child"], {"port": 2, "host": "h", "url": "h:2", "abs": 1})
        with self.assertRaises(ConfigError) as cm:
            load("[base]\na = ${.b}\nb = 1\n[child : base]\nb = ${.a}\n")
        self.assertIn("child.b -> child.a -> child.b", str(cm.exception))

    def test_long_reference_chains(self):
        n = 5000
        out = load("\n".join(f"k{i} = ${{k{i + 1}}}" for i in range(n)) + f"\nk{n} = 7\n")
        self.assertEqual((out["k0"], out["k2500"]), (7, 7))
        with self.assertRaises(ConfigError) as cm:
            load("\n".join(f"k{i} = x${{k{(i + 1) % n}}}" for i in range(n)))
        self.assertIn("k0 -> k1 -> k2", str(cm.exception))
        self.assertTrue(str(cm.exception).rstrip().endswith("k4998 -> k4999 -> k0"))
