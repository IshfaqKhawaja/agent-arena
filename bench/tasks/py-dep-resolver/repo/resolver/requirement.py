"""Requirements such as "lib>=1.2,<2.0", "lib==1.4" or "lib"."""
import re

from resolver.version import Version

_OPS = {
    "==": lambda v, c: v == c,
    ">=": lambda v, c: v >= c,
    "<": lambda v, c: v < c,
}


class Requirement:
    def __init__(self, name, constraints):
        self.name = name
        self.constraints = constraints  # list of (op, Version)

    def allows(self, version):
        return all(_OPS[op](version, v) for op, v in self.constraints)

    def __repr__(self):
        return f"Requirement({self.name!r}, {self.constraints!r})"


def parse_requirement(text):
    m = re.match(r"([A-Za-z0-9_.-]+)(.*)", text)
    name, rest = m.group(1), m.group(2)
    constraints = []
    for part in filter(None, rest.split(",")):
        op = part[:2] if part[:2] in _OPS else part[:1]
        constraints.append((op, Version(part[len(op):])))
    return Requirement(name, constraints)
