"""Requirements such as "lib>=1.2,<2.0", "lib==1.4.*", "lib~=1.4" or "lib"."""
import re

from resolver.version import Version

_NAME = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?")
_CONSTRAINT = re.compile(r"(==|!=|>=|<=|~=|>|<)\s*([0-9]+(?:\.[0-9]+)*)(\.\*)?")


def normalize(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def _prefix_match(version, prefix):
    return version.padded(len(prefix.parts))[: len(prefix.parts)] == prefix.parts


def _check(op, target, wildcard, v):
    if wildcard:
        hit = _prefix_match(v, target)
        return hit if op == "==" else not hit
    if op == "~=":
        return v >= target and _prefix_match(v, Version(".".join(map(str, target.parts[:-1]))))
    return {
        "==": v == target,
        "!=": v != target,
        ">=": v >= target,
        "<=": v <= target,
        ">": v > target,
        "<": v < target,
    }[op]


class Requirement:
    def __init__(self, name, constraints):
        self.name = name
        self.key = normalize(name)
        self.constraints = constraints  # list of (op, Version, wildcard)

    def allows(self, version):
        v = Version(version)
        return all(_check(op, target, wild, v) for op, target, wild in self.constraints)

    def __repr__(self):
        return f"Requirement({self.name!r}, {self.constraints!r})"


def parse_requirement(text):
    if not isinstance(text, str):
        raise ValueError(f"invalid requirement {text!r}")
    s = text.strip()
    m = _NAME.match(s)
    if not m:
        raise ValueError(f"invalid requirement {text!r}: no package name")
    name, rest = m.group(0), s[m.end():].strip()
    constraints = []
    if rest:
        for part in rest.split(","):
            c = _CONSTRAINT.fullmatch(part.strip())
            if not c:
                raise ValueError(f"invalid requirement {text!r}: bad constraint {part.strip()!r}")
            op, ver, wild = c.group(1), Version(c.group(2)), bool(c.group(3))
            if wild and op not in ("==", "!="):
                raise ValueError(f"invalid requirement {text!r}: .* only works with == and !=")
            if op == "~=" and len(ver.parts) < 2:
                raise ValueError(f"invalid requirement {text!r}: ~= needs at least two components")
            constraints.append((op, ver, wild))
    return Requirement(name, constraints)
