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
          file: child.file,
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

module.exports = {
  effectivePlugins,
  itemsToLoad,
};
