"""Unified diffs of two lists of lines."""
from textdiff.script import DELETE, INSERT, KEEP, edit_script

NO_NEWLINE = "\\ No newline at end of file\n"


def _check(lines, name):
    if not isinstance(lines, list):
        raise ValueError(f"{name} must be a list of lines")
    last = len(lines) - 1
    for n, line in enumerate(lines):
        if not isinstance(line, str) or line == "":
            raise ValueError(f"{name}[{n}] is not a line")
        body = line[:-1] if line.endswith("\n") else line
        if "\n" in body or (n < last and not line.endswith("\n")):
            raise ValueError(f"{name}[{n}] is not a line")


def _range(start, count):
    """start = lines before the hunk; GNU style: 'l' for one line, 'l,0' after line l when empty."""
    if count == 0:
        return f"{start},0"
    if count == 1:
        return f"{start + 1}"
    return f"{start + 1},{count}"


def unified_diff(a_lines, b_lines, context=3, a_name="a", b_name="b"):
    _check(a_lines, "a_lines")
    _check(b_lines, "b_lines")
    if isinstance(context, bool) or not isinstance(context, int) or context < 0:
        raise ValueError("context must be a non-negative int")
    if a_lines == b_lines:
        return ""
    ops = edit_script(a_lines, b_lines)
    changes = [i for i, (op, _) in enumerate(ops) if op != KEEP]
    # Group the changed ops into hunks: a gap of more than 2 * context kept lines splits them.
    groups = [[changes[0], changes[0]]]
    for i in changes[1:]:
        if i - groups[-1][1] - 1 > 2 * context:
            groups.append([i, i])
        else:
            groups[-1][1] = i
    # Lines of a and b before each op.
    before_a, before_b = [], []
    na = nb = 0
    for op, _ in ops:
        before_a.append(na)
        before_b.append(nb)
        na += op != INSERT
        nb += op != DELETE
    out = [f"--- {a_name}\n", f"+++ {b_name}\n"]
    for first, last in groups:
        lo = max(0, first - context)
        hi = min(len(ops), last + 1 + context)
        hunk = ops[lo:hi]
        count_a = sum(op != INSERT for op, _ in hunk)
        count_b = sum(op != DELETE for op, _ in hunk)
        out.append(f"@@ -{_range(before_a[lo], count_a)} +{_range(before_b[lo], count_b)} @@\n")
        for op, line in hunk:
            if line.endswith("\n"):
                out.append(op + line)
            else:
                out.append(op + line + "\n" + NO_NEWLINE)
    return "".join(out)
