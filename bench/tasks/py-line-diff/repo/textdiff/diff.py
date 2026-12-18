"""Unified diffs of two lists of lines."""


def unified_diff(a_lines, b_lines, context=3, a_name="a", b_name="b"):
    if a_lines == b_lines:
        return ""
    out = [f"--- {a_name}\n", f"+++ {b_name}\n", f"@@ -1,{len(a_lines)} +1,{len(b_lines)} @@\n"]
    out += ["-" + line for line in a_lines]
    out += ["+" + line for line in b_lines]
    return "".join(out)
