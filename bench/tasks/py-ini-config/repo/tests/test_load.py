import unittest

from iniconf import load


class Load(unittest.TestCase):
    def test_sections_and_types(self):
        text = "name = demo\n\n[server]\nhost = example.org\nport = 8080\ndebug = false\nratio = 0.75\n"
        self.assertEqual(
            load(text),
            {"name": "demo", "server": {"host": "example.org", "port": 8080, "debug": False, "ratio": 0.75}},
        )

    def test_nested_section(self):
        self.assertEqual(load("[db.primary]\nhost = a\n"), {"db": {"primary": {"host": "a"}}})

    def test_interpolation(self):
        text = "[paths]\nroot = /srv\nlogs = ${paths.root}/logs\n"
        self.assertEqual(load(text), {"paths": {"root": "/srv", "logs": "/srv/logs"}})


if __name__ == "__main__":
    unittest.main()
