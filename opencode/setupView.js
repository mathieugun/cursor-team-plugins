'use strict';

// What the panel of a project shows above and beside Catalog: what runs (Active items), the project's own choices, what needs
// attention and the counts of repositories and plugins. From the answer of getState and what the project gave to OpenCode.

const { costOf } = require('../lib/context');
const { redactUrls } = require('../lib/remoteErrors');
const { buildCustomizationsNode, groupItems, isEmptySetup, scriptLine } = require('../lib/setupTree');
const statusBar = require('../lib/statusBar');
const { onlyFrom, temporaryMembers } = require('../lib/temporary');
const costLib = require('./cost');
const { shownName } = require('./effective');
const { ACCEPT_SCOPE, connectionNote, difference, wanted } = require('./gui/tree');

const GONE = 'It is no longer in the repository. It stops when the repository can be published again.';
const STILL = 'Not chosen any more, but still loaded. Sync now tries again.';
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

const suppliersText = (suppliers) =>
  `Temporary in this project from ${suppliers.map(({ label, source }) => `${label} (${source})`).join(', ')}`;

function activeItem(key, { found, ref }, { preset, choices, pausedScripts, suppliers }) {
  if (!found) {
    return {
      key, id: ref.id, kind: ref.kind, name: (ref.name && shownName(ref)) || ref.id, repo: ref.repoName || '', plugin: ref.pluginName || '',
      note: '', checked: false, openable: false, gone: true,
      help: lines(ref.pluginName && `Plugin: ${ref.pluginName}`, ref.repoName && `Repository: ${ref.repoName}`, GONE,
        costLib.itemHelp(ref.kind, ref.context)),
    };
  }
  const { item, plugin, unusable } = found;
  const scripts = pausedScripts.filter((s) => s.skill === item.id);
  const added = choices.enabled.includes(item.id) || choices.enabled.includes(plugin.id);
  const before = wanted(item) && (item.paused || unusable);
  const from = suppliers.get(item.id) || [];
  const temporarily = from.length > 0 && `${item.selected ? 'also temporary' : 'temporary'}${from.length > 1 ? ` (${from.length})` : ''}`;
  const warnings = [
    !wanted(item) && 'still loaded',
    before && 'previous version in use',
    scripts.length > 0 && `${count(scripts.length, 'script')} paused`,
  ].filter(Boolean);
  return {
    key, id: item.id, kind: item.kind, repo: plugin.repoName, plugin: plugin.displayName,
    // the name that was loaded: a reload that failed leaves another than Catalog's
    name: ['agent', 'skill'].includes(ref.kind) && ref.openCodeName ? shownName(ref) : item.name,
    // what is wrong comes first: a narrow row cuts its end
    note: [...warnings, temporarily].filter(Boolean).join(' · '),
    // being temporary is nothing to warn about
    ...(temporarily ? { temporary: from.map((entry) => entry.id), quiet: warnings.length === 0, unusable } : {}),
    checked: item.selected,
    openable: Boolean(item.openable),
    gone: false,
    help: lines(
      `Plugin: ${plugin.displayName}`,
      `Repository: ${plugin.repoName}`,
      item.selected && (added ? 'Added in this project' : `On in ${preset.name}`),
      from.length > 0 && suppliersText(from),
      !wanted(item) && STILL,
      before && (item.paused ? BEFORE : `The new version can't be loaded: ${item.reason}`),
      ...scripts.map((s) => scriptLine(s)),
      costLib.itemHelp(ref.kind, ref.context),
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
      items: group.items.map(({ key, id, name, source, note, help, checked, openable, gone, temporary, quiet, unusable }) =>
        ({ key, id, name, source, note, help, checked, openable, gone, ...(temporary ? { temporary, quiet, unusable } : {}) })),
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

// source: the repository, as two of them can have the same item. '' for the row of a repository. pluginName, path: what else
// tells two rows of one name apart. button: what repairs it (gui/setupRows.js): `paused`, `retry`, `sync` with a repository
// key or `syncAll`. reveal: null for a row without a place in Catalog.
const problem = (key, name, text, help, { repo = null, plugin = null, item = null, source = '', pluginName = '', path = '' } = {}, button = {}) =>
  ({ key, name, text, source, pluginName, path, help, reveal: repo ? { repo, plugin, item } : null, ...button });
const placeOf = (plugin, item) => ({
  repo: plugin.repoKey, plugin: plugin.id, item: `item:${item.id}`, source: plugin.repoName,
  pluginName: plugin.displayName, path: item.id.slice(item.id.indexOf('/') + 1),
});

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
      help('script', plugin, s.reason),
      { repo: s.repoKey, plugin: plugin.id, item: `script:${s.id}`, source: plugin.repoName, pluginName: plugin.displayName, path: s.rel },
      { paused: { id: s.id, componentKey: s.componentKey } });
  });
  const items = plugins.flatMap((plugin) => [...plugin.items, ...plugin.unsupported].filter((item) => item.paused).map((item) =>
    problem(`review:${item.id}`, item.name, entries.has(item.id) ? 'previous version in use' : 'waits for your review',
      help(KIND_NAMES[item.kind] || item.kind, plugin, item.paused.reason), placeOf(plugin, item),
      { paused: { id: item.paused.id, componentKey: item.paused.componentKey } })));
  return [...scripts, ...items];
}

