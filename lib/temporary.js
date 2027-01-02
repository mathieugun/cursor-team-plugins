'use strict';

// Temporary additions: of one window in Cursor, of one project of a running server in OpenCode. Entries hold the
// choices seen when adding, never a project snapshot or a reference to the contents of a preset. In particular a whole
// plugin doesn't opt into future children.
const { readPlugin } = require('./catalog');
const { selectionOf } = require('./configured');
const { costDifference, formatTokens } = require('./context');
const { hookId } = require('./hooks');
const { onlyWhole, unavailableIds } = require('./personal');
const { selectionChanges } = require('./presetActions');
const { CHILD_SUFFIX, followRenames } = require('./repos');
const { customize, findOwner, ownedBy } = require('./selection');
const setup = require('./setup');

// usable(child): for a host that can't load every item, so that one never comes on later because it becomes usable. A plugin
// without items has nothing to use then.
function entryOf(kind, key, label, source, plugins, include, usable) {
  const ids = [];
  const repositories = new Map(); // id -> the key of the repository that supplied it
  for (const p of plugins) {
    const members = p.children.length || p.neutral || usable ? p.children : [{ id: p.name }];
    for (const member of members) {
      const { id } = member;
      if (include(id, p) && (!usable || usable(member))) {
        ids.push(id);
        repositories.set(id, p.repoKey);
      }
    }
  }
  return { id: JSON.stringify([kind, key]), kind, label, source, ids, repositories };
}

// The plugin or item that an entry of kind `plugin` or `item` was made from, by its name of now.
function ownerIn(catalog, { kind, target }) {
  const id = target && followRenames(catalog, target.id);
  const plugin = target && catalog.plugins.find((p) =>
    p.repoKey === target.repoKey && (kind === 'plugin' ? p.name === id : p.children.some((c) => c.id === id)));
  return plugin && { plugin, item: plugin.children.find((c) => c.id === id) };
}

// unavailable: how many of the preset's choices the catalog doesn't have, for the picker.
function presetEntry(catalog, preset, team, { usable } = {}) {
  const value = team ? team.value : preset;
  const { eff } = selectionOf({ catalog, user: value });
  const entry = entryOf(team ? 'team' : 'personal', team ? [team.source.key, preset.name] : preset.id, preset.name,
    team ? `Team preset · ${team.source.name}` : 'Personal preset', catalog.plugins,
    (id, p) => id === p.name ? eff.get(p.name).active : eff.get(p.name).included.has(id), usable);
  return { ...entry, unavailable: unavailableIds(catalog, value).enabled.length };
}

// Where an item is in its plugin: what tells two of one name and kind apart.
const pathOf = (plugin, item) => item.id.slice(plugin.name.length + 1);

function catalogEntry(plugin, item, { usable } = {}) {
  const { repo, displayName } = plugin;
  const target = { id: item ? item.id : plugin.name, repoKey: plugin.repoKey };
  if (item) {
    const ids = !usable || usable(item) ? [item.id] : [];
    const twin = plugin.children.some((c) => c !== item && c.name === item.name && c.kind === item.kind);
    return {
      id: JSON.stringify(['item', plugin.repoKey, item.id]), kind: 'item', target, label: item.name,
      source: [repo, displayName, item.kind === 'mcp' ? 'MCP server' : item.kind, twin && pathOf(plugin, item)].filter(Boolean).join(' · '),
      ids, repositories: new Map(ids.map((id) => [id, plugin.repoKey])),
    };
  }
  return { ...entryOf('plugin', [plugin.repoKey, plugin.name], displayName, `Plugin · ${repo}`, [plugin], () => true, usable), target };
}

// Whether what `entry` offers was added already, also under an earlier name. entries: those of overlay.
const isAdded = (entries, entry) => entries.some((e) => (e.currentId || e.id) === entry.id);

