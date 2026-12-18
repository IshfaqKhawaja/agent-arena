"""Choose one version of every package needed by the root requirements.

The search is plain chronological backtracking in a fixed order (see resolve), made fast with
conflict-directed backjumping: when a package runs out of candidates, the search returns straight to
the most recent decision that took part in the conflict, skipping decisions that could not change
it. Skipped subtrees can only fail, so the first solution found (and the first dead end) are the
same as without backjumping.
"""
from resolver.errors import ResolutionError
from resolver.requirement import normalize, parse_requirement
from resolver.version import Version


def resolve(root_requirements, registry):
    """registry: {name: {version: [requirement, ...]}} -> {name: version}"""
    names = {normalize(n): n for n in registry}
    roots = [parse_requirement(r) for r in root_requirements]
    deps_cache = {}
    first_dead_end = []
    decided = {}  # key -> version text, in decision order
    level = {}  # key -> decision index

    def versions_of(key):
        return registry[names[key]] if key in names else {}

    def deps_of(key, v):
        if (key, v) not in deps_cache:
            deps_cache[key, v] = [parse_requirement(d) for d in versions_of(key)[v]]
        return deps_cache[key, v]

    def display(req):
        return names.get(req.key, req.name)

    def earliest(keys):
        return min(keys, key=level.__getitem__)

    def search(needed, constraints):
        """needed: [(key, shown, cause)]; constraints: [(Requirement, source key or None)].
        Returns (True, None) when everything needed is decided, else (False, conflict set)."""
        nxt = next((n for n in needed if n[0] not in decided), None)
        if nxt is None:
            return True, None
        key, shown, cause = nxt
        conflict = {cause} if cause is not None else set()
        mine = [(c, src) for c, src in constraints if c.key == key]
        versions = versions_of(key)
        tried = False
        for v in sorted(versions, key=Version, reverse=True):
            blocked = [src for c, src in mine if not c.allows(v)]
            if blocked:
                if None not in blocked:
                    conflict.add(earliest(blocked))
                continue
            deps = deps_of(key, v)
            culprits = []
            self_blocked = False
            for d in deps:
                if d.key == key:
                    if not d.allows(v):
                        self_blocked = True
                elif d.key in decided and not d.allows(decided[d.key]):
                    culprits.append(d.key)
            if self_blocked:
                continue
            if culprits:
                conflict.add(earliest(culprits))
                continue
            tried = True
            decided[key] = v
            level[key] = len(level)
            seen = {n[0] for n in needed}
            more = []
            for d in deps:
                if d.key not in seen:
                    seen.add(d.key)
                    more.append((d.key, display(d), key))
            ok, sub = search(needed + more, constraints + [(d, key) for d in deps])
            if ok:
                return True, None
            del decided[key], level[key]
            if key not in sub:
                return False, sub  # this decision played no part: jump over it
            conflict |= sub - {key}
        if not tried and not first_dead_end:
            first_dead_end.append(shown)
        return False, conflict

    needed, seen = [], set()
    for r in roots:
        if r.key not in seen:
            seen.add(r.key)
            needed.append((r.key, display(r), None))
    ok, _ = search(needed, [(r, None) for r in roots])
    if not ok:
        raise ResolutionError(first_dead_end[0])
    return {names[k]: v for k, v in decided.items()}
