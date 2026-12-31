'use strict';

const { selectionOf } = require('./configured');
const { formatTokens, selectionCost } = require('./context');
const { hookId } = require('./hooks');
const { CHILD_SUFFIX, followRenames } = require('./repos');
const { combinedSelection, preserveAliases } = require('./selection');

const fields = ['enabled', 'excluded'];
const sorted = (ids) => [...new Set(ids)].sort();
const knownIds = (catalog) => new Set(catalog.plugins.flatMap((p) => [p.name, ...p.children.map((c) => c.id)]));

// Reuse the written spelling of each retained choice, even when two spellings are equivalent in this catalog.
// The shared alias rule gives newly written choices the spelling of an earlier choice where possible.
function writtenSelection(catalog, sources, next) {
  const known = knownIds(catalog);
  const kept = { enabled: [], excluded: [] };
  const added = { enabled: [], excluded: [] };
  for (const field of fields) {
    const wanted = new Set(next[field]);
    const retained = new Set();
    for (const source of sources) {
      for (const id of source?.[field] || []) {
        const resolved = known.has(id) ? id : followRenames(catalog, id);
        if (wanted.has(resolved)) {
          retained.add(resolved);
          kept[field].push(id);
        }
      }
    }
    added[field] = next[field].filter((id) => !retained.has(id));
  }
  const written = added.enabled.length || added.excluded.length ? preserveAliases(catalog, sources, added) : added;
  return { enabled: sorted([...kept.enabled, ...written.enabled]), excluded: sorted([...kept.excluded, ...written.excluded]) };
}

// The commands, agents and servers that plugin.json declares aren't items of the catalog. A plugin that has nothing
// else can only be kept whole.
const onlyWhole = (plugin) => !plugin.children.length &&
  ['commands', 'agents', 'mcpServers'].some((kind) => plugin.customPaths?.includes(kind));

function looksLikeChild(id) {
  for (let at = id.indexOf('/'); at >= 0; at = id.indexOf('/', at + 1)) {
    if (CHILD_SUFFIX.test(id.slice(at + 1))) {
      return true;
    }
  }
  return false;
}

// `usable(child)`, where a function takes it: whether the host loads an item. Without it, it loads every one.

// Capture the project's ordinary selection. Whole plugins with a known catalog become finite item lists
// unless the user chooses to keep following them or, in a host that loads every item, they have no items to list
// (onlyWhole). Such a list has the usable items, and those that were also ticked by themselves. Stored choices whose ids
// are absent still belong to the preset.
function snapshot(catalog, rawPreset, rawProject = null, follow = false, { usable } = {}) {
  const { user, project, eff } = selectionOf({ catalog, user: rawPreset, project: rawProject });
  const base = project ? combinedSelection(catalog, user, project) : user;
  const enabled = new Set(base.enabled);
  const excluded = new Set(base.excluded);
  const known = knownIds(catalog);
  const presetEnabled = new Set(user.enabled || []);
  // what was ticked by itself, also under a ticked plugin, where the combined selection doesn't keep it
  const ticked = new Set([...presetEnabled, ...(project?.enabled || [])]);
  for (const id of project?.disabled || []) {
    if (!known.has(id) && !presetEnabled.has(id) && looksLikeChild(id)) {
      excluded.add(id);
    }
  }
  for (const plugin of catalog.plugins) {
    const { name, children } = plugin;
    const { active, included, hooksDisabled } = eff.get(name);
    const hooks = hookId(plugin);
    if (active && hooksDisabled) {
      excluded.add(hooks);
    }
    if (!follow && (usable || !onlyWhole(plugin)) && enabled.delete(name)) {
      for (const child of children) {
        const { id } = child;
        if (!included.has(id)) {
          enabled.delete(id);
        } else if (!usable || usable(child) || ticked.has(id)) {
          enabled.add(id);
        }
        if (id !== hooks) {
          excluded.delete(id);
        }
      }
    }
  }
  return writtenSelection(catalog, [rawPreset, rawProject], { enabled: [...enabled], excluded: [...excluded] });
}

// A copy of a team's preset: what of it isn't a plugin or a usable item is dropped first, so that it never has one, also
// when it follows whole plugins.
function teamCopy(catalog, value, follow, { usable } = {}) {
  const kept = new Set(catalog.plugins.flatMap((p) => [p.name, ...p.children.filter((c) => !usable || usable(c)).map((c) => c.id)]));
  return snapshot(catalog, { ...value, enabled: value.enabled.filter((id) => kept.has(id)) }, null, follow, { usable });
}

// Whether the editor has a box for an item. One that the host doesn't load has one only when the preset names it, to take it
// out.
const hasRow = (child, enabled, usable) => !usable || usable(child) || enabled.has(child.id);

