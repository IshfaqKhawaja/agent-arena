"""Choose one version of every package needed by the root requirements."""
from resolver.errors import ResolutionError
from resolver.requirement import parse_requirement
from resolver.version import Version


def resolve(root_requirements, registry):
    """registry: {name: {version: [requirement, ...]}} -> {name: version}"""
    chosen = {}
    queue = [parse_requirement(r) for r in root_requirements]
    while queue:
        req = queue.pop(0)
        if req.name in chosen:
            continue
        versions = registry.get(req.name, {})
        ok = sorted((v for v in versions if req.allows(Version(v))), key=Version, reverse=True)
        if not ok:
            raise ResolutionError(f"no version of {req.name} matches")
        chosen[req.name] = ok[0]
        queue.extend(parse_requirement(r) for r in versions[ok[0]])
    return chosen