// The repositories with an error: { rows, keys }. A failure of the whole list is one row. By `cause`, which stays while a
// repository is synced.
function failures(repositories, failedRepos) {
  const all = failedRepos.find((f) => f.repoKey === '');
  const failing = repositories.filter((r) => r.cause); // also one that isn't loaded because of its name
  const shared = (repo) => all && repo.error.includes(redactUrls(all.message));
  const rows = all ? [problem('all', 'All repositories', 'error', redactUrls(all.message), {}, { syncAll: true })] : [];
  rows.push(...failing.filter((r) => !shared(r)).map((r) =>
    problem(`repo:${r.key}`, r.name, r.cause, r.error || r.text, { repo: r.key }, r.syncFailed ? { sync: r.key } : {})));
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
      const note = !differs && wanted(item) && item.loaded ? connectionNote(item) : null;
      if (note?.retry) {
        servers.push(problem(`server:${item.id}`, item.name, note.text, note.why, placeOf(plugin, item), { retry: item.connection.ref }));
      }
      if (!wanted(item)) {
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
      { ...placeOf(plugin, item), ...(reload.length === 1 ? {} : { source: '', pluginName: '', path: '' }) }));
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

// The Temporary group: each addition with its items. temporary: what temporary.overlay gave, with `scope`, `paused` (item id ->
// its pause) and `loaded`, the ids that the project gave to OpenCode.
function temporaryOf({ merged, index, temporary }) {
  const { entries, scope, paused, loaded, saves } = temporary;
  const removes = onlyFrom(merged, temporary, loaded);
  return {
    scope,
    entries: entries.map((entry) => {
      const items = temporaryMembers({ catalog: merged, paused, temporary }, entry).map(({ key, plugin, item, pause, kept }) => {
        const found = item && index.get(key);
        const usable = Boolean(found && !found.unusable);
        const state = (!usable && 'unavailable') || (pause && 'paused') || (found.item.collision && 'name already used')
          || (kept && 'also in this project') || '';
        const location = [item && (KIND_NAMES[item.kind] || item.kind), plugin?.displayName].filter(Boolean).join(' · ');
        return {
          id: key,
          name: item?.name || key,
          kind: item?.kind || '',
          plugin: plugin?.displayName || '',
          state,
          detail: [state, location].filter(Boolean).join(' · '),
          help: lines(state === 'name already used' && `${found.item.collision.winner} has the same name.`,
            plugin && `Plugin: ${plugin.displayName}`, plugin && `Repository: ${plugin.repo}`),
          temporaryOnly: usable && !kept,
          openable: Boolean(item?.file),
        };
      });
      return {
        id: entry.id,
        label: entry.label,
        source: entry.source,
        kind: entry.kind,
        single: entry.kind === 'item',
        count: items.length,
        removes: removes.get(entry.id).length,
        saves: saves?.get(entry.id) || '',
        items,
      };
    }),
  };
}

