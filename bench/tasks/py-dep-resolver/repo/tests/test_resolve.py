import unittest

from resolver import resolve

REGISTRY = {
    "app": {"1.0": ["web>=2.0", "db"]},
    "web": {"1.9": [], "2.0": ["util>=1.0,<2.0"], "2.1": ["util>=1.1"]},
    "db": {"0.9": ["util"]},
    "util": {"1.0": [], "1.1": [], "1.2": []},
}


class Resolve(unittest.TestCase):
    def test_picks_highest_versions(self):
        self.assertEqual(resolve(["app"], REGISTRY), {"app": "1.0", "web": "2.1", "db": "0.9", "util": "1.2"})

    def test_root_constraint(self):
        self.assertEqual(resolve(["web<2.1"], REGISTRY), {"web": "2.0", "util": "1.2"})


if __name__ == "__main__":
    unittest.main()
