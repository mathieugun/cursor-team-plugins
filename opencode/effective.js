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
  publishedItems,
};