// Match the ids in the repository that supplied them, through the renames it recorded as for a lasting choice. An
// unloaded repository can be replaced by another of the same name. An empty plugin id stops matching once there are
// individual items. The entries returned have the ids, the label and the source of now, for the rows. Their `id` stays that of
// the addition, and `currentId` is the one that adding the same thing now would give.
function overlay(catalog, lasting, entries) {
  const suppliers = new Map();
  if (!entries.length) {
    return { raw: lasting, lasting, suppliers, entries };
  }
  const available = new Map();
  for (const p of catalog.plugins) {
    if (!p.children.length && !p.neutral) {
      available.set(p.name, p);
    }
    for (const c of p.children) {
      available.set(c.id, p);
    }
  }
  const raw = new Map(lasting);
  const current = entries.map((entry) => {
    const repositories = new Map();
    for (const old of entry.ids) {
      const id = available.has(old) ? old : followRenames(catalog, old);
      const repoKey = entry.repositories.get(old);
      const matches = available.get(id)?.repoKey === repoKey;
      repositories.set(matches ? id : old, repoKey);
    }
    const owner = ownerIn(catalog, entry);
    const { id: currentId, label, source } = owner ? catalogEntry(owner.plugin, owner.item) : { ...entry, id: entry.currentId || entry.id };
    return { ...entry, currentId, label, source, ids: [...repositories.keys()], repositories };
  });
  for (const entry of current) {
    for (const id of entry.ids) {
      const p = available.get(id);
      if (!p || entry.repositories.get(id) !== p.repoKey) {
        continue;
      }
      if (!suppliers.has(id)) {
        suppliers.set(id, []);
      }
      suppliers.get(id).push(entry);
      let e = raw.get(p.name);
      if (e === lasting.get(p.name)) {
        e = { ...e, active: true, included: new Set(e.included) };
        raw.set(p.name, e);
      }
      if (id !== p.name) {
        e.included.add(id);
      }
      e.full = e.included.size === p.children.length;
      if (id === hookId(p)) {
        e.hooksDisabled = false;
      }
    }
  }
  return { raw, lasting, suppliers, entries: current };
}

// The additions once the plugin or item `from` became `to` in the repository `repoKey` with no recorded rename to follow
// (a draft, renamed or moved to a repository). The same list when none has it.
function moveEntries(entries, from, to, repoKey, catalog = null, move = (id) => to + id.slice(from.length)) {
  const allIds = [...new Set(entries.flatMap((entry) => [
    ...entry.ids, ...(entry.target ? [entry.target.id] : []),
  ]))];
  const hasStoredChild = (parent) => allIds.some((x) => x !== parent && x.startsWith(`${parent}/`) && CHILD_SUFFIX.test(x.slice(parent.length + 1)));
  const belongs = (id) => {
    if (id === from) {
      return true;
    }
    if (catalog) {
      const owned = ownedBy(catalog, from, id, [...allIds, from]);
      if (owned && hasStoredChild(id)) {
        throw new Error(`Ownership of ${id} is ambiguous: it matches both an item of ${from} and a plugin with its own items.`);
      }
      return owned;
    }
    if (!id.startsWith(`${from}/`) || !CHILD_SUFFIX.test(id.slice(from.length + 1))) {
      return false;
    }
    if (hasStoredChild(id)) {
      throw new Error(`Ownership of ${id} is ambiguous: it matches both an item of ${from} and a plugin with its own items.`);
    }
    return !allIds.some((other) => other !== from && other !== id && id.startsWith(`${other}/`) && CHILD_SUFFIX.test(id.slice(other.length + 1)));
  };
  if (!entries.some((entry) => entry.ids.some(belongs))) {
    return entries;
  }
  return entries.map((entry) => {
    const repositories = new Map(entry.ids.map((id) =>
      belongs(id) ? [move(id), repoKey] : [id, entry.repositories.get(id)]));
    const moved = { ...entry, ids: [...repositories.keys()], repositories };
    if (entry.target && belongs(entry.target.id)) {
      const id = move(entry.target.id);
      moved.target = { id, repoKey };
      // its old name can be given to a new draft, which is another addition
      moved.id = JSON.stringify(entry.kind === 'item' ? ['item', repoKey, id] : ['plugin', [repoKey, id]]);
    }
    return moved;
  });
}

