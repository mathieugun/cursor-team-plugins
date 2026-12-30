'use strict';

// What the panel of a project shows above and beside Catalog: what runs (Active items), the project's own choices, what needs
// attention and the counts of repositories and plugins. From the answer of getState and what the project gave to OpenCode.

const { redactUrls } = require('../lib/remoteErrors');
const { buildCustomizationsNode, groupItems, scriptLine } = require('../lib/setupTree');
const { ACCEPT_SCOPE, connectionNote, difference } = require('./gui/tree');

const GONE = 'It is no longer in the repository. It stops when the repository can be published again.';
const STILL = 'Unticked, but still loaded until the plugins are published again.';
const BEFORE = 'An update changed it: the version you accepted before is used until you accept the new one.';

const lines = (...parts) => parts.filter(Boolean).join('\n');
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// Item id -> { item, plugin, unusable }, of every row of Catalog.
function indexOf(plugins) {
  return new Map(plugins.flatMap((plugin) => [
    ...plugin.items.map((item) => [item.id, { item, plugin, unusable: false }]),
    ...plugin.unsupported.map((item) => [item.id, { item, plugin, unusable: true }]),
  ]));
}

// One entry per loaded item. currentIds: the ids that items given to OpenCode have now (manager.js).
function loadedEntries({ index, loadedItems, currentIds }) {
  const entries = new Map();
  for (const ref of loadedItems) {
    // one by one: a repository that was renamed, or two of one name, must keep their own
    const [now] = currentIds([ref]);
    const found = index.get(now);
    if (found) {
      entries.set(found.item.id, { found, ref });
    } else {
      entries.set(`${ref.repoKey}|${ref.id}`, { found: null, ref });
    }
  }
  return entries;
}

function activeItem(key, { found, ref }, { preset, choices, pausedScripts }) {
  if (!found) {
    return {
      key, id: ref.id, kind: ref.kind, name: ref.name || ref.id, repo: ref.repoName || '', plugin: ref.pluginName || '',
      note: '', checked: false, openable: false, gone: true,
      help: lines(ref.pluginName && `Plugin: ${ref.pluginName}`, ref.repoName && `Repository: ${ref.repoName}`, GONE),
    };
  }
  const { item, plugin, unusable } = found;
  const scripts = pausedScripts.filter((s) => s.skill === item.id);
  const added = choices.enabled.includes(item.id) || choices.enabled.includes(plugin.id);
  const before = item.selected && (item.paused || unusable);
  return {
    key, id: item.id, kind: item.kind, name: item.name, repo: plugin.repoName, plugin: plugin.displayName,
    note: [
      !item.selected && 'still loaded',
      before && 'previous version in use',
      scripts.length > 0 && `${count(scripts.length, 'script')} paused`,
    ].filter(Boolean).join(' · '),
    checked: item.selected,
    openable: Boolean(item.openable),
    gone: false,
    help: lines(
      `Plugin: ${plugin.displayName}`,
      `Repository: ${plugin.repoName}`,
      item.selected && (added ? 'Added in this project' : `On in ${preset.name}`),
      !item.selected && STILL,
      before && (item.paused ? BEFORE : `The new version can't be loaded: ${item.reason}`),
      ...scripts.map((s) => scriptLine(s)),
    ),
  };
}

function activeOf(entries, about) {
  const items = [...entries].map(([key, entry]) => activeItem(key, entry, about));
  return {
    total: items.length,
    groups: groupItems(items).map((group) => ({
      kind: group.kind,
      label: group.label,
      items: group.items.map(({ key, id, name, source, note, help, checked, openable, gone }) =>
        ({ key, id, name, source, note, help, checked, openable, gone })),
    })),
  };
}

