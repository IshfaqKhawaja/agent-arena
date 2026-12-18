"""Reading files as lists of lines that keep their line endings."""


def read_lines(path):
    with open(path, encoding="utf-8", newline="") as f:
        return f.read().splitlines(keepends=True)
