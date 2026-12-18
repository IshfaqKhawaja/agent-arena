"""Parse the text of a configuration file."""
import copy
import re

from iniconf.errors import ConfigError
from iniconf.interpolate import interpolate
from iniconf.values import convert, parse_quoted, strip_comment

_KEY = re.compile(r"[A-Za-z0-9_-]+")
_SECTION = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*")


class _Value:
    def __init__(self, table, key, path, line, quoted, first):
        self.table, self.key, self.path, self.line, self.quoted = table, key, path, line, quoted
        self.parts = [first]

    def finish(self):
        if self.quoted:
            return self.parts[0]
        parts = self.parts[1:] if len(self.parts) > 1 and self.parts[0] == "" else self.parts
        return convert("\n".join(parts))


def load(text):
    root = {}
    table, prefix = root, ()
    values = []
    bases = {}  # section path -> (base path, line of the header that named it)
    open_value = None
    for number, line in enumerate(text.split("\n"), 1):
        if line.endswith("\r"):
            line = line[:-1]
        stripped = line.strip()
        if not stripped:
            open_value = None
            continue
        if stripped[0] in ";#":
            continue
        if line[0] in " \t":
            if open_value is None:
                raise ConfigError("indented line does not continue a value", number)
            if open_value.quoted:
                raise ConfigError("a quoted value cannot continue on the next line", number)
            open_value.parts.append(strip_comment(stripped).strip())
            continue
        open_value = None
        if stripped.startswith("["):
            end = stripped.find("]")
            if end < 0:
                raise ConfigError("section header has no closing ]", number)
            rest = stripped[end + 1 :].strip()
            if rest and rest[0] not in ";#" or (rest and stripped[end + 1] not in " \t"):
                raise ConfigError("unexpected text after section header", number)
            name, colon, base = stripped[1:end].partition(":")
            name, base = name.strip(), base.strip()
            if not _SECTION.fullmatch(name):
                raise ConfigError(f"bad section name {name!r}", number)
            if colon:
                if not _SECTION.fullmatch(base):
                    raise ConfigError(f"bad base section name {base!r}", number)
                path, base_path = tuple(name.lower().split(".")), tuple(base.lower().split("."))
                if path in bases and bases[path][0] != base_path:
                    raise ConfigError(f"section [{name}] already has base [{'.'.join(bases[path][0])}]", number)
                bases.setdefault(path, (base_path, number))
            table, prefix = root, ()
            for part in name.lower().split("."):
                node = table.setdefault(part, {})
                if not isinstance(node, dict):
                    raise ConfigError(f"section [{name}] clashes with key {'.'.join(prefix + (part,))}", number)
                table, prefix = node, prefix + (part,)
            continue
        if "=" not in line:
            raise ConfigError(f"expected key = value, got {stripped!r}", number)
        key, _, rest = line.partition("=")
        key = key.strip()
        if not _KEY.fullmatch(key):
            raise ConfigError(f"bad key {key!r}", number)
        key = key.lower()
        if key in table:
            what = "section" if isinstance(table[key], dict) else "key"
            raise ConfigError(f"duplicate {what} {key!r}", number)
        body = rest.lstrip(" \t")
        if body.startswith('"'):
            value, after = parse_quoted(body, number)
            tail = after.strip()
            if tail and (tail[0] not in ";#" or after[0] not in " \t"):
                raise ConfigError("unexpected text after quoted value", number)
            v = _Value(table, key, prefix + (key,), number, True, value)
        else:
            v = _Value(table, key, prefix + (key,), number, False, strip_comment(rest, "=").strip())
        table[key] = None
        values.append(v)
        open_value = v
    for v in values:
        v.table[v.key] = v.finish()
    copied = _inherit(root, bases)
    return interpolate(root, [v.path for v in values] + copied)


def _section(root, path):
    node = root
    for part in path:
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node if isinstance(node, dict) else None


def _inherit(root, bases):
    """Copy each section's base's missing keys into it. Returns the paths of the copied values."""
    for path, (base, line) in bases.items():
        if _section(root, base) is None:
            raise ConfigError(f"base section [{'.'.join(base)}] does not exist", line)
        n = min(len(path), len(base))
        if path[:n] == base[:n]:
            raise ConfigError(f"[{'.'.join(path)}] cannot inherit from itself, a parent or a child", line)
        seen, cur = {path}, base
        while cur in bases and cur not in seen:
            seen.add(cur)
            cur = bases[cur][0]
        if cur == path:
            raise ConfigError(f"inheritance cycle through [{'.'.join(path)}]", line)
    copied, done = [], set()

    def merge(target, source, prefix):
        for key, value in source.items():
            if key not in target:
                target[key] = copy.deepcopy(value)
                copied.extend(_value_paths(target[key], prefix + (key,)))
            elif isinstance(target[key], dict) and isinstance(value, dict):
                merge(target[key], value, prefix + (key,))

    def apply(path):
        if path in done:
            return
        done.add(path)
        base = bases[path][0]
        if base in bases:
            apply(base)
        merge(_section(root, path), _section(root, base), path)

    for path in bases:
        apply(path)
    return copied


def _value_paths(value, path):
    if not isinstance(value, dict):
        return [path]
    return [p for k, v in value.items() for p in _value_paths(v, path + (k,))]