// Entry id -> the items that would go if that entry went now: of those in `active`, the ones that it alone supplies and that
// no lasting choice has.
function onlyFrom(catalog, layer, active) {
  const { entries, suppliers, lasting } = layer;
  const only = new Map(entries.map((e) => [e.id, []]));
  for (const p of catalog.plugins) {
    for (const c of p.children) {
      const sources = active?.has(c.id) ? suppliers.get(c.id) : null;
      if (sources?.length === 1 && !lasting.get(p.name).included.has(c.id)) {
        only.get(sources[0].id).push(c);
      }
    }
  }
  return only;
}

// What would actually disappear now, after other suppliers and lasting choices, from the registered items.
function withSavings(catalog, layer, active) {
  const { entries } = layer;
  if (!entries.length) {
    return layer;
  }
  const on = catalog.plugins.flatMap((p) => p.children.filter((c) => active?.has(c.id)));
  const exclusive = onlyFrom(catalog, layer, active);
  const difference = costDifference(on);
  return { ...layer, entries: entries.map((e) => ({ ...e, savings: Math.abs(difference(exclusive.get(e.id), -1)) })) };
}

const REVIEW = 'waiting for your review';
const NOT_LOADED = 'not loaded yet';
const NOTHING = 'No available items';
const SECTIONS = [['available', 'Available to add'], ['blocked', 'Can\'t come on now'], ['active', 'Already active']];

// Whether what plugin.json declares has anything in it: a declaration can be empty, or name a file that isn't there.
const declaresItems = (plugin) => onlyWhole(plugin) && readPlugin(plugin.dir, { includeDeclared: true }).children.length > 0;

// (entry, reasonOf) => what adding it would do now: { group, extra, whole, blocked }. extra: the items that would come on. whole:
// the same of plugins without items, which only have what plugin.json declares. blocked: { id, plugin, item, reason } of what
// can't, chosen already or not. What is left is active, also an item that nothing chooses any more and that is still loaded. A choice
// that adds nothing is `active` only without anything blocked. loaded: the ids in use, plugins too where one can be used
// without items; null while that isn't known. reasonOf(id, plugin): why it can't come on, else ''.
function choices(catalog, layer, loaded) {
  const owners = new Map(catalog.plugins.flatMap((plugin) => [
    [plugin.name, { plugin }], ...plugin.children.map((item) => [item.id, { plugin, item }]),
  ]));
  const filled = new Map(); // plugin id -> declaresItems, read from the disk once
  const isEmpty = (plugin) => {
    if (!filled.has(plugin.name)) {
      filled.set(plugin.name, declaresItems(plugin));
    }
    return !filled.get(plugin.name);
  };
  return (entry, reasonOf) => {
    const extra = [];
    const whole = [];
    const blocked = [];
    for (const id of entry.ids) {
      const { plugin, item } = owners.get(id);
      const { active, included } = layer.raw.get(plugin.name);
      const chosen = item ? included.has(id) : active;
      const reason = (!item && isEmpty(plugin) && 'has no items') || reasonOf(id, plugin)
        || (chosen && loaded && !loaded.has(id) && NOT_LOADED);
      if (reason) {
        blocked.push({ id, plugin, item, reason });
      } else if (!chosen && !loaded?.has(id)) {
        (item ? extra : whole).push(item || plugin);
      }
    }
    const nothing = blocked.length > 0 || entry.ids.length === 0 ? 'blocked' : 'active';
    return { group: extra.length + whole.length > 0 ? 'available' : nothing, extra, whole, blocked };
  };
}

// The rows ({ group, entry }) as both pickers list them: without what was added already, by section, each in the order given.
// `section` is the heading of a row.
function arrange(layer, rows) {
  const left = rows.filter(({ entry }) => !isAdded(layer.entries, entry));
  return SECTIONS.flatMap(([group, section]) => left.filter((row) => row.group === group).map((row) => ({ ...row, section })));
}

