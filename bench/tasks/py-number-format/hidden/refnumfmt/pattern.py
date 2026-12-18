"""Parsing number patterns like "#,##0.00;(#,##0.00)" into what the formatter needs."""

from dataclasses import dataclass
from decimal import Decimal
from typing import Optional

PERMILLE = "\u2030"
DIGITS = "0123456789"
NUMBER_CHARS = DIGITS + "#@,."
DIGIT_CHARS = DIGITS + "#@"


class PatternError(ValueError):
    """An invalid pattern. str() is one of the messages of the task's rules."""


@dataclass
class Affixes:
    prefix: str
    suffix: str
    pad_char: Optional[str]
    pad_pos: Optional[str]  # before_prefix, after_prefix, before_suffix, after_suffix
    scale: int  # power of ten: 0, 2 (percent) or 3 (permille)


@dataclass
class NumberPart:
    written: str  # the number part as written, exponent included
    sig: bool
    min_int: int = 1
    int_digits: int = 1  # digit characters in the integer part
    engineering: bool = False
    min_frac: int = 0
    max_frac: int = 0
    trailing_dot: bool = False
    increment: Optional[Decimal] = None  # rounding increment (digits 1-9 in the pattern)
    min_sig: int = 0
    max_sig: int = 0
    primary: int = 0  # 0 = no grouping
    secondary: int = 0
    exponent: bool = False
    exp_plus: bool = False
    exp_digits: int = 0


def _tokenize(pattern):
    """Split into subpatterns of (kind, char) tokens: sym (unquoted, unescaped), lit or pad."""
    subs = [[]]
    i, n = 0, len(pattern)
    while i < n:
        c = pattern[i]
        if c == "'":
            if i + 1 < n and pattern[i + 1] == "'":
                subs[-1].append(("lit", "'"))
                i += 2
                continue
            j = i + 1
            while True:
                if j >= n:
                    raise PatternError("unterminated quote")
                if pattern[j] == "'":
                    if j + 1 < n and pattern[j + 1] == "'":
                        subs[-1].append(("lit", "'"))
                        j += 2
                        continue
                    break
                subs[-1].append(("lit", pattern[j]))
                j += 1
            i = j + 1
        elif c == "\\":
            if i + 1 >= n:
                raise PatternError("dangling backslash")
            subs[-1].append(("lit", pattern[i + 1]))
            i += 2
        elif c == "*":
            if i + 1 >= n:
                raise PatternError("dangling padding")
            subs[-1].append(("pad", pattern[i + 1]))
            i += 2
        elif c == ";":
            subs.append([])
            i += 1
        else:
            subs[-1].append(("sym", c))
            i += 1
    return subs


def _text(tokens):
    return "".join(c for kind, c in tokens if kind != "pad")


def _affixes(prefix, suffix, kind):
    pads = [("prefix", i) for i, t in enumerate(prefix) if t[0] == "pad"] + [("suffix", i) for i, t in enumerate(suffix) if t[0] == "pad"]
    pad_char = pad_pos = None
    if pads:
        if kind != "positive":
            raise PatternError(f"padding in {kind} subpattern")
        if len(pads) > 1:
            raise PatternError("multiple padding")
        where, i = pads[0]
        toks = prefix if where == "prefix" else suffix
        if i == 0:
            pad_pos = "before_" + where
        elif i == len(toks) - 1:
            pad_pos = "after_" + where
        else:
            raise PatternError("misplaced padding")
        pad_char = toks[i][1]
    signs = [c for kind, c in prefix + suffix if kind == "sym" and c in ("%", PERMILLE)]
    if len(signs) > 1:
        raise PatternError("multiple percent signs")
    scale = 0
    if signs:
        scale = 2 if signs[0] == "%" else 3
    return Affixes(_text(prefix), _text(suffix), pad_char, pad_pos, scale)


def _grouping(int_part):
    if "," not in int_part:
        return 0, 0
    if int_part.endswith(",") or ",," in int_part:
        raise PatternError("grouping size zero")
    groups = int_part.split(",")
    primary = sum(1 for c in groups[-1] if c in DIGIT_CHARS)
    secondary = sum(1 for c in groups[-2] if c in DIGIT_CHARS) if len(groups) > 2 else primary
    return primary, secondary


