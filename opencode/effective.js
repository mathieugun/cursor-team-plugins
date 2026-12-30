'use strict';

// What is active in one repository: the one place that classifies its items, applies the user's selection and gives the
// order. The publication and the settings page both use it, each with the plugins it has read: those of the finished snapshot
// for the first, those of the clone for the second. What a project then loads (name collisions) isn't known here.

const convert = require('./convert');

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// plugins: those of one repository. selection: plugin id -> its entry in `selection.effective`.
// Returns them in order, as { plugin, items }. Each item, in order: id, kind, name, openCodeName, description, warnings, file,
// `selected` (what the user ticked) and `supported`; one that OpenCode can't load has a `reason`, and maybe a `state`.
// Reads the text of the items: wrap it in `readStrictly` when a failed read must be an error.
function effectivePlugins({ plugins, selection }) {
  return [...plugins]
    .sort((a, b) => compareText(a.pluginName, b.pluginName) || compareText(a.name, b.name))
    .map((plugin) => {
      const included = selection.get(plugin.name)?.included;
      const { supported, unsupported } = convert.classifyPlugin(plugin);
      const items = [
        ...supported.map(({ child, info }) => ({
          id: child.id,
          kind: info.kind,
          name: info.name,
          openCodeName: info.openCodeName,
          description: info.description,
          warnings: info.warnings,
          file: convert.itemFile(child),
          ...(info.context ? { context: info.context } : {}),
          ...(info.state ? { state: info.state } : {}),
          supported: true,
        })),
        ...unsupported.map((info) => ({ ...info, supported: false })),
      ].map((item) => ({ ...item, selected: Boolean(included?.has(item.id)) }));
      return { plugin, items: items.sort((a, b) => compareText(a.id, b.id)) };
    });
}

// The items to load among those of `effectivePlugins`.
function itemsToLoad(items) {
  return items.filter((item) => item.supported && item.selected);
}

// The items that a project loads, in the order in which they get their names (collisions.js): those of its lasting
// selection, then those that each temporary entry adds, so that an addition never takes a name from what the project had.
// effectives: of the whole catalog, or of the plugins that matter. lasting: the selection. entries: those of
// temporary.overlay.
function namingOrder(effectives, lasting, entries = []) {
  const all = effectives.flatMap(({ plugin, items }) => items.filter((item) => item.supported).map((item) => ({ plugin, item })));
  const taken = new Set();
  const out = [];
  const add = (one) => {
    if (!taken.has(one.item.id)) {
      taken.add(one.item.id);
      out.push(one.item);
    }
  };
  all.filter(({ plugin, item }) => lasting.get(plugin.name)?.included.has(item.id)).forEach(add);
  for (const entry of entries) {
    const ids = new Set(entry.ids);
    all.filter(({ plugin, item }) => ids.has(item.id) && entry.repositories.get(item.id) === plugin.repoKey).forEach(add);
  }
  return out;
}

// Those items as the published list has them. one: an entry of `effectivePlugins`.
function publishedItems({ plugin, items }) {
  return itemsToLoad(items).map((item) => ({
    id: item.id,
    repoKey: plugin.repoKey,
    repoName: plugin.repo,
    pluginId: plugin.name,
    pluginName: plugin.pluginName,
    kind: item.kind,
    name: item.name,
    openCodeName: item.openCodeName,
    description: item.description,
    file: item.file,
    ...(item.warnings.length > 0 ? { warnings: item.warnings } : {}),
  }));
}

module.exports = {
  effectivePlugins,
  itemsToLoad,
  namingOrder,
  publishedItems,
};
