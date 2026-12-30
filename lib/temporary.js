'use strict';

// Window-only additions. Entries hold the choices seen when adding, never a project snapshot or a reference
// to the contents of a preset. In particular a whole plugin doesn't opt into future children.
const { selectionOf } = require('./configured');
const { costDifference, formatTokens } = require('./context');
const { selectionChanges } = require('./presetActions');
const { CHILD_SUFFIX, followRenames } = require('./repos');
const { ownedBy } = require('./selection');

function entryOf(kind, key, label, source, plugins, include) {
  const ids = [];
  const repositories = new Map(); // id -> the key of the repository that supplied it
  for (const p of plugins) {
    const members = p.children.length ? p.children.map((c) => c.id) : [p.name];
    for (const id of members) {
      if (include(id, p)) {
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

function presetEntry(catalog, preset, team) {
  const { eff } = selectionOf({ catalog, user: team ? team.value : preset });
  return entryOf(team ? 'team' : 'personal', team ? [team.source.key, preset.name] : preset.id, preset.name,
    team ? `Team preset · ${team.source.name}` : 'Personal preset', catalog.plugins,
    (id, p) => id === p.name ? eff.get(p.name).active : eff.get(p.name).included.has(id));
}

function catalogEntry(plugin, item) {
  const { repo, displayName } = plugin;
  const target = { id: item ? item.id : plugin.name, repoKey: plugin.repoKey };
  if (item) {
    return {
      id: JSON.stringify(['item', plugin.repoKey, item.id]), kind: 'item', target, label: item.name,
      source: `${repo} · ${displayName} · ${item.kind === 'mcp' ? 'MCP server' : item.kind}`,
      ids: [item.id], repositories: new Map([[item.id, plugin.repoKey]]),
    };
  }
  return { ...entryOf('plugin', [plugin.repoKey, plugin.name], displayName, `Plugin · ${repo}`, [plugin], () => true), target };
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
    if (!p.children.length) {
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
    const { id: currentId, label, source } = owner ? catalogEntry(owner.plugin, owner.item) : entry;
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
      if (id === `${p.name}/hooks`) {
        e.hooksDisabled = false;
      }
    }
  }
  return { raw, lasting, suppliers, entries: current };
}

// The additions once the plugin or item `from` became `to` in the repository `repoKey` with no recorded rename to follow
// (a draft, renamed or moved to a repository). The same list when none has it.
function moveEntries(entries, from, to, repoKey, catalog = null) {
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
      belongs(id) ? [to + id.slice(from.length), repoKey] : [id, entry.repositories.get(id)]));
    const moved = { ...entry, ids: [...repositories.keys()], repositories };
    if (entry.target && belongs(entry.target.id)) {
      const id = to + entry.target.id.slice(from.length);
      moved.target = { id, repoKey };
      // its old name can be given to a new draft, which is another addition
      moved.id = JSON.stringify(entry.kind === 'item' ? ['item', repoKey, id] : ['plugin', [repoKey, id]]);
    }
    return moved;
  });
}

// What would actually disappear now, after other suppliers and lasting choices, from the registered items.
function withSavings(catalog, layer, active) {
  const { entries, suppliers, lasting } = layer;
  if (!entries.length) {
    return layer;
  }
  const on = [];
  const exclusive = new Map(entries.map((e) => [e.id, []]));
  for (const p of catalog.plugins) {
    for (const c of p.children) {
      if (active?.has(c.id)) {
        on.push(c);
        const sources = suppliers.get(c.id);
        if (sources?.length === 1 && !lasting.get(p.name).included.has(c.id)) {
          exclusive.get(sources[0].id).push(c);
        }
      }
    }
  }
  const difference = costDifference(on);
  return { ...layer, entries: entries.map((e) => ({ ...e, savings: Math.abs(difference(exclusive.get(e.id), -1)) })) };
}

// `allowed` is the effective selection if everything were selected, with pauses applied. Each candidate
// then looks up only its own items, even in a catalog with thousands of individual rows.
function picker(catalog, layer, allowed) {
  const active = [];
  const extra = new Map();
  for (const p of catalog.plugins) {
    for (const c of p.children) {
      if (allowed.get(p.name).included.has(c.id)) {
        if (layer.raw.get(p.name).included.has(c.id)) {
          active.push(c);
        } else {
          extra.set(c.id, c);
        }
      }
    }
  }
  const difference = costDifference(active);
  return (entry) => {
    const items = entry.ids.map((id) => extra.get(id)).filter(Boolean);
    const count = items.length;
    const tokens = formatTokens(difference(items));
    const detail = isAdded(layer.entries, entry) ? 'Already added in this window' :
      `+${count} item${count === 1 ? '' : 's'} · ~+${tokens} tokens per chat${count ? ' · ' + items.map((c) => c.name).join(', ') : ''}`;
    return { label: entry.label, description: entry.source, detail, entry };
  };
}

function review(catalog, layer, entry) {
  const after = overlay(catalog, layer.raw, [entry]);
  const { runsCommands, lines } = selectionChanges(catalog, layer.raw, after.raw);
  return { runsCommands, detail: lines.join('\n') };
}

module.exports = { presetEntry, catalogEntry, overlay, moveEntries, isAdded, withSavings, picker, review };
