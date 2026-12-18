'use strict';

/** A TOML document that cannot be read. `line` is the 1-based line where the error was found. */
class TomlError extends Error {
  constructor(message, line) {
    super(`${message} (line ${line})`);
    this.name = 'TomlError';
    this.line = line;
  }
}

module.exports = { TomlError };
