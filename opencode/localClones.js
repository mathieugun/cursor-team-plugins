'use strict';

// Local clones: the user's own folders, read where they are when a session loads and never copied, paused or given to
// git. resolved.json holds an entry for each one in use: { repoKey, repoName, formerNames?, dir }, and the ids that each
// project chose in them. To read one, its entry gets `setups`: the { preset, project } lists of those who ask.

const fs = require('fs');
const { readCatalog } = require('../lib/catalog');
const { selectionOfAll } = require('../lib/configured');
const { CHILD_SUFFIX, mergeCatalogs, repoOfId } = require('../lib/repos');
const { readStrictly } = require('../lib/strictRead');
const { linkError, linkOnDisk } = require('../lib/teamLinks');
const { placeInStorage } = require('./config');
const convert = require('./convert');
const effective = require('./effective');

// The entry of a clone.
function entryOf(desc) {
  return {
    repoKey: desc.key,
    repoName: desc.name,
    ...(desc.formerNames ? { formerNames: desc.formerNames } : {}),
    dir: desc.dir,
  };
}

// Whether a { preset, project } of the list has something ticked in the repository `name`: a clone that a project leaves out is
// not even read there. What the project leaves out of a plugin that it ticked itself is known only once the clone is read.
function ticksIn({ preset, project }, name) {
  const leftOut = (id) => project.excluded.some((out) =>
    id === out || (id.startsWith(`${out}/`) && CHILD_SUFFIX.test(id.slice(out.length + 1))));
  return [...preset.enabled.filter((id) => !leftOut(id)), ...project.enabled].some((id) => repoOfId(id) === name);
}

// The catalog of a clone, and `error`: why nothing of it may load, or ''. Its name is still read then, so that it keeps
// replacing the managed repository of the same name. The links are looked for after the read, which would follow one.
function readClone(dir, options) {
  if (!fs.existsSync(dir)) {
    return { catalog: null, error: `${dir} is not there` };
  }
  let catalog;
  try {
    catalog = readStrictly(() => readCatalog(dir, { ...options, view: 'opencode' }));
  } catch (err) {
    return { catalog: null, error: `cannot read ${dir}: ${err.message}` };
  }
  if (catalog.error) {
    return { catalog, error: catalog.error.message };
  }
  try {
    const link = linkOnDisk(dir, catalog.folders, { local: true });
    return { catalog, error: link === null ? '' : `in ${dir}, ${linkError(link).message}` };
  } catch (err) {
    return { catalog, error: `cannot check ${dir} for symbolic links: ${err.message}` };
  }
}

// What an entry gives for its `setups`: { items, listed }, the items with their text, in order, and the id and the
// state of everything in the clone, which only the settings page shows. What an item is and what it says come from one read of its file. Throws when the clone can't be loaded.
function readLocalItems(entry, storageRoot) {
  if (!entry.setups?.some((one) => ticksIn(one, entry.repoName))) {
    return { items: [], listed: [] };
  }
  // a path that was fine when it was published can lead into the storage since then
  if (placeInStorage(entry.dir, storageRoot) !== null) {
    throw new Error(`${entry.dir} is inside the folder where this plugin keeps its own files`);
  }
  const { catalog, error } = readClone(entry.dir, { keepText: true });
  if (error) {
    throw new Error(error);
  }
  const desc = { key: entry.repoKey, name: entry.repoName, kind: 'local', formerNames: entry.formerNames };
  const merged = mergeCatalogs([{ desc, catalog }]);
  const eff = selectionOfAll({ catalog: merged, setups: entry.setups });
  const plugins = effective.effectivePlugins({ plugins: merged.plugins, selection: eff });
  const items = plugins.flatMap((one) => {
    const children = new Map(one.plugin.children.map((c) => [c.id, c]));
    return effective.publishedItems(one).map((item) => {
      const child = children.get(item.id);
      // The catalog already read the agent text and the server entry.
      if (item.kind === 'mcp') {
        return { ...item, server: child.openCode.server };
      }
      return item.kind === 'agent' ? convert.agentContent(item, child.openCode.agent) : convert.withContent(item, child.text);
    });
  });
  return { items, listed: plugins.flatMap((one) => one.items.map(({ id, state, reason }) => [id, state, reason])) };
}

// The entries of the published list: { items, listed, failed }. One that can't be loaded doesn't stop the others.
function readAll(entries, storageRoot) {
  const out = { items: [], listed: [], failed: [] };
  for (const entry of Array.isArray(entries) ? entries : []) {
    try {
      const { items, listed } = readLocalItems(entry, storageRoot);
      out.items.push(...items);
      out.listed.push(...listed);
    } catch (err) {
      out.failed.push({ repoKey: entry?.repoKey, repoName: entry?.repoName, message: err.message, local: true });
    }
  }
  return out;
}

module.exports = { entryOf, ticksIn, readClone, readLocalItems, readAll };
