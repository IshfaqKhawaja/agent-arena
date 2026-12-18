'use strict';
const { parse } = require('./toml');
const { stringify } = require('./stringify');
const { TomlError } = require('./errors');

module.exports = { parse, stringify, TomlError };
