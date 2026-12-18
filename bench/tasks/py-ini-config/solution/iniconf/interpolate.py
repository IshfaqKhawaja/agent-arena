"""Resolve ${section.key} and ${.key} references once the whole file has been parsed.

Resolution is iterative (an explicit stack), so chains of references of any length work.
"""
import re

from iniconf.errors import ConfigError

_REF = re.compile(r"\$\$\{|\$\{(\.?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\}|\$\{")


def _show(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _tokens(text, section):
    """[("text", s) | ("ref", path, raw)], and whether the text is exactly one reference."""
    whole = _REF.fullmatch(text)
    out, pos = [], 0
    for m in _REF.finditer(text):
        if m.start() > pos:
            out.append(("text", text[pos : m.start()]))
        if m.group(0) == "$${":
            out.append(("text", "${"))
        elif m.group(1) is None:
            raise ConfigError(f"malformed reference in {text!r}")
        else:
            ref = m.group(1).lower()
            path = section + tuple(ref[1:].split(".")) if ref.startswith(".") else tuple(ref.split("."))
            out.append(("ref", path, m.group(1)))
        pos = m.end()
    if pos < len(text):
        out.append(("text", text[pos:]))
    return out, bool(whole and whole.group(1))


def interpolate(root, order):
    """order: the path (tuple of keys) of every value, in resolution order."""

    def lookup(path, raw):
        node = root
        for part in path:
            if not isinstance(node, dict) or part not in node:
                raise ConfigError(f"unknown reference ${{{raw}}}")
            node = node[part]
        if isinstance(node, dict):
            raise ConfigError(f"${{{raw}}} refers to a section")
        return node

    def store(path, value):
        node = root
        for part in path[:-1]:
            node = node[part]
        node[path[-1]] = value

    parsed = {}
    for path in order:
        node = root
        for part in path:
            node = node[part]
        if isinstance(node, str):
            parsed[path] = _tokens(node, path[:-1])
    done = set()

    def refs(path):
        return iter([t for t in parsed[path][0] if t[0] == "ref"])

    def finish(path):
        tokens, whole = parsed[path]
        if whole:
            value = lookup(tokens[0][1], tokens[0][2])
        else:
            value = "".join(t[1] if t[0] == "text" else _show(lookup(t[1], t[2])) for t in tokens)
        store(path, value)
        done.add(path)

    for start in order:
        if start not in parsed or start in done:
            continue
        stack, on_stack = [(start, refs(start))], {start: 0}
        while stack:
            path, pending = stack[-1]
            ref = next(pending, None)
            if ref is None:
                finish(path)
                stack.pop()
                del on_stack[path]
                continue
            target = ref[1]
            lookup(target, ref[2])
            if target not in parsed or target in done:
                continue
            if target in on_stack:
                cycle = [p for p, _ in stack[on_stack[target] :]] + [target]
                raise ConfigError("interpolation cycle: " + " -> ".join(".".join(p) for p in cycle))
            on_stack[target] = len(stack)
            stack.append((target, refs(target)))
    return root
