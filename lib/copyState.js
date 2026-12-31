'use strict';

// Only keep an existing registration. A project's preset could have changed while its window
// was closed, so the first registration must wait for a successful sync. A busy repository
// defers the whole change. A failed projection that could still include an unticked item stops.
function keepsCopy({ entry, old, running, code }) {
  return !!old && running && code !== 'ECOPYLAYOUT' && code !== 'ESOURCEMISMATCH' && (code === null ||
    (old.ids.every((id) => entry.ids.includes(id)) && (!!old.hooksDisabled || !entry.hooksDisabled)));
}

function pluginProjection(p) {
  return [
    p.name, p.dir, p.neutral, p.children.map(({ id, kind, file, name, root }) => [id, kind, file, name, root]),
    p.mcpFiles, p.hasHookConfig, p.customPaths, p.declaredPaths,
  ];
}

function catalogKey(catalog) {
  return JSON.stringify([catalog.name, catalog.missing, catalog.neutral, catalog.renamed, catalog.plugins.map(pluginProjection)]);
}

module.exports = { keepsCopy, catalogKey };