function unavailableIds(catalog, rawPreset) {
  const known = knownIds(catalog);
  const missing = (ids) => sorted(ids.filter((id) => !known.has(id) && !known.has(followRenames(catalog, id))));
  return { enabled: missing(rawPreset.enabled), excluded: missing(rawPreset.excluded) };
}

function editorRows(catalog, rawPreset, { usable } = {}) {
  const { user, eff } = selectionOf({ catalog, user: rawPreset });
  const enabled = new Set(user.enabled);
  const rows = [];
  for (const { name, children, neutral } of catalog.plugins) {
    rows.push({
      label: `Follow future items in ${name}`,
      detail: children.length || neutral ? 'Select current items separately below.' : 'Also activates this plugin while it has no items.',
      choice: 'follow', id: name, picked: enabled.has(name),
    });
    const { included } = eff.get(name);
    for (const child of children.filter((c) => hasRow(c, enabled, usable))) {
      rows.push({
        label: child.name,
        description: `${name} · ${child.kind === 'mcp' ? 'MCP server' : child.kind}`,
        choice: 'item', id: child.id, picked: included.has(child.id),
      });
    }
  }
  const unavailable = unavailableIds(catalog, rawPreset);
  for (const field of fields) {
    const action = field === 'enabled' ? 'selection' : 'exclusion';
    for (const id of unavailable[field]) {
      rows.push({
        label: `Keep unavailable ${action} ${id}`,
        detail: 'Keep this choice if it becomes available again.',
        choice: field, id, picked: true,
      });
    }
  }
  return rows;
}

function editedSelection(catalog, rawPreset, pickedRows, { usable } = {}) {
  const { user, eff } = selectionOf({ catalog, user: rawPreset });
  const enabled = new Set(user.enabled);
  const excluded = new Set(user.excluded);
  const chosen = (choice) => new Set(pickedRows.filter((row) => row.choice === choice).map((row) => row.id));
  const follows = chosen('follow');
  const items = chosen('item');
  const next = { enabled: [], excluded: [] };
  for (const { name, children } of catalog.plugins) {
    const follow = follows.has(name);
    if (follow) {
      next.enabled.push(name);
    }
    for (const child of children) {
      const { id } = child;
      if (!hasRow(child, enabled, usable)) {
        // without a box it isn't "unticked", which would be written as excluded: only what is written stays
        if (excluded.has(id)) {
          next.excluded.push(id);
        }
        continue;
      }
      const on = items.has(id);
      if (follow === enabled.has(name) && on === eff.get(name).included.has(id)) {
        // The unchanged choice may matter on a branch where the plugin's whole tick has another spelling.
        if (enabled.has(id)) {
          next.enabled.push(id);
        }
        if (excluded.has(id)) {
          next.excluded.push(id);
        }
      } else if (on !== follow) {
        next[follow ? 'excluded' : 'enabled'].push(id);
      }
    }
  }
  const written = writtenSelection(catalog, [rawPreset], next);
  for (const field of fields) {
    written[field] = sorted([...written[field], ...chosen(field)]);
  }
  return written;
}

const count = (n, kind) => `${n} ${kind}${n === 1 ? '' : 's'}`;

// What a preset holds, as numbers: the usable items it turns on, the others it turns on, the plugins that can only be
// kept whole, and its unavailable choices.
function counts(catalog, rawPreset, { usable } = {}) {
  const { eff } = selectionOf({ catalog, user: rawPreset });
  let items = 0;
  let others = 0;
  for (const { name, children } of catalog.plugins) {
    for (const child of children.filter((c) => eff.get(name).included.has(c.id))) {
      if (!usable || usable(child)) {
        items++;
      } else {
        others++;
      }
    }
  }
  const whole = usable ? 0 : catalog.plugins.filter((p) => onlyWhole(p) && eff.get(p.name).active).length;
  const { enabled, excluded } = unavailableIds(catalog, rawPreset);
  return { eff, items, others, whole, selections: enabled.length, exclusions: excluded.length };
}

function summary(catalog, rawPreset, options) {
  const { eff, items, whole, selections, exclusions } = counts(catalog, rawPreset, options);
  const cost = selectionCost(catalog, eff);
  const parts = items || !whole ? [count(items, 'item')] : [];
  if (whole) {
    parts.push(count(whole, 'whole plugin'));
  }
  parts.push(`~${formatTokens(cost.total)} tokens per chat`);
  if (selections) {
    parts.push(count(selections, 'unavailable selection'));
  }
  if (exclusions) {
    parts.push(count(exclusions, 'unavailable exclusion'));
  }
  return parts.join(' · ');
}

module.exports = {
  onlyWhole, snapshot, teamCopy, editorRows, editedSelection, onlyWhole, unavailableIds, counts, summary };
