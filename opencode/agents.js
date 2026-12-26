'use strict';

// The permission rules of a team agent, as OpenCode gets them from this plugin. Pure.
// An agent given through `ctx.agent.transform` doesn't go through what OpenCode does to an agent file, or to the order of
// its rules: this is done here (OpenCode 2.6.7, docs/code-shape.md).

const path = require('path');
const { foldName } = require('../lib/fsUtil');

// The actions whose resource OpenCode takes `~` and `$HOME` in for the home folder: without it, a deny would not apply.
const PATH_ACTIONS = new Set(['external_directory', 'read', 'edit']);
// The action names that OpenCode renames when it reads an agent file.
const RENAMED = new Map([
  ['experimental_image_generate', 'generate_image'],
  ['experimental_video_generate', 'generate_video'],
]);
// What OpenCode's browser plugin adds at the end of every agent's list.
const BROWSER_DENIALS = [
  { action: 'browser', resource: '*', effect: 'deny' },
  { action: 'skill', resource: 'browser', effect: 'deny' },
];

function inHome(resource, home) {
  if (resource === '~' || resource === '$HOME') {
    return home;
  }
  const rest = /^(?:~\/|\$HOME[/\\])([\s\S]*)$/.exec(resource)?.[1];
  return rest === undefined ? resource : (path.posix.isAbsolute(home) ? path.posix : path.win32).join(home, rest);
}

// The rules of an agent file, as OpenCode reads them.
function fileRules(permissions, home) {
  return permissions.map(({ action, resource, effect }) => {
    const name = RENAMED.get(action) || action;
    return { action: name, resource: PATH_ACTIONS.has(name) ? inHome(resource, home) : resource, effect };
  });
}

const slashed = (value) => value.replace(/\\/g, '/');
const wildcard = (pattern) => slashed(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
const toRegExp = (source, platform) => new RegExp(`^${source}$`, platform === 'win32' ? 'si' : 's');

// OpenCode's wildcard: `*` is any text, `?` any character, and a trailing ` *` can be left out.
function matches(text, pattern, platform) {
  const source = wildcard(pattern);
  return toRegExp(source.endsWith(' .*') ? `${source.slice(0, -3)}( .*)?` : source, platform).test(slashed(text));
}

// Whether a rule's resource matches everything below `folder`: it ends with `*`, and what comes before that matches the start.
const coversFolder = (resource, folder, platform) => resource.endsWith('*')
  && toRegExp(wildcard(resource), platform).test(`${slashed(folder)}/`);

// Whether it may match something below `folder`, by its text before the first wildcard.
function mayReach(resource, folder, platform) {
  const fold = (value) => (platform === 'win32' ? foldName(slashed(value)) : slashed(value));
  const [start, below] = [fold(resource).split(/[*?]/)[0], `${fold(folder)}/`];
  return start.startsWith(below) || below.startsWith(start);
}

// `rules` (the agent's own) with an `external_directory` allow for each folder, where the agent would ask for all of it, and
// never where it denies. defaults: the rules before them in OpenCode's list. The last matching rule wins, so each allow goes
// right after the rule that asks for the whole folder: the more specific rules that follow still apply. A folder with a
// wildcard in its name, or a backslash that isn't a separator, can't be named in a rule without opening others: it stays as it is.
function allowFolders({ defaults, rules, folders, platform = process.platform }) {
  const out = [...rules];
  for (const folder of folders.filter((f) => !(platform === 'win32' ? /[*?]/ : /[*?\\]/).test(f))) {
    const all = [...defaults, ...out];
    const about = (r) => matches('external_directory', r.action, platform);
    const covering = all.findLastIndex((r) => about(r) && coversFolder(r.resource, folder, platform));
    const asks = covering === -1 || all[covering].effect === 'ask';
    // the allow comes after all of `defaults`: a deny there, for a part of the folder, would be lost
    const lost = defaults.slice(covering + 1).some((r) => about(r) && r.effect === 'deny' && mayReach(r.resource, folder, platform));
    if (asks && !lost) {
      const allow = { action: 'external_directory', resource: path.join(folder, '*'), effect: 'allow' };
      out.splice(Math.max(covering - defaults.length + 1, 0), 0, allow);
    }
  }
  return out;
}

const isSame = (a, b) => a.action === b.action && a.resource === b.resource && a.effect === b.effect;

// `list` without the first run of `block` in it.
function without(list, block) {
  const at = list.findIndex((_, i) => block.every((rule, j) => list[i + j] && isSame(rule, list[i + j])));
  return at === -1 || block.length === 0 ? [...list] : [...list.slice(0, at), ...list.slice(at + block.length)];
}

// Appends the team's rules to a list that OpenCode has applied the user's settings to. The browser denials that OpenCode
// puts at the end stay last: after `* allow` or `skill * allow`, the agent would have the browser back.
function appendBeforeDenials(list, rules) {
  const left = [...BROWSER_DENIALS];
  let end = list.length;
  while (end > 0) {
    const found = left.findIndex((denial) => isSame(denial, list[end - 1]));
    if (found === -1) {
      break;
    }
    left.splice(found, 1);
    end--;
  }
  const denials = list.splice(end);
  list.push(...rules.map((r) => ({ ...r })), ...denials);
}

module.exports = { fileRules, matches, allowFolders, appendBeforeDenials, without };