// Cursor's rows. allowed: the effective selection if everything were selected, with pauses applied. Each candidate then looks
// up only its own items, even in a catalog with thousands of individual rows. loaded: as for `choices`.
function picker(catalog, layer, allowed, loaded = null) {
  const on = (p, c) => (loaded ? loaded.has(c.id) : allowed.get(p.name).included.has(c.id) && layer.raw.get(p.name).included.has(c.id));
  const active = catalog.plugins.flatMap((p) => p.children.filter((c) => on(p, c)));
  const difference = costDifference(active);
  const choice = choices(catalog, layer, loaded);
  const reasonOf = (id, plugin) => {
    const { active: whole, included } = allowed.get(plugin.name);
    return (plugin.children.length ? included.has(id) : whole) ? '' : REVIEW;
  };
  return (entry) => {
    const { group, extra, whole, blocked } = choice(entry, reasonOf);
    const count = extra.length;
    const waiting = [...new Set(blocked.map((one) => one.reason))].map((reason) => {
      // the row of one item, or of a plugin without items, has that name already
      const names = blocked.filter((one) => one.reason === reason && entry.kind !== 'item' && (one.item || entry.kind !== 'plugin'))
        .map((one) => one.item?.name || one.plugin.displayName);
      return `${reason[0].toUpperCase()}${reason.slice(1)}${names.length ? `: ${names.join(', ')}` : ''}`;
    });
    const detail = [
      ...(count ? [`+${count} item${count === 1 ? '' : 's'}`, `~+${formatTokens(difference(extra))} tokens per chat`, extra.map((c) => c.name).join(', ')] : []),
      ...(whole.length ? [`Turns on what plugin.json declares${entry.kind === 'plugin' ? '' : `: ${whole.map((p) => p.displayName).join(', ')}`}`] : []),
      ...(group === 'active' ? ['Already active'] : []),
      ...waiting,
      ...(entry.ids.length ? [] : [NOTHING]),
      ...(entry.unavailable ? [`${entry.unavailable} unavailable`] : []),
    ].join(' · ');
    return { label: entry.label, description: entry.source, detail, entry, group };
  };
}

// The items of an entry, as the rows of the list show them: { key, plugin, item, pause, kept }. plugin and item: those that
// the entry supplies now, else undefined. kept: a lasting choice has it too. temporary: { lasting, suppliers } of overlay.
function temporaryMembers({ catalog, paused, temporary }, entry) {
  const { lasting, suppliers } = temporary;
  const owners = new Map(catalog.plugins.flatMap((plugin) => [
    [plugin.name, { plugin }], ...plugin.children.map((item) => [item.id, { plugin, item }]),
  ]));
  return entry.ids.map((key) => {
    const current = suppliers.get(key)?.some((one) => one.id === entry.id);
    const { plugin, item } = (current && owners.get(key)) || {};
    const kept = item ? lasting.get(plugin.name)?.included.has(key) : lasting.get(key)?.active;
    return { key, plugin, item, pause: paused.get(key) || paused.get(plugin?.name), kept };
  });
}

// Writes the lasting choice of the item `id` for the project `key`, when an addition supplies it and it isn't in the lasting
// selection. It may be selected already and paused: keeping it must never count as a review.
function keepItem(data, key, catalog, entries, id) {
  const now = setup.setupOf(data, key);
  const { eff } = selectionOf({ catalog, user: now.preset, project: now.project });
  const layer = overlay(catalog, eff, entries);
  const owner = findOwner(catalog, id);
  if (owner?.child && layer.suppliers.has(id) && !layer.lasting.get(owner.plugin.name).included.has(id)) {
    setup.setProjectChoices(data, key, catalog, customize(catalog, setup.normalizedSetup(catalog, now).project, id, true));
  }
}

function review(catalog, layer, entry) {
  const after = overlay(catalog, layer.raw, [entry]);
  const { runsCommands, lines } = selectionChanges(catalog, layer.raw, after.raw);
  return { runsCommands, detail: lines.join('\n') };
}

module.exports = {
  presetEntry, catalogEntry, overlay, moveEntries, isAdded, onlyFrom, withSavings, REVIEW, NOTHING, choices, arrange, picker, temporaryMembers,
  keepItem, review,
};
