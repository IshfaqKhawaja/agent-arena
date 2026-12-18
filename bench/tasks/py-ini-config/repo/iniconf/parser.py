"""Parse the text of a configuration file."""
from iniconf.errors import ConfigError
from iniconf.values import convert


def load(text):
    result = {}
    section = result
    for number, line in enumerate(text.splitlines(), 1):
        # Drop comments.
        for mark in ";#":
            if mark in line:
                line = line[: line.index(mark)]
        line = line.strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            section = result.setdefault(line[1:-1].strip(), {})
            continue
        if "=" not in line:
            raise ConfigError(f"expected key = value, got {line!r}", number)
        key, value = line.split("=", 1)
        section[key.strip().lower()] = convert(value)
    return result
