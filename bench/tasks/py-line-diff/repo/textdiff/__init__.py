"""Line diffs in unified format and three-way merges, without difflib."""
from textdiff.diff import unified_diff
from textdiff.merge import merge3

__all__ = ["merge3", "unified_diff"]
