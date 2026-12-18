"""The edit script between two lists of lines.

The script is minimal (fewest deleted + inserted lines) and, among minimal scripts, the one a
greedy walk from the start produces: keep equal lines, otherwise delete if a minimal script still
exists after the deletion, otherwise insert.

Deciding "does a minimal script still exist after deleting a[i]" needs the edit distance from
(i + 1, j) to the end. For small inputs a full table of distances is cheap. For large inputs we run
Myers' O((N+M)D) search backwards from the end once and keep, for every distance D, how far back
each diagonal can be reached: on a diagonal the distance to the end never grows as you move
towards the end, so a point's distance is the smallest D whose frontier reaches it.
"""
KEEP, DELETE, INSERT = " ", "-", "+"
_TABLE_LIMIT = 1_100_000


def edit_script(a, b):
    """[(op, line)] for op in KEEP, DELETE, INSERT."""
    n, m = len(a), len(b)
    # A common prefix is always kept by the greedy walk, so it never needs distances.
    p = 0
    while p < n and p < m and a[p] == b[p]:
        p += 1
    ops = [(KEEP, line) for line in a[:p]]
    a2, b2 = a[p:], b[p:]
    if (len(a2) + 1) * (len(b2) + 1) <= _TABLE_LIMIT:
        dist = _table(a2, b2)
    else:
        dist = _frontiers(a2, b2)
    ops += _walk(a2, b2, dist)
    return ops


def _walk(a, b, dist):
    n, m = len(a), len(b)
    i = j = 0
    d = dist(0, 0)
    ops = []
    while i < n or j < m:
        if i < n and j < m and a[i] == b[j]:
            ops.append((KEEP, a[i]))
            i += 1
            j += 1
        elif i < n and (j == m or dist(i + 1, j) == d - 1):
            ops.append((DELETE, a[i]))
            i += 1
            d -= 1
        else:
            ops.append((INSERT, b[j]))
            j += 1
            d -= 1
    return ops


def _table(a, b):
    n, m = len(a), len(b)
    # lcs[i][j] = length of the longest common subsequence of a[i:] and b[j:]
    lcs = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        row, below = lcs[i], lcs[i + 1]
        ai = a[i]
        for j in range(m - 1, -1, -1):
            if ai == b[j]:
                row[j] = below[j + 1] + 1
            else:
                x, y = below[j], row[j + 1]
                row[j] = x if x > y else y
    return lambda i, j: (n - i) + (m - j) - 2 * lcs[i][j]


def _frontiers(a, b):
    n, m = len(a), len(b)
    end = n - m  # the diagonal (i - j) of the end point
    # Backwards Myers: frontier[D][k] = smallest i on diagonal k (i - j = k) from which the end can be
    # reached with at most D edits (D of the diagonal's parity).
    frontier = []
    v = {}
    d = 0

    def first(k):  # smallest i on diagonal k inside the grid
        return max(0, k)

    def last(k):  # largest i on diagonal k inside the grid
        return min(n, m + k)

    while True:
        cur = {}
        for k in range(end - d, end + d + 1, 2):
            if first(k) > last(k):
                continue
            options = []
            if d == 0:
                options.append(n)
            # Points of diagonal k one edit away from a point within d - 1 edits. On each
            # neighbouring diagonal those points run from the frontier to the diagonal's end.
            if k + 1 in v:  # delete a[i]: (i, j) -> (i + 1, j)
                lo, hi = max(v[k + 1] - 1, first(k)), min(last(k + 1) - 1, last(k))
                if lo <= hi:
                    options.append(lo)
            if k - 1 in v:  # insert b[j]: (i, j) -> (i, j + 1)
                lo, hi = max(v[k - 1], first(k)), min(last(k - 1), last(k))
                if lo <= hi:
                    options.append(lo)
            if d >= 2 and k in frontier[d - 2]:
                options.append(frontier[d - 2][k])
            if not options:
                continue
            i = min(options)
            j = i - k
            while i > 0 and j > 0 and a[i - 1] == b[j - 1]:
                i -= 1
                j -= 1
            cur[k] = i
        frontier.append(cur)
        v = cur
        if v.get(0) == 0:
            break
        d += 1

    def dist(i, j):
        k = i - j
        lo = abs(k - end)
        hi = len(frontier) - 1
        # smallest D >= lo with D's parity and frontier[D][k] <= i
        if (hi - lo) % 2:
            hi -= 1
        if hi < lo or frontier[hi].get(k, n + 1) > i:
            return max(hi, lo) + 2  # farther than any frontier we kept; only "too far" matters
        while lo < hi:
            mid = lo + ((hi - lo) // 2 // 2) * 2
            if frontier[mid].get(k, n + 1) <= i:
                hi = mid
            else:
                lo = mid + 2
        return lo

    return dist
