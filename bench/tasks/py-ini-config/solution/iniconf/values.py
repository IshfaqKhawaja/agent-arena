"""Turn the text of a value into a Python value."""
import re

from iniconf.errors import ConfigError

_INT = re.compile(r"[+-]?[0-9]+(?:_[0-9]+)*")
_DIGITS = r"[0-9]+(?:_[0-9]+)*"
_FLOAT = re.compile(rf"[+-]?{_DIGITS}(?:\.{_DIGITS}(?:[eE][+-]?[0-9]+)?|[eE][+-]?[0-9]+)")
_ESCAPES = {"n": "\n", "t": "\t", '"': '"', "\\": "\\"}


def convert(text):
    """Type inference for a bare (unquoted) value, already stripped."""
    if text.lower() == "true":
        return True
    if text.lower() == "false":
        return False
    if _INT.fullmatch(text):
        return int(text.replace("_", ""))
    if _FLOAT.fullmatch(text):
        return float(text.replace("_", ""))
    return text


def parse_quoted(s, line):
    """s starts with a double quote. Returns (value, rest after the closing quote)."""
    out = []
    i = 1
    while i < len(s):
        c = s[i]
        if c == "\\":
            if i + 1 >= len(s) or s[i + 1] not in _ESCAPES:
                raise ConfigError(f"bad escape in {s!r}", line)
            out.append(_ESCAPES[s[i + 1]])
            i += 2
        elif c == '"':
            return "".join(out), s[i + 1 :]
        else:
            out.append(c)
            i += 1
    raise ConfigError("unterminated quoted string", line)


def strip_comment(text, prev=""):
    """Cut text at the first ; or # that follows a space or tab. `prev` is the character before text."""
    for i, c in enumerate(text):
        before = text[i - 1] if i else prev
        if c in ";#" and before in (" ", "\t"):
            return text[:i]
    return text
