"""Three-way merge of two edited versions of the same base, diff3 style."""
from textdiff.diff import _check
from textdiff.script import DELETE, INSERT, KEEP, edit_script


def _kept(base, other):
    """For each base index kept by the edit script base -> other, the index of its line in other."""
    pos = {}
    i = j = 0
    for op, _ in edit_script(base, other):
        if op == KEEP:
            pos[i] = j
            i += 1
            j += 1
        elif op == DELETE:
            i += 1
        else:
            j += 1
    return pos


def _ended(lines):
    return [line if line.endswith("\n") else line + "\n" for line in lines]


def merge3(base, ours, theirs, ours_name="ours", theirs_name="theirs"):
    for lines, name in ((base, "base"), (ours, "ours"), (theirs, "theirs")):
        _check(lines, name)
    o_pos, t_pos = _kept(base, ours), _kept(base, theirs)
    stable = [i for i in range(len(base)) if i in o_pos and i in t_pos]
    out, conflicts = [], 0
    b0 = o0 = t0 = 0
    for i in stable + [None]:
        b1, o1, t1 = (len(base), len(ours), len(theirs)) if i is None else (i, o_pos[i], t_pos[i])
        B, O, T = base[b0:b1], ours[o0:o1], theirs[t0:t1]
        if B or O or T:
            if O == B:
                out += T
            elif T == B or O == T:
                out += O
            else:
                conflicts += 1
                out.append(f"<<<<<<< {ours_name}\n")
                out += _ended(O)
                out.append("||||||| base\n")
                out += _ended(B)
                out.append("=======\n")
                out += _ended(T)
                out.append(f">>>>>>> {theirs_name}\n")
        if i is not None:
            out.append(base[i])
            b0, o0, t0 = i + 1, o_pos[i] + 1, t_pos[i] + 1
    return out, conflicts
