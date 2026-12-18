class ConfigError(Exception):
    """A configuration file that cannot be loaded."""

    def __init__(self, message, line=None):
        super().__init__(message if line is None else f"line {line}: {message}")
        self.line = line
