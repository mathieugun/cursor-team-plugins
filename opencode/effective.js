'use strict';

// What is active in one repository: the one place that classifies its items, applies the user's selection and gives the
// order. The publication and the settings page both use it, each with the plugins it has read: those of the finished snapshot
// for the first, those of the clone for the second. Then the names: what a project loads of them (`runningNames`).

const { resolveCollisions } = require('./collisions');
const convert = require('./convert');

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// plugins: those of one repository. selection: plugin id -> its entry in `selection.effective`.
// Returns them in order, as { plugin, items }. Each item, in order: id, kind, name, openCodeName, label (of a skill), description, warnings, file,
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
          ...(info.label ? { label: info.label } : {}),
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

const nameKey = (item) => `${item.kind} ${item.openCodeName || item.name}`;

// What a list calls an item: both names where they differ. An agent's OpenCode version can name it otherwise than its file, and
// OpenCode lists it by that name. A skill has its ID, and the label that its file gives it.
function shownName({ kind, name, openCodeName, label }) {
  const [first, second] = kind === 'skill' ? [openCodeName || name, label] : [name, kind === 'agent' && openCodeName];
  return second && second !== first ? `${first} (${second})` : first;
}

// Agent or skill id -> its shown name. The OpenCode name is that of the version that runs (published: as `runningNames` takes it), so
// that an update that waits doesn't rename it; for one without any, that of the clone when it can load. None while what
// runs can't be told (`unread`).
function shownNames({ published, effectives }) {
  const versions = new Map(published.flatMap(({ items }) => items.map((item) => [item.id, item])));
  const names = new Map();
  for (const item of effectives.flatMap(({ items }) => items).filter((one) => one.kind === 'agent' || one.kind === 'skill')) {
    const runs = versions.get(item.id);
    const named = (runs?.supported && runs) || (item.supported && !runs?.unread && item);
    if (named) {
      names.set(item.id, shownName({ ...item, openCodeName: named.openCodeName, label: named.label }));
    }
  }
  return names;
}

// The catalog with those names, for the labels that lib/ makes from it. A copy, only to display: what is published, classified
// or given to git keeps the names of the files.
function shownCatalog(merged, names) {
  const renamed = (child) => (names.has(child.id) ? { ...child, name: names.get(child.id) } : child);
  return { ...merged, plugins: merged.plugins.map((plugin) => ({ ...plugin, children: plugin.children.map(renamed) })) };
}

// The names of the versions that a publication would load, which every view of a project uses: while an update waits for a
// review, its name and permissions aren't those that run. published: the items of manager.js `asPublished`; effectives: those
// of the clones; own: { builtins, local } of the project. Returns:
// versions: item id -> its version. A changed item can run in its last accepted one; one without any waits, and takes no name.
// unread: the ids of the items of repositories that can't be verified. position: item id -> its place in the order.
// taken(lasting, entries, ids): item id -> its collision with that selection and those additions, also of the `ids` that wait.
function runningNames({ published, effectives, own }) {
  const items = published.flatMap((one) => one.items);
  const position = new Map(items.map((item, i) => [item.id, i]));
  const versions = new Map(items.filter((item) => item.supported).map((item) => [item.id, item]));
  const unread = new Set(items.filter((item) => item.unread).map((item) => item.id));
  const inClone = new Map(effectives.flatMap(({ plugin, items: all }) => all.map((item) => [item.id, { plugin, item }])));
  const sameName = new Map(); // name key -> the versions that have it, each as an entry of `published`
  for (const item of versions.values()) {
    const key = nameKey(item);
    if (!sameName.has(key)) {
      sameName.set(key, []);
    }
    sameName.get(key).push({ plugin: inClone.get(item.id).plugin, items: [item] });
  }
  // Accepting one that waits wouldn't help when another would still have its name: it is looked up as if it alone were accepted.
  const waiting = (id, lasting, entries) => {
    const { plugin, item } = inClone.get(id);
    const same = [...(sameName.get(nameKey(item)) || []), { plugin, items: [{ ...item, supported: true }] }]
      .sort((a, b) => position.get(a.items[0].id) - position.get(b.items[0].id));
    return resolveCollisions({ items: namingOrder(same, lasting, entries), ...own }).collisions.get(id);
  };
  const taken = (lasting, entries, ids) => {
    const { collisions } = resolveCollisions({ items: namingOrder(published, lasting, entries), ...own });
    for (const id of ids) {
      const collision = versions.has(id) || unread.has(id) || !inClone.get(id)?.item.supported ? null : waiting(id, lasting, entries);
      if (collision) {
        collisions.set(id, collision);
      }
    }
    return collisions;
  };
  return { versions, unread, position, waiting, taken };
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
  nameKey,
  shownName,
  shownNames,
  shownCatalog,
  runningNames,
  publishedItems,
};