def _number(chars, exponent, exp_plus, exp_digits, written):
    if not any(c in DIGIT_CHARS for c in chars):
        raise PatternError("no digits in number part")
    part = NumberPart(written=written, sig="@" in chars, exponent=exponent, exp_plus=exp_plus, exp_digits=exp_digits)
    if exponent and "," in chars:
        raise PatternError("grouping not allowed with exponent")
    if part.sig:
        if exponent:
            raise PatternError("significant digits not allowed with exponent")
        bare = chars.replace(",", "")
        if any(c in DIGITS for c in bare) or "." in bare:
            raise PatternError("invalid significant digits pattern")
        core = bare.lstrip("#")
        at = len(core) - len(core.lstrip("@"))
        if core[at:].strip("#"):
            raise PatternError("invalid significant digits pattern")
        part.min_sig = at
        part.max_sig = len(core)
        part.primary, part.secondary = _grouping(chars)
        return part
    if chars.count(".") > 1:
        raise PatternError("multiple decimal separators")
    int_part, dot, frac = chars.partition(".")
    if "," in frac:
        raise PatternError("grouping separator in fraction part")
    digits = int_part.replace(",", "")
    if "#" in digits.lstrip("#"):
        raise PatternError("# after digit in integer part")
    if any(c in DIGITS for c in frac.lstrip(DIGITS)):
        raise PatternError("digit after # in fraction part")
    if any(c in "123456789" for c in chars):
        if exponent:
            raise PatternError("rounding increment not allowed with exponent")
        part.increment = Decimal(chars.replace(",", "").replace("#", "0"))
    if exponent and not digits:
        raise PatternError("exponent needs an integer digit")
    part.primary, part.secondary = _grouping(int_part)
    part.min_int = sum(1 for c in digits if c in DIGITS)
    part.int_digits = len(digits)
    part.engineering = exponent and "#" in digits
    part.min_frac = sum(1 for c in frac if c in DIGITS)
    part.max_frac = len(frac)
    part.trailing_dot = chars.endswith(".")
    return part


def _subpattern(tokens, kind):
    start = next((i for i, (kind, c) in enumerate(tokens) if kind == "sym" and c in NUMBER_CHARS), None)
    if start is None:
        raise PatternError("missing number part")
    j = start
    while j < len(tokens) and tokens[j][0] == "sym" and tokens[j][1] in NUMBER_CHARS:
        j += 1
    chars = "".join(c for _, c in tokens[start:j])
    exponent = exp_plus = False
    exp_digits = 0
    if j < len(tokens) and tokens[j] == ("sym", "E"):
        j += 1
        if j < len(tokens) and tokens[j] == ("sym", "+"):
            exp_plus = True
            j += 1
        while j < len(tokens) and tokens[j] == ("sym", "0"):
            exp_digits += 1
            j += 1
        if not exp_digits:
            raise PatternError("invalid exponent")
        exponent = True
    written = "".join(c for _, c in tokens[start:j])
    prefix, suffix = tokens[:start], tokens[j:]
    for token_kind, c in suffix:
        if token_kind == "sym" and c in NUMBER_CHARS:
            raise PatternError(f"unexpected {c} in suffix")
    affixes = _affixes(prefix, suffix, kind)
    number = _number(chars, exponent, exp_plus, exp_digits, written)
    return affixes, number


def _zero(tokens):
    """The zero subpattern: (affixes, number part), or a str when it has no number part."""
    if not any(kind == "sym" and c in NUMBER_CHARS for kind, c in tokens):
        if any(kind == "pad" for kind, _ in tokens):
            raise PatternError("padding in zero subpattern")
        return _text(tokens)
    return _subpattern(tokens, "zero")


def parse_pattern(pattern):
    """(positive affixes, number part, negative affixes or None, zero subpattern or None)."""
    if not isinstance(pattern, str):
        raise TypeError("a pattern is a str")
    subs = _tokenize(pattern)
    if len(subs) > 3:
        raise PatternError("too many subpatterns")
    if len(subs) >= 2 and not subs[1]:
        raise PatternError("empty negative subpattern")
    if len(subs) == 3 and not subs[2]:
        raise PatternError("empty zero subpattern")
    pos, number = _subpattern(subs[0], "positive")
    neg = _subpattern(subs[1], "negative")[0] if len(subs) >= 2 else None
    zero = _zero(subs[2]) if len(subs) == 3 else None
    return pos, number, neg, zero
