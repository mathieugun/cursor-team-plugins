'use strict';

const { selectionOf } = require('./configured');
const { formatTokens, selectionCost } = require('./context');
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

// Capture the project's ordinary selection. Whole plugins with a known catalog become finite item lists
// unless the user chooses to keep following them or they have no items to list (onlyWhole). Stored choices whose ids are
// absent still belong to the preset.
function snapshot(catalog, rawPreset, rawProject = null, follow = false) {
  const { user, project, eff } = selectionOf({ catalog, user: rawPreset, project: rawProject });
  const base = project ? combinedSelection(catalog, user, project) : user;
  const enabled = new Set(base.enabled);
  const excluded = new Set(base.excluded);
  const known = knownIds(catalog);
  const presetEnabled = new Set(user.enabled || []);
  for (const id of project?.disabled || []) {
    if (!known.has(id) && !presetEnabled.has(id) && looksLikeChild(id)) {
      excluded.add(id);
    }
  }
  for (const plugin of catalog.plugins) {
    const { name, children } = plugin;
    const { active, included, hooksDisabled } = eff.get(name);
    const hooks = `${name}/hooks`;
    if (active && hooksDisabled) {
      excluded.add(hooks);
    }
    if (!follow && !onlyWhole(plugin) && enabled.delete(name)) {
      for (const { id } of children) {
        if (included.has(id)) {
          enabled.add(id);
        } else {
          enabled.delete(id);
        }
        if (id !== hooks) {
          excluded.delete(id);
        }
      }
    }
  }
  return writtenSelection(catalog, [rawPreset, rawProject], { enabled: [...enabled], excluded: [...excluded] });
}

function unavailableIds(catalog, rawPreset) {
  const known = knownIds(catalog);
  const missing = (ids) => sorted(ids.filter((id) => !known.has(id) && !known.has(followRenames(catalog, id))));
  return { enabled: missing(rawPreset.enabled), excluded: missing(rawPreset.excluded) };
}

function editorRows(catalog, rawPreset) {
  const { user, eff } = selectionOf({ catalog, user: rawPreset });
  const enabled = new Set(user.enabled);
  const rows = [];
  for (const { name, children } of catalog.plugins) {
    rows.push({
      label: `Follow future items in ${name}`,
      detail: children.length ? 'Select current items separately below.' : 'Also activates this plugin while it has no items.',
      choice: 'follow', id: name, picked: enabled.has(name),
    });
    const { included } = eff.get(name);
    for (const child of children) {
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

function editedSelection(catalog, rawPreset, pickedRows) {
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
    for (const { id } of children) {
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

function summary(catalog, rawPreset) {
  const { eff } = selectionOf({ catalog, user: rawPreset });
  const items = [...eff.values()].reduce((sum, e) => sum + e.included.size, 0);
  const whole = catalog.plugins.filter((p) => onlyWhole(p) && eff.get(p.name).active).length;
  const cost = selectionCost(catalog, eff);
  const parts = items || !whole ? [count(items, 'item')] : [];
  if (whole) {
    parts.push(count(whole, 'whole plugin'));
  }
  parts.push(`~${formatTokens(cost.total)} tokens per chat`);
  const { enabled, excluded } = unavailableIds(catalog, rawPreset);
  if (enabled.length) {
    parts.push(count(enabled.length, 'unavailable selection'));
  }
  if (excluded.length) {
    parts.push(count(excluded.length, 'unavailable exclusion'));
  }
  return parts.join(' · ');
}

module.exports = { snapshot, editorRows, editedSelection, onlyWhole, summary };