// Repository key -> and plugin id -> { active, available, other }. available: what OpenCode can load, and what runs beside it.
function countsOf({ plugins, repositories, entries }) {
  const repos = new Map(repositories.map((r) => [r.key, { active: 0, available: 0, other: 0 }]));
  const byPlugin = new Map(plugins.map((p) => [p.id, { active: 0, available: p.items.length, other: p.unsupported.length }]));
  for (const { found, ref } of entries.values()) {
    const plugin = found ? found.plugin : plugins.find((p) => p.repoKey === ref.repoKey && p.name === ref.pluginName);
    const one = plugin && byPlugin.get(plugin.id);
    if (one) {
      one.active++;
      if (!found || found.unusable) {
        one.available++;
        one.other -= found ? 1 : 0;
      }
    } else {
      const repo = repos.get(ref.repoKey);
      if (repo) {
        repo.active++;
        repo.available++;
      }
    }
  }
  for (const plugin of plugins) {
    const repo = repos.get(plugin.repoKey);
    const one = byPlugin.get(plugin.id);
    if (repo) {
      repo.active += one.active;
      repo.available += one.available;
      repo.other += one.other;
    }
  }
  return { repos, plugins: byPlugin };
}

// source: the repository, as two of them can have the same item. '' for the row of a repository.
const problem = (key, name, text, help, { repo = null, plugin = null, item = null, source = '' } = {}, retry = null) =>
  ({ key, name, text, source, help, reveal: { repo, plugin, item }, retry });
const placeOf = (plugin, item) => ({ repo: plugin.repoKey, plugin: plugin.id, item: `item:${item.id}`, source: plugin.repoName });

const KIND_NAMES = { mcp: 'MCP server' };

// What waits for a review: paused scripts, agents and servers.
function reviews({ plugins, pausedScripts, entries }) {
  const help = (kind, plugin, reason) => lines(
    `${kind} · ${plugin.displayName} · ${plugin.repoName}`,
    `${reason === 'added' ? 'Added' : 'Changed'} by an update. Show changes and Accept are on its row in Catalog.`,
    ACCEPT_SCOPE,
  );
  const scripts = pausedScripts.map((s) => {
    const plugin = plugins.find((p) => p.id === s.pluginId) || { id: null, repoKey: s.repoKey, displayName: s.pluginName, repoName: s.repoName };
    return problem(`script:${s.id}`, s.rel, s.reason === 'added' ? 'waits for your review' : 'previous version in use',
      help('script', plugin, s.reason), { repo: s.repoKey, plugin: plugin.id, item: `script:${s.id}`, source: plugin.repoName });
  });
  const items = plugins.flatMap((plugin) => [...plugin.items, ...plugin.unsupported].filter((item) => item.paused).map((item) =>
    problem(`review:${item.id}`, item.name, entries.has(item.id) ? 'previous version in use' : 'waits for your review',
      help(KIND_NAMES[item.kind] || item.kind, plugin, item.paused.reason), placeOf(plugin, item))));
  return [...scripts, ...items];
}

// The repositories with an error: { rows, keys }. A failure of the whole list is one row.
function failures(repositories, failedRepos) {
  const all = failedRepos.find((f) => f.repoKey === '');
  const failing = repositories.filter((r) => r.problem); // also one that isn't loaded because of its name
  const says = { conflict: 'sync conflict', error: 'error' };
  const shared = (repo) => all && repo.error.includes(redactUrls(all.message));
  const rows = all ? [problem('all', 'All repositories', 'error', redactUrls(all.message))] : [];
  rows.push(...failing.filter((r) => !shared(r)).map((r) =>
    problem(`repo:${r.key}`, r.name, says[r.kind] || r.text, r.error || r.text, { repo: r.key })));
  return { rows, keys: new Set(failing.map((r) => r.key)) };
}