const CONTROL_NAME_MAX = 18; // the control has at most 300 points: the clock and the cost must still show

// What the control above the message box says (lib/statusBar.js decides the state and the parts, as for Cursor).
function controlOf({ preset, onlyPreset, additions, cost, repositories, attention }) {
  const state = statusBar.entryState({
    api: true,
    configured: repositories.length > 0 || additions > 0,
    syncing: repositories.some((r) => r.kind === 'syncing'),
    attention,
    offline: repositories.some((r) => r.kind === 'offline'),
  });
  if (state === 'unconfigured') {
    const label = statusBar.spoken({ state, preset: {}, additions: 0, cost: null });
    return { state, label, title: label };
  }
  const shown = statusBar.parts({ preset, onlyPreset, additions, cost, nameMax: CONTROL_NAME_MAX });
  return {
    state,
    label: [shown.name, shown.additions && `◷ ${shown.additions}`, shown.cost].filter(Boolean).join(' · '),
    title: statusBar.spoken({ state, preset, additions, cost, unit: costLib.UNIT }),
  };
}

// state: the plugins, repositories and pausedScripts of getState's answer. merged: the catalog. preset: the project's, with
// its ids as they are now; choices: what the project added to it, { enabled, disabled }. loadedItems: what the project gave
// to OpenCode, { repoKey, id, kind, name, repoName, pluginId, pluginName }; delivered: whether it gave every kind once.
// failedRepos, waiting: as getState has them. undo: { id, label } or null. followsDefault: the project chose no preset.
// Returns { start, setup, counts }, counts: null until everything was given. start: how the panel starts, '' for its usual
// rows, 'repository' without any repository, 'choose' while nothing is chosen (as Cursor's first use).
function setupView({
  state, merged, preset, followsDefault, choices, loadedItems, currentIds, delivered, failedRepos, waiting, undo, onlyPreset,
  temporary = { entries: [], suppliers: new Map(), lasting: new Map(), scope: '', paused: new Map(), loaded: new Set() },
}) {
  const { plugins, repositories, pausedScripts } = state;
  const index = indexOf(plugins);
  const entries = loadedEntries({ index, loadedItems, currentIds });
  const failed = failures(repositories, failedRepos);
  const unused = plugins.flatMap((p) => p.unsupported.map((i) => i.id));
  const additions = temporaryOf({ merged, index, temporary });
  const problems = [
    ...reviews({ plugins, pausedScripts, entries }),
    ...failed.rows,
    ...itemProblems({ plugins, repositories, pausedScripts, failed: failed.keys, waiting, delivered }),
  ];
  // unknown until everything was given: never 0
  const total = delivered ? costOf([...costLib.loadedContexts(entries).values()]) : null;
  const empty = () => isEmptySetup({
    preset, followsDefault, project: choices, active: delivered ? entries : null, problems, undo, temporary: additions,
  });
  return {
    start: (repositories.length === 0 && 'repository') || (empty() ? 'choose' : ''),
    setup: {
      cost: total && costLib.costView(total),
      entry: controlOf({ preset, onlyPreset, additions: additions.entries.length, cost: total, repositories, attention: problems.length }),
      active: delivered ? activeOf(entries, { preset, choices, pausedScripts, suppliers: temporary.suppliers }) : null,
      temporary: additions,
      customizations: customizationsOf({ merged, preset: { ...preset, unused }, choices }),
      problems,
      undo,
    },
    counts: delivered ? countsOf({ plugins, repositories, entries }) : null,
  };
}

module.exports = { setupView, loadedEntries };
