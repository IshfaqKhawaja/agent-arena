"""python -m textdiff.cli OLD NEW: print a unified diff of two files."""
import sys

from textdiff.diff import unified_diff
from textdiff.lines import read_lines


def main(argv=None):
    old, new = (argv or sys.argv[1:])[:2]
    sys.stdout.write(unified_diff(read_lines(old), read_lines(new), a_name=old, b_name=new))


if __name__ == "__main__":
    main()