// Names already taken, items that OpenCode refused or that could not be loaded, and servers that don't work.
function itemProblems({ plugins, repositories, pausedScripts, failed, waiting, delivered }) {
  const taken = [];
  const unloaded = [];
  const reload = []; // those that the last reload left out: one row
  const servers = [];
  for (const plugin of plugins) {
    const repo = repositories.find((r) => r.key === plugin.repoKey) || { error: '' };
    for (const item of [...plugin.items, ...plugin.unsupported]) {
      const unusable = plugin.unsupported.includes(item);
      const differs = unusable ? null : difference(item, repo);
      const note = !differs && item.selected && item.loaded ? connectionNote(item) : null;
      if (note?.retry) {
        servers.push(problem(`server:${item.id}`, item.name, note.text, note.why, placeOf(plugin, item), item.connection.ref));
      }
      if (!item.selected) {
        continue;
      }
      if (item.collision) {
        const why = differs?.text === 'name already used' ? differs.why : `${item.collision.winner} has the same name.`;
        taken.push(problem(`name:${item.id}`, item.name, 'name already used', why, placeOf(plugin, item)));
        continue;
      }
      if (!delivered || item.loaded || item.paused) {
        continue;
      }
      if (unusable) {
        if (item.refused) {
          unloaded.push(problem(`item:${item.id}`, item.name, 'refused by OpenCode', item.reason, placeOf(plugin, item)));
        }
        continue;
      }
      if (failed.has(plugin.repoKey) && ['not loaded in this project', 'not published yet'].includes(differs.text)) {
        continue; // the row of its repository says why
      }
      if (differs.text === 'not loaded in this project') {
        reload.push({ plugin, item, why: differs.why });
        continue;
      }
      // a held item whose script has its own row is covered by that one
      const covered = differs.text === 'script to accept' && !item.heldSkill && pausedScripts.some((s) => s.pluginId === plugin.id);
      const busy = differs.text === 'not published yet' && (waiting.includes(plugin.repoKey) || repo.kind === 'syncing');
      if (!covered && !busy) {
        unloaded.push(problem(`item:${item.id}`, item.name, differs.text, differs.why, placeOf(plugin, item)));
      }
    }
  }
  if (reload.length > 0) {
    const [{ plugin, item, why }] = reload;
    unloaded.push(problem('reload', reload.length === 1 ? item.name : count(reload.length, 'item'), 'not loaded in this project', why,
      { ...placeOf(plugin, item), source: reload.length === 1 ? plugin.repoName : '' }));
  }
  return [...taken, ...unloaded, ...servers];
}

function customizationsOf({ merged, preset, choices }) {
  const unused = new Set(preset.unused);
  const node = buildCustomizationsNode(merged, choices, preset, unused);
  return node && {
    added: choices.enabled.length,
    excluded: choices.disabled.length,
    help: node.tooltip,
    items: node.children.map(({ key, label, description, tooltip }) => ({ id: key, label, detail: description, help: tooltip })),
  };
}

// state: the plugins, repositories and pausedScripts of getState's answer. merged: the catalog. preset: the project's, with
// its ids as they are now; choices: what the project added to it, { enabled, disabled }. loadedItems: what the project gave
// to OpenCode, { repoKey, id, kind, name, repoName, pluginId, pluginName }; delivered: whether it gave every kind once.
// failedRepos, waiting: as getState has them. undo: { id, label } or null.
// Returns { setup, counts }, counts: null until everything was given.
function setupView({ state, merged, preset, choices, loadedItems, currentIds, delivered, failedRepos, waiting, undo }) {
  const { plugins, repositories, pausedScripts } = state;
  const index = indexOf(plugins);
  const entries = loadedEntries({ index, loadedItems, currentIds });
  const failed = failures(repositories, failedRepos);
  const unused = plugins.flatMap((p) => p.unsupported.map((i) => i.id));
  return {
    setup: {
      active: delivered ? activeOf(entries, { preset, choices, pausedScripts }) : null,
      customizations: customizationsOf({ merged, preset: { ...preset, unused }, choices }),
      problems: [
        ...reviews({ plugins, pausedScripts, entries }),
        ...failed.rows,
        ...itemProblems({ plugins, repositories, pausedScripts, failed: failed.keys, waiting, delivered }),
      ],
      undo,
    },
    counts: delivered ? countsOf({ plugins, repositories, entries }) : null,
  };
}

module.exports = { setupView };
