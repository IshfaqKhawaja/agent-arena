import unittest

from iniconf import ConfigError, load


class Interpolation(unittest.TestCase):
    def test_whole_value_keeps_type(self):
        out = load('[s]\np2 = ${s.port}\nport = 80\nflag = ${s.on}\non = true\nq = "${s.port}"\n')
        self.assertEqual(out, {"s": {"p2": 80, "port": 80, "flag": True, "on": True, "q": 80}})

    def test_inside_text(self):
        out = load("[s]\nurl = http://h:${s.port}/\nport = 80\non = true\nf = 1.5\nmsg = on=${s.on} f=${s.f}\n")
        self.assertEqual(out["s"]["url"], "http://h:80/")
        self.assertEqual(out["s"]["msg"], "on=true f=1.5")
        self.assertEqual(load("[S]\nk = v\n[t]\nr = ${S.K}\n"), {"s": {"k": "v"}, "t": {"r": "v"}})

    def test_chained_and_not_reinferred(self):
        out = load("base = 8\nport = ${base}0\nalias = ${port}\nname = ${who}\nwho = \"x ${base}\"\n")
        self.assertEqual(out, {"base": 8, "port": "80", "alias": "80", "name": "x 8", "who": "x 8"})

    def test_escaped_dollar(self):
        self.assertEqual(load("a = $${a}\nb = cost $5\nc = ${a}\nd = $\n"), {"a": "${a}", "b": "cost $5", "c": "${a}", "d": "$"})

    def test_cycle_names_the_cycle(self):
        with self.assertRaises(ConfigError) as cm:
            load("[x]\na = ${x.b}\nb = ${x.c}\nc = pre ${x.b}\n")
        self.assertIn("x.b -> x.c -> x.b", str(cm.exception))
        with self.assertRaises(ConfigError) as cm:
            load("a = ${a}\n")
        self.assertIn("a -> a", str(cm.exception))

    def test_reference_errors(self):
        for text in ["a = ${nope.x}\n", "[s]\nk=1\n[t]\na = ${s}\n", "a = x${s}y\n[s]\nk=1\n",
                     "a = ${b\n", "a = ${}\n", "a = 1\nb = ${a.c}\n"]:
            with self.assertRaises(ConfigError, msg=text):
                load(text)
