"""Load our INI-style configuration files into nested dicts."""
from iniconf.errors import ConfigError
from iniconf.parser import load

__all__ = ["ConfigError", "load"]
