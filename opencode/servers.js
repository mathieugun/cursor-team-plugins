'use strict';

// The variables of a team MCP server, replaced in memory when a session loads it: OpenCode expands none in a server that a
// plugin gives it. The result can hold secrets: it goes to OpenCode only, never to a file, an answer or a log. Pure.

const path = require('path');

const VARIABLE = /\$\{([^}]*)\}/g;
const BARE = /^([A-Za-z_]\w*)(?::-([\s\S]*))?$/;
const PLUGIN_ROOT = 'CURSOR_PLUGIN_ROOT';

// The server with `change(text)` for every text that can name a variable; its other fields as they are.
function mapTexts(server, change) {
  const out = { ...server };
  for (const key of ['cwd', 'url']) {
    if (typeof out[key] === 'string') {
      out[key] = change(out[key]);
    }
  }
  if (Array.isArray(out.command)) {
    out.command = out.command.map(change);
  }
  for (const key of ['environment', 'headers']) {
    if (out[key]) {
      out[key] = Object.fromEntries(Object.entries(out[key]).map(([name, value]) => [name, change(value)]));
    }
  }
  return out;
}

// { server, missing }: `missing` names the variables that aren't set and have no default, once each. One pass: what a
// variable gives is never expanded again. What isn't a variable known here stays as it is written.
function expandServer(server, { env = {}, pluginDir, projectDir = '', home = '' }) {
  const known = new Map([
    [PLUGIN_ROOT, pluginDir],
    ['userHome', home],
    ['workspaceFolder', projectDir],
    ['workspaceFolderBasename', projectDir && path.basename(projectDir)],
    ['pathSeparator', path.sep],
    ['/', path.sep],
  ]);
  const missing = new Set();
  const read = (name) => (typeof env[name] === 'string' ? env[name] : undefined);
  const value = (written, inner) => {
    if (known.has(inner)) {
      return known.get(inner);
    }
    const name = inner.startsWith('env:') ? inner.slice('env:'.length) : '';
    if (name) {
      if (read(name) === undefined) {
        missing.add(name);
      }
      return read(name) ?? '';
    }
    const bare = BARE.exec(inner);
    if (!bare) {
      return written;
    }
    const [, own, byDefault] = bare;
    if (byDefault !== undefined) {
      return read(own) || byDefault;
    }
    if (read(own) === undefined) {
      missing.add(own);
    }
    return read(own) ?? written;
  };
  return { server: mapTexts(server, (text) => text.replace(VARIABLE, value)), missing: [...missing] };
}

// Whether the server runs or reads something in its plugin's folder, which is a new one after each update.
function usesPluginRoot(server) {
  let uses = false;
  mapTexts(server, (text) => {
    uses ||= text.includes(`\${${PLUGIN_ROOT}}`);
    return text;
  });
  return uses;
}

// The folder of the plugin whose opencode/mcp.json is `file`.
const pluginDirOf = (file) => path.dirname(path.dirname(file));

// `a`, `a and b`, `a, b and c`.
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(''));

module.exports = { expandServer, usesPluginRoot, pluginDirOf, listed };
