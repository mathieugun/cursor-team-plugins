'use strict';

// The rules for the names of plugins, items, presets and MCP servers. No dependency: lib/presets.js and lib/invite.js
// need the rules without lib/authoring.js (which requires lib/catalog.js, which requires lib/presets.js).

const NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NAME_RULE = 'Use lowercase letters, digits, hyphens and dots, starting and ending with a letter or digit (at most 64 characters).';
const SERVER_RULE = 'Use letters, digits, dots, hyphens and underscores, starting with a letter or digit (at most 64 characters).';

function nameError(name) {
  return name.length <= 64 && NAME.test(name) ? '' : NAME_RULE;
}

function serverNameError(name) {
  return name.length <= 64 && SERVER_NAME.test(name) ? '' : SERVER_RULE;
}

module.exports = { NAME_RULE, SERVER_RULE, nameError, serverNameError };
