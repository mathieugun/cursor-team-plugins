'use strict';

// Personal presets and team starting points (request 100): what each answer says and what each action would write,
// worked out from one fresh read. Nothing here takes a lock or writes: opencode/manager.js does.

const crypto = require('crypto');
const { isScript } = require('../lib/codeVersions');
const { selectionOf } = require('../lib/configured');
const { costDifference, formatTokens } = require('../lib/context');
const pausing = require('../lib/pausing');
const personal = require('../lib/personal');
const presetActions = require('../lib/presetActions');
const setup = require('../lib/setup');
const temporary = require('../lib/temporary');
const { scopeText } = require('./additions');
const agents = require('./agents');
const collisions = require('./collisions');
const costLib = require('./cost');
const { namingOrder, nameKey, runningNames } = require('./effective');

const KINDS = { mcp: 'MCP server' };
// The actions that are shown before they are saved: saving one takes the token of what was shown.
const SHOWN = new Set(['copy', 'save', 'edit', 'absorb', 'default', 'delete', 'use']);
const RIGHTS = [
  ['edit', { allow: 'can edit files', ask: 'asks before it edits files', deny: "can't edit files" }],
  ['shell', { allow: 'can run commands', ask: 'asks before it runs commands', deny: "can't run commands" }],
];

const failed = (code, message) => Object.assign(new Error(message), { code });
const invalid = (message) => failed('validation', message);
const stale = (message = 'Your setup or a repository changed since this was shown. Read it again.') => failed('stale', message);
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const isText = (v) => typeof v === 'string' && v !== '';

// Whether OpenCode loads an item. effectives: those of the whole catalog (effective.effectivePlugins).
function usableIn(effectives) {
  const ids = new Set(effectives.flatMap(({ items }) => items.filter((item) => item.supported).map((item) => item.id)));
  return (child) => ids.has(child.id);
}

// Item id -> what a row or a line says of it. names: effective.shownNames, as child.name is that of the file.
function indexOf({ effectives, names }) {
  const index = new Map();
  for (const { plugin, items } of effectives) {
    const said = new Map(items.map((item) => [item.id, item]));
    for (const child of plugin.children) {
      const item = said.get(child.id);
      index.set(child.id, {
        id: child.id, name: names.get(child.id) || child.name, kind: child.kind, plugin, child, item,
        usable: Boolean(item?.supported), reason: item?.reason || '', openable: Boolean(child.file),
      });
    }
  }
  return index;
}

const label = (one) => (one.kind === 'hooks' ? 'hooks' : `${KINDS[one.kind] || one.kind} ${one.name}`) + ` · ${one.plugin.name}`;
const includedIn = (merged, eff) => merged.plugins.flatMap((p) => p.children.map((c) => c.id).filter((id) => eff.get(p.name).included.has(id)));
const teamValue = (desc, preset) => ({ enabled: preset.enable.map((id) => `${desc.name}:${id}`), excluded: [] });
// The whole plugins that a preset follows, by their names of today: it may hold an older one.
function followedIn(merged, value) {
  const { enabled } = selectionOf({ catalog: merged, user: value }).user;
  return merged.plugins.map((p) => p.name).filter((name) => enabled.includes(name));
}
const written = ({ enabled, excluded }) => ({ enabled: [...enabled], excluded: [...excluded] });

// What a preset alone costs, whatever a project has. contexts: costLib.contextsOf.
const presetCost = (merged, contexts, value) => costLib.sumOf(contexts, includedIn(merged, selectionOf({ catalog: merged, user: value }).eff));

// What getState says of the presets. entries: { desc, catalog } of the repositories in use.
function library({ data, merged, entries, usable, contexts }) {
  const count = (value) => personal.counts(merged, value, { usable });
  const costText = (value) => {
    const cost = presetCost(merged, contexts, value);
    return cost.total > 0 ? `${costLib.short(cost)} tokens` : '';
  };
  return {
    mine: data.presets.map((preset) => {
      const { items, others, selections, exclusions } = count(preset);
      return {
        id: preset.id, name: preset.name, isDefault: preset.id === data.defaultId,
        projects: presetActions.usage(data, preset.id).count, items, unused: others, unavailable: selections + exclusions,
        cost: costText(preset),
      };
    }),
    team: entries.flatMap(({ desc, catalog }) => (catalog.presets || []).map((preset) => {
      const { items, others } = count(teamValue(desc, preset));
      return {
        repoKey: desc.key, repoName: desc.name, name: preset.name, description: preset.description, items, unused: others,
        cost: costText(teamValue(desc, preset)),
      };
    })),
  };
}

function presetById(data, id) {
  const preset = data.presets.find((p) => p.id === id);
  if (!preset) {
    throw failed('not_found', 'This preset doesn\'t exist any more.');
  }
  return preset;
}

function teamPreset(ctx, team) {
  const entry = ctx.entries.find(({ desc }) => desc.key === team?.repoKey);
  const declared = entry?.catalog.presets?.find((p) => p.name === team.name);
  if (!declared) {
    throw failed('not_found', 'This team preset doesn\'t exist any more.');
  }
  return { desc: entry.desc, declared };
}

// The rows of the editor, and what tells whether the preset or the items changed since they were given.
function editorOf(ctx, preset) {
  const rows = personal.editorRows(ctx.merged, preset, { usable: ctx.usable });
  return { rows, version: hash([preset, rows.map((row) => [row.choice, row.id, row.picked])]) };
}

const NEW_PRESET = Object.freeze({ enabled: [], excluded: [] });

const entriesOf = (ctx) => ctx.records.map((record) => record.entry);

// What takes names in this project besides the team's items: its own files and what OpenCode has.
function ownNames(ctx) {
  const { projectDir = '', builtins = {} } = ctx.context;
  const local = collisions.discoverLocalItems({ projectDir, env: ctx.env, home: ctx.home, platform: ctx.platform });
  return { builtins, local };
}

const namesOf = (ctx) => runningNames({ published: ctx.published, effectives: ctx.effectives, own: ownNames(ctx) });

const localNote = (desc) => `Changes in ${desc.source} take effect without a review.`;

// The editor's answer, or a team preset's.
function answer(ctx, { id, team } = {}) {
  const index = indexOf(ctx);
  if (team) {
    const { desc, declared } = teamPreset(ctx, team);
    const { eff } = selectionOf({ catalog: ctx.merged, user: teamValue(desc, declared) });
    const chosen = includedIn(ctx.merged, eff).map((one) => index.get(one));
    const taken = ctx.project ? namesOf(ctx).taken(eff, [], chosen.map((one) => one.id)) : new Map();
    const row = (one) => ({ id: one.id, name: one.name, kind: one.kind, plugin: one.plugin.name, openable: one.openable });
    return {
      name: declared.name,
      repoName: desc.name,
      description: declared.description,
      local: desc.kind === 'local' ? localNote(desc) : null,
      whole: followedIn(ctx.merged, teamValue(desc, declared)),
      items: chosen.filter(ctx.runs).map((one) => ({ ...row(one), ...(taken.has(one.id) ? { collision: taken.get(one.id).winner } : {}) })),
      unused: chosen.filter((one) => !ctx.runs(one)).map((one) => ({ ...row(one), reason: one.reason })),
    };
  }
  const preset = id ? presetById(ctx.data, id) : NEW_PRESET;
  const { rows, version } = editorOf(ctx, preset);
  const picked = new Map(rows.map((row) => [`${row.choice} ${row.id}`, row.picked]));
  const unavailable = personal.unavailableIds(ctx.merged, preset);
  return {
    name: preset.name || '',
    version,
    plugins: ctx.merged.plugins.map((plugin) => {
      const items = plugin.children.map((child) => index.get(child.id));
      const on = (one) => picked.get(`item ${one.id}`);
      return {
        id: plugin.name,
        name: plugin.pluginName,
        repoName: plugin.repo,
        follow: picked.get(`follow ${plugin.name}`),
        items: items.filter((one) => one.usable).map((one) => ({ id: one.id, name: one.name, kind: one.kind, on: on(one) })),
        unused: items.filter((one) => !one.usable).map((one) => ({
          id: one.id, name: one.name, kind: one.kind, reason: one.reason, ...(on(one) === undefined ? {} : { on: on(one) }),
        })),
      };
    }),
    unavailable: ['enabled', 'excluded'].flatMap((choice) => unavailable[choice].map((one) => ({ choice, id: one }))),
  };
}

// The preset as the editor's changes leave it. changes: [{ choice, id, on }], only what the user changed.
function edited(ctx, preset, { changes, version }) {
  const editor = editorOf(ctx, preset);
  if (version !== editor.version) {
    throw stale('The preset or its items changed while it was open. Check your choices again.');
  }
  const rows = editor.rows.map((row) => ({ ...row }));
  for (const change of changes) {
    const row = rows.find((r) => r.choice === change?.choice && r.id === change.id);
    if (!row || typeof change.on !== 'boolean') {
      throw invalid('A change names no box of the editor.');
    }
    row.picked = change.on;
  }
  return personal.editedSelection(ctx.merged, preset, rows.filter((row) => row.picked), { usable: ctx.usable });
}

// What an agent may do: the most that a rule gives it, `in some cases` when not for everything. version: the one that runs, which
// has its own permissions when it isn't that of the clone; undefined when none was accepted.
function agentRights(one, version, platform) {
  const permissions = version?.permissions || one.child.openCode?.agent?.permissions || [];
  return RIGHTS.flatMap(([action, texts]) => {
    const rules = permissions.filter((rule) => agents.matches(action, rule.action, platform));
    const all = rules.findLastIndex((rule) => rule.resource === '*');
    const effects = rules.slice(Math.max(all, 0)).map((rule) => rule.effect); // the last one that fits decides
    const most = ['allow', 'ask', 'deny'].find((effect) => effects.includes(effect));
    return most ? [`${texts[most]}${rules[all]?.effect === most ? '' : ' in some cases'}`] : [];
  });
}

const UNREAD = 'its repository can\'t be read';

const pauseOf = (ctx, desc) => {
  const pause = ctx.pauseByRepo.get(desc.key);
  return pause?.code && pause.record ? pause : null;
};

// The scripts that going from `from` to `to` turns on.
function scriptsTurnedOn(ctx, from, to) {
  return ctx.entries.flatMap(({ desc }) => {
    const pause = pauseOf(ctx, desc);
    if (!pause) {
      return [];
    }
    const prefix = `${desc.name}:`;
    const ids = ctx.merged.plugins.filter((p) => p.repoKey === desc.key).flatMap((p) => {
      const { included, active } = to.get(p.name);
      return p.children.length ? [...included] : active ? [p.name] : [];
    });
    return pause.code.plugins.flatMap((plugin) => pausing.componentsToAccept({
      code: { plugins: [plugin] }, eff: from, prefix, ids, kinds: ctx.kinds,
    }).filter((c) => c.type === 'script').map((c) => `script ${prefix}${plugin.id}/${pausing.belowPlugin(plugin, c.file)}`));
  });
}

// What would wait for Accept after the change and doesn't now. Decided with the code and the record read for the saved
// setup: the pauses are never evaluated for a selection that isn't saved, as that writes in the record.
function newlyPaused(ctx, index, from, to) {
  return ctx.entries.flatMap(({ desc }) => {
    const pause = pauseOf(ctx, desc);
    if (!pause) {
      return [];
    }
    const paused = (eff) => pausing.pausedItems({ code: pause.code, record: pause.record, eff, prefix: `${desc.name}:`, kinds: ctx.kinds }).paused;
    const now = paused(from);
    return [...paused(to).values()].filter((entry) => !now.has(entry.id)).flatMap((entry) => {
      if (entry.kind === 'script') {
        return [`script ${entry.plugin}/${entry.rel}`];
      }
      return index.has(entry.id) && ctx.runs(entry) ? [label(index.get(entry.id))] : [];
    });
  });
}

// The ids that get their name with a lasting selection and additions. own: { builtins, local } of the project.
function namedIn(effectives, eff, entries, own) {
  const { active } = collisions.resolveCollisions({ items: namingOrder(effectives, eff, entries), ...own });
  return new Set(Object.values(active).flat().map((item) => item.id));
}

// What a change of a project's setup costs, from what it loaded; null when that isn't known. ctx.published: the items as a
// publication would have them (manager.js asPublished). before, after: of temporary.overlay.
function projectChange(ctx, before, after) {
  if (!ctx.loaded) {
    return null;
  }
  const own = ownNames(ctx);
  return costLib.change({
    loaded: ctx.loaded,
    contexts: costLib.contextsOf(ctx.published),
    before: namedIn(ctx.published, before.lasting, before.entries, own),
    after: namedIn(ctx.published, after.lasting, after.entries, own),
  });
}

// data: what previewData gave of a change in this project, whose additions stay.
function projectText(ctx, data) {
  const [before, after] = [data.from, data.to].map((eff) => temporary.overlay(ctx.merged, eff, entriesOf(ctx)));
  const change = projectChange(ctx, before, after);
  return change && costLib.changeText(change);
}

// The same of the presets alone, from the repositories as they are.
function presetsText(ctx, data) {
  const sum = (eff) => costLib.sumOf(ctx.contexts, includedIn(ctx.merged, eff));
  return costLib.changeText({ from: sum(data.from), to: sum(data.to) }, { prospective: true });
}

const estimateOf = (ctx, value) => costLib.estimateText(presetCost(ctx.merged, ctx.contexts, value));

// What each addition saves: entry id -> its text. layer: temporary.overlay.
function savings({ published, loaded, own }, layer) {
  const contexts = costLib.contextsOf(published);
  const before = namedIn(published, layer.lasting, layer.entries, own);
  return new Map(layer.entries.map((entry) => {
    const after = namedIn(published, layer.lasting, layer.entries.filter((one) => one !== entry), own);
    return [entry.id, costLib.savesText(costLib.change({ loaded, contexts, before, after }))];
  }));
}

const section = (title, items, tone) => (items.length > 0 ? [{ title, items, ...(tone ? { tone } : {}) }] : []);
const notUsed = (isUsed, ids, index) => section('Not used in OpenCode', ids.map((id) => index.get(id)).filter((one) => !isUsed(one))
  .map((one) => `${label(one)} — ${one.reason}`));

// What a change of the selection shows, as { about, sections }. here: the change is of this project's setup, where a name
// can be taken. added: { lasting, entries } of a temporary addition there. source: the ids that a copy was made from, whose
// unusable items it may have left out.
function comparison(ctx, index, data, { here = false, source = null, added: addition = null } = {}) {
  const names = namesOf(ctx);
  let shown = data;
  let project = addition;
  if (here) {
    // the additions stay whatever the lasting choices become: what they supply isn't turned off
    const [before, after] = [data.from, data.to].map((eff) => temporary.overlay(ctx.merged, eff, entriesOf(ctx)));
    shown = { ...data, from: before.raw, to: after.raw, ...presetActions.selectionData(ctx.merged, before.raw, after.raw, { usable: ctx.runs }) };
    project = { lasting: data.to, entries: after.entries };
  }
  const { from, to, added, removed, follows, stops, unavailable } = shown;
  const taken = project ? names.taken(project.lasting, project.entries, added.items.map((c) => c.id)) : new Map();
  const waits = newlyPaused(ctx, index, from, to);
  const free = added.items.filter((c) => !taken.has(c.id)).map((c) => index.get(c.id));
  // what waits is turned on too, once it is accepted
  const comes = (one) => names.versions.has(one.id) || waits.includes(label(one));
  const loads = free.filter(comes);
  const blocked = free.filter((one) => !comes(one));
  const agentLines = loads.filter((one) => one.kind === 'agent').map((one) => {
    const rights = agentRights(one, names.versions.get(one.id), ctx.platform);
    return rights.length > 0 ? `${label(one)} — ${rights.join(', ')}` : label(one);
  });
  const servers = loads.filter((one) => one.kind === 'mcp').map(label);
  const scripts = scriptsTurnedOn(ctx, from, to);
  const on = [...agentLines, ...servers, ...scripts, ...loads.filter((one) => one.kind !== 'agent' && one.kind !== 'mcp').map(label)];
  const off = [...removed.items].sort((a, b) => (b.kind === 'mcp') - (a.kind === 'mcp')).map((c) => label(index.get(c.id)));
  const choices = [['enabled', 'selection'], ['excluded', 'exclusion']].flatMap(([field, what]) => [
    ...unavailable[field].added.map((id) => `Adds ${what} ${id}`),
    ...unavailable[field].removed.map((id) => `Removes ${what} ${id}`),
  ]);
  const changes = on.length + off.length + follows.length + stops.length + choices.length;

  const about = [];
  const comesOn = added.items.map((c) => index.get(c.id).plugin.repoKey);
  for (const { desc } of ctx.entries.filter((e) => comesOn.includes(e.desc.key))) {
    if (desc.kind === 'local') {
      about.push(localNote(desc));
    } else if (!pauseOf(ctx, desc)) {
      about.push(`What waits for a review in ${desc.name} can't be told now.`);
    }
  }
  if (changes === 0) {
    about.push('Nothing is turned on or off.');
  }
  const before = new Set(includedIn(ctx.merged, from));
  return {
    about,
    sections: [
      ...section('Turns on', on, agentLines.length + servers.length + scripts.length > 0 ? 'warning' : ''),
      ...section('Turns off', off),
      ...section('Waits for your review', waits, 'warning'),
      ...section('Can\'t come on now', blocked.map((one) => `${label(one)} — ${names.unread.has(one.id) ? UNREAD : 'it can\'t be loaded'}`), 'warning'),
      ...section('Follows new items of', follows),
      ...section('Stops following', stops),
      ...section('Unavailable', choices),
      ...section('Name already used in this project', added.items.filter((c) => taken.has(c.id))
        .map((c) => `${label(index.get(c.id))} — ${taken.get(c.id).winner} has the same name`)),
      // an addition never takes what the team is turning off
      ...notUsed(addition ? ctx.usable : ctx.runs, source || includedIn(ctx.merged, to).filter((id) => !before.has(id)), index),
    ],
  };
}

// What a new preset holds, when nothing is turned on by it. source: the ids that were selected where it was made from.
function contents(ctx, index, value, source) {
  const { eff } = selectionOf({ catalog: ctx.merged, user: value });
  const { selections, exclusions } = personal.counts(ctx.merged, value, { usable: ctx.usable });
  const unavailable = personal.unavailableIds(ctx.merged, value);
  return [
    ...section('Saves', includedIn(ctx.merged, eff).map((id) => index.get(id)).filter((one) => one.usable).map(label)),
    ...section('Follows new items of', followedIn(ctx.merged, value)),
    ...section('Unavailable', selections + exclusions > 0 ? [
      ...unavailable.enabled.map((id) => `Keeps selection ${id}`),
      ...unavailable.excluded.map((id) => `Keeps exclusion ${id}`),
    ] : []),
    ...notUsed(ctx.runs, source, index),
  ];
}

// The whole plugins that can be followed, when the user has that choice. snapshot(follow): the preset either way.
function followChoice(ctx, snapshot) {
  const current = followedIn(ctx.merged, snapshot(false));
  const plugins = followedIn(ctx.merged, snapshot(true)).filter((name) => !current.includes(name));
  return plugins.length > 0 ? { plugins } : null;
}

function followers(data, id) {
  const { count, isDefault } = presetActions.usage(data, id);
  return [
    count > 0 ? `${plural(count, 'project')} chose it.` : 'No project chose it.',
    ...(isDefault ? ['It is your default: every project that didn\'t choose a preset follows it.'] : []),
  ];
}

const view = (title, confirm, { about = [], sections = [], follow = null } = {}) => ({ title, about, sections, follow, confirm });

// The name of a new or renamed preset, trimmed.
function checkedName(data, name, exceptId) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  const error = presetActions.nameError(data, trimmed, exceptId);
  if (error) {
    throw invalid(error);
  }
  return trimmed;
}

// The setup of the project of the change: only an action of a project has one.
function projectSetup(ctx) {
  if (!ctx.project) {
    throw invalid('The project of the change is required');
  }
  return setup.setupOf(ctx.data, ctx.project);
}

// Each action: { write, view, change }. write: what would be written, as far as this action goes; change: what
// presetActions.changeSetup takes.
const ACTIONS = {
  create(ctx, action) {
    const name = checkedName(ctx.data, action.name);
    if (!Array.isArray(action.changes)) {
      throw invalid('The changes of the editor are a list');
    }
    const value = edited(ctx, NEW_PRESET, action);
    return { write: { name, value }, view: view(`New preset ${name}`, 'Save'), change: { type: 'create', name, value } };
  },

  duplicate(ctx, action) {
    const value = written(presetById(ctx.data, action.id));
    const name = checkedName(ctx.data, action.name);
    return { write: { name, value }, view: view(`Duplicate as ${name}`, 'Save'), change: { type: 'create', name, value } };
  },

  rename(ctx, action) {
    const { id } = presetById(ctx.data, action.id);
    const name = checkedName(ctx.data, action.name, id);
    return { write: { id, name }, view: view(`Rename to ${name}`, 'Save'), change: { type: 'rename', id, name } };
  },

  copy(ctx, action) {
    const { desc, declared } = teamPreset(ctx, action.team);
    const current = action.use ? projectSetup(ctx) : null;
    const name = checkedName(ctx.data, action.name);
    const team = teamValue(desc, declared);
    const snapshot = (follow) => personal.teamCopy(ctx.merged, team, follow, { usable: ctx.usable });
    const value = snapshot(Boolean(action.follow));
    const index = indexOf(ctx);
    const follow = followChoice(ctx, snapshot);
    const write = { repoKey: desc.key, declared, name, value, project: action.use ? ctx.project : null };
    const change = { type: 'create', name, value, use: Boolean(action.use) };
    const source = includedIn(ctx.merged, selectionOf({ catalog: ctx.merged, user: team }).eff);
    if (action.use) {
      const data = presetActions.previewData(ctx.merged, current.preset, value, current.project, { usable: ctx.runs });
      const shown = comparison(ctx, index, data, { here: true, source });
      shown.about.unshift(`This replaces ${current.preset.name} in this project and keeps all project customizations.`);
      return {
        write,
        change,
        cost: projectText(ctx, data),
        view: view(`Copy ${declared.name} from ${desc.name} and use ${name}?`, 'Copy and use', { ...shown, follow }),
      };
    }
    return {
      write,
      change,
      cost: estimateOf(ctx, value),
      view: view(`Copy ${declared.name} from ${desc.name} as ${name}`, 'Save', {
        about: ['Nothing is turned on by the copy.', ...(desc.kind === 'local' ? [localNote(desc)] : [])],
        sections: contents(ctx, index, value, source),
        follow,
      }),
    };
  },

  save(ctx, action) {
    const { preset, project } = projectSetup(ctx);
    const name = checkedName(ctx.data, action.name);
    const snapshot = (follow) => personal.snapshot(ctx.merged, preset, project, follow, { usable: ctx.usable });
    const value = snapshot(Boolean(action.follow));
    const source = includedIn(ctx.merged, selectionOf({ catalog: ctx.merged, user: preset, project }).eff);
    return {
      write: { name, value, project: ctx.project },
      change: { type: 'create', name, value },
      cost: estimateOf(ctx, value),
      view: view(`Save the current setup as ${name}`, 'Save', {
        about: [`This project stays on ${preset.name}.`],
        sections: contents(ctx, indexOf(ctx), value, source),
        follow: followChoice(ctx, snapshot),
      }),
    };
  },

  edit(ctx, action) {
    const preset = presetById(ctx.data, action.id);
    if (!Array.isArray(action.changes)) {
      throw invalid('The changes of the editor are a list');
    }
    const value = edited(ctx, preset, action);
    // the presets themselves are compared: this project's exclusions hide nothing
    const data = presetActions.previewData(ctx.merged, preset, value, null, { usable: ctx.runs });
    const shown = comparison(ctx, indexOf(ctx), data);
    shown.about.unshift(...followers(ctx.data, preset.id), 'Each project keeps its customizations.');
    return {
      write: { id: preset.id, value },
      change: { type: 'edit', id: preset.id, value },
      cost: presetsText(ctx, data),
      view: view(`Save changes to ${preset.name}?`, 'Save', shown),
    };
  },

  absorb(ctx) {
    const { preset, project } = projectSetup(ctx);
    if (project.enabled.length === 0 && project.excluded.length === 0) {
      throw invalid('There are no project customizations to save.');
    }
    const value = personal.snapshot(ctx.merged, preset, project, true, { usable: ctx.usable });
    const data = presetActions.previewData(ctx.merged, preset, value, null, { usable: ctx.runs });
    const shown = comparison(ctx, indexOf(ctx), data);
    shown.about.unshift(
      ...followers(ctx.data, preset.id),
      'The customizations of this project are saved into the preset and cleared here, redundant ones included. Other projects keep theirs.',
    );
    return {
      write: { id: preset.id, value, project: ctx.project, cleared: written(project) },
      change: { type: 'edit', id: preset.id, value, absorb: true },
      cost: presetsText(ctx, data),
      view: view(`Save customizations to ${preset.name}?`, 'Save', shown),
    };
  },

  default(ctx, action) {
    const preset = presetById(ctx.data, action.id);
    const old = presetById(ctx.data, ctx.data.defaultId);
    const data = presetActions.previewData(ctx.merged, old, preset, null, { usable: ctx.runs });
    const shown = comparison(ctx, indexOf(ctx), data);
    const kept = Object.values(ctx.data.projects).filter((p) => p.presetId).length;
    shown.about.unshift(
      `Every project that didn't choose a preset switches from ${old.name} to ${preset.name}, also one that you open later or on the command line.`,
      ...(kept > 0 ? [`${plural(kept, 'project')} chose a preset and keep${kept === 1 ? 's' : ''} it.`] : []),
    );
    return {
      write: { from: old.id, id: preset.id },
      change: { type: 'default', id: preset.id },
      cost: presetsText(ctx, data),
      view: view(`Make ${preset.name} your default preset?`, 'Make default', shown),
    };
  },

  delete(ctx, action, { token }) {
    const preset = presetById(ctx.data, action.id);
    if (ctx.data.presets.length === 1) {
      throw invalid('Create another preset before deleting your only preset.');
    }
    const used = presetActions.usage(ctx.data, preset.id);
    let replacement = null;
    let cost = null;
    let shown = { about: ['No project uses this preset.'], sections: [] };
    if (used.inUse) {
      if (!action.replacement) {
        // one that came into use since it was shown, when a token says that it was
        throw token ? stale() : invalid('Choose a different preset to replace this one.');
      }
      replacement = presetById(ctx.data, action.replacement);
      if (replacement.id === preset.id) {
        throw invalid('Choose a different preset to replace this one.');
      }
      const data = presetActions.previewData(ctx.merged, preset, replacement, null, { usable: ctx.runs });
      shown = comparison(ctx, indexOf(ctx), data);
      cost = presetsText(ctx, data);
      shown.about.unshift(
        ...(used.isDefault ? [`${replacement.name} becomes the default, for every project that follows it.`] : []),
        ...(used.count > 0 ? [`${plural(used.count, 'project')} that chose ${preset.name} will use ${replacement.name}.`] : []),
        'Each project keeps its customizations.',
      );
    }
    return {
      write: { id: preset.id, replacement: replacement?.id || null, used },
      change: { type: 'delete', id: preset.id, replacement: replacement?.id },
      cost,
      view: view(`Delete ${preset.name}?`, 'Delete', shown),
    };
  },

  use(ctx, action) {
    const current = projectSetup(ctx);
    if (action.id !== null && !isText(action.id)) {
      throw invalid('The id of a preset is a text, or null for the default');
    }
    const target = presetById(ctx.data, action.id ?? ctx.data.defaultId);
    const data = presetActions.previewData(ctx.merged, current.preset, target, current.project, { usable: ctx.runs });
    const shown = comparison(ctx, indexOf(ctx), data, { here: true });
    shown.about.unshift(action.id === null
      ? 'This project follows your default preset again. Its customizations stay in place.'
      : 'Your project customizations stay in place.');
    return {
      write: { project: ctx.project, id: action.id, from: current.project.presetId || null, default: ctx.data.defaultId },
      change: { type: 'use', id: action.id ?? undefined },
      cost: projectText(ctx, data),
      view: view(action.id === null ? `Use your default (${target.name}) in this project?` : `Use ${target.name} in this project?`,
        'Use in this project', shown),
    };
  },
};

// ---- temporary additions (request 102) ---------------------------------------------------------------------------------

// The lasting selection of the project of the request, and what its additions make of it.
function projectLayer(ctx) {
  const { preset, project } = projectSetup(ctx);
  const { eff } = selectionOf({ catalog: ctx.merged, user: preset, project });
  return { lasting: eff, layer: temporary.overlay(ctx.merged, eff, entriesOf(ctx)) };
}

const teamAs = (desc, declared) => ({ value: teamValue(desc, declared), source: { key: desc.key, name: desc.name } });
const versionOf = (entry) => hash([...entry.repositories]);

// What a source of a request names: { entry, full }. entry: of the items that OpenCode can load. full: the ids of everything
// that was chosen, to say what is left out.
function chosen(ctx, source) {
  const { merged, usable } = ctx;
  const both = (make) => ({ entry: make({ usable }), full: make({}).ids });
  if (source?.kind === 'personal') {
    const preset = presetById(ctx.data, source.id);
    return both((options) => temporary.presetEntry(merged, preset, undefined, options));
  }
  if (source?.kind === 'team') {
    const { desc, declared } = teamPreset(ctx, source);
    return both((options) => temporary.presetEntry(merged, declared, teamAs(desc, declared), options));
  }
  if (source?.kind !== 'plugin' && source?.kind !== 'item') {
    throw invalid('Unknown addition.');
  }
  const plugin = merged.plugins.find((p) => p.repoKey === source.repoKey
    && (source.kind === 'plugin' ? p.name === source.id : p.children.some((c) => c.id === source.id)));
  if (!plugin) {
    throw failed('not_found', 'This plugin or item doesn\'t exist any more.');
  }
  const item = source.kind === 'item' ? plugin.children.find((c) => c.id === source.id) : undefined;
  return both((options) => temporary.catalogEntry(plugin, item, options));
}

// What the picker lists, by section, in each in Cursor's order: my presets, the team's, plugins, items. The names that are
// taken are worked out once, and each row asks for its own items alone, so that hundreds of rows stay fast.
function temporaryList(ctx) {
  const { merged, usable } = ctx;
  const index = indexOf(ctx);
  const { lasting, layer } = projectLayer(ctx);
  const own = ownNames(ctx);
  const { versions, unread, position, waiting } = runningNames({ published: ctx.published, effectives: ctx.effectives, own });
  const { active, collisions: lost } = collisions.resolveCollisions({ items: namingOrder(ctx.published, lasting, layer.entries), ...own });
  const holders = new Map(Object.values(active).flat().filter((item) => item.kind !== 'rule').map((item) => [nameKey(item), item]));
  const choice = temporary.choices(merged, layer, ctx.loaded);
  // once over what is loaded, so that hundreds of rows stay fast
  const difference = ctx.loaded && costDifference([...ctx.loaded.values()]);
  const contexts = ctx.loaded && costLib.contextsOf(ctx.published);
  const tokensOf = (items) => (difference ? `~+${formatTokens(difference(items
    .filter((item) => !ctx.loaded.has(item.id)).map((item) => contexts.get(item.id))))} tokens` : '');

  const row = (source, entry, full) => {
    const items = entry.ids.filter((id) => !layer.raw.get(index.get(id).plugin.name).included.has(id))
      .sort((a, b) => position.get(a) - position.get(b)).flatMap((id) => versions.get(id) || []);
    const present = [...new Set(items.map((item) => holders.get(nameKey(item))).filter(Boolean))];
    const taken = collisions.resolveCollisions({ items: [...present, ...items], ...own }).collisions;
    const winnerOf = (id) => (versions.has(id) ? taken.get(id) || lost.get(id) : waiting(id, lasting, [...layer.entries, entry]))?.winner;
    const { group, extra, blocked } = choice(entry, (id) => (unread.has(id) && UNREAD)
      || (winnerOf(id) && `same name as ${winnerOf(id)}`) || (versions.has(id) ? '' : temporary.REVIEW));
    const comesOn = new Set(extra.map((c) => c.id));
    const loading = items.filter((item) => comesOn.has(item.id));
    const unused = full.map((id) => index.get(id)).filter((one) => one && !one.usable);
    return {
      entry,
      group,
      source: { ...source, version: versionOf(entry) },
      label: entry.label,
      detail: entry.source,
      items: loading.length,
      tokens: tokensOf(loading),
      names: loading.map((item) => index.get(item.id).name),
      note: [entry.ids.length === 0 && temporary.NOTHING, entry.unavailable > 0 && `${entry.unavailable} unavailable`].filter(Boolean).join(' · '),
      // why: a few words for the row. what: the name to say after them, else they are only counted
      skipped: [
        ...unused.map((one) => ({ name: label(one), reason: one.reason, why: 'not used in OpenCode' })),
        ...blocked.map(({ id, reason }) => ({ name: label(index.get(id)), what: index.get(id).name, reason, why: !unread.has(id) && winnerOf(id) ? 'name already used' : reason })),
      ],
    };
  };
  const preset = (source) => {
    const { entry, full } = chosen(ctx, source);
    return row(source, entry, full);
  };
  // a plugin or an item without anything that can be loaded has no row; a preset says what it skips
  const listed = (source, entry, full) => (entry.ids.length > 0 ? [row(source, entry, full)] : []);
  return {
    scope: scopeText(ctx.context.directory),
    rows: temporary.arrange(layer, [
      ...ctx.data.presets.map((p) => preset({ kind: 'personal', id: p.id })),
      ...ctx.entries.flatMap(({ desc, catalog }) =>
        (catalog.presets || []).map((p) => preset({ kind: 'team', repoKey: desc.key, name: p.name }))),
      ...merged.plugins.flatMap((p) => listed(
        { kind: 'plugin', repoKey: p.repoKey, id: p.name },
        temporary.catalogEntry(p, undefined, { usable }),
        p.children.map((c) => c.id),
      )),
      ...merged.plugins.flatMap((p) => p.children.flatMap((c) =>
        listed({ kind: 'item', repoKey: p.repoKey, id: c.id }, temporary.catalogEntry(p, c, { usable }), []))),
    ]).map(({ entry: _entry, ...one }) => one),
  };
}

// Skill files on disk can include scripts that the committed code scan didn't see.
const hasScript = (child) => child.kind === 'skill' && Boolean(child.moreFiles || (child.files || []).some((f) => isScript(f.name)));

// What adding `source` would do: { entry, view, token, runsCode }. runsCode: it brings an agent, a server or a script, or
// that can't be told, and the user sees it first. An item whose name is taken counts: it comes on once the other is unticked.
function temporaryAddition(ctx, source) {
  const { merged, usable } = ctx;
  const { entry, full } = chosen(ctx, source);
  if (source.version !== undefined && source.version !== versionOf(entry)) {
    throw stale('What it holds changed since the list was shown. Choose it again.');
  }
  const { lasting, layer } = projectLayer(ctx);
  if (temporary.isAdded(layer.entries, entry)) {
    throw invalid(`${entry.label} is already added. Remove it first to choose its current contents.`);
  }
  if (entry.ids.length === 0) {
    throw invalid(`${entry.label} has no item that OpenCode can load.`);
  }
  const index = indexOf(ctx);
  const after = temporary.overlay(merged, lasting, [...entriesOf(ctx), entry]);
  const none = { added: [], removed: [] };
  const data = {
    from: layer.raw,
    to: after.raw,
    ...presetActions.selectionData(merged, layer.raw, after.raw, { usable }),
    follows: [],
    stops: [],
    unavailable: { enabled: none, excluded: none },
  };
  const shown = comparison(ctx, index, data, { added: { lasting, entries: after.entries }, source: full.filter((id) => index.has(id)) });
  shown.about.unshift(scopeText(ctx.context.directory));

  const comesOn = data.added.items.map((c) => index.get(c.id));
  const repoOf = (one) => ctx.entries.find(({ desc }) => desc.key === one.plugin.repoKey).desc;
  const skillScripts = comesOn.filter((one) => hasScript(one.child));
  if (skillScripts.length > 0) {
    shown.sections.push(...section('Skills with scripts or additional files', skillScripts.map(label), 'warning'));
  }
  const runsCode = comesOn.some((one) => one.kind === 'agent' || one.kind === 'mcp'
    || (repoOf(one).kind !== 'local' && !pauseOf(ctx, repoOf(one)))) || skillScripts.length > 0
    || scriptsTurnedOn(ctx, data.from, data.to).length > 0;
  const added = view(`Add ${entry.label} temporarily?`, 'Add temporarily', shown);
  // an update of a repository that it takes from is another thing to add
  const commits = [...new Set(comesOn.map((one) => one.plugin.repoKey))].map((key) => ctx.pauseByRepo.get(key)?.commit || '');
  const token = hash([entry.id, [...entry.repositories], commits, added, runsCode]);
  // after the token: what is loaded can change between the look and the addition
  const change = projectChange(ctx, layer, after);
  return { entry, view: change ? { ...added, cost: costLib.changeText(change) } : added, runsCode, token };
}

const FIELDS = ['type', 'id', 'name', 'team', 'follow', 'use', 'changes', 'version', 'replacement'];

// { view, token, change }: what an action would show and write now. token: what the caller was shown, when saving.
function workOut(ctx, action, { token } = {}) {
  if (!Object.hasOwn(ACTIONS, action?.type)) {
    throw invalid('Unknown preset action.');
  }
  const { write, view: shown, change, cost } = ACTIONS[action.type](ctx, action, { token });
  // the cost is added after the token: what is loaded can change between the look and the save
  return { view: cost ? { ...shown, cost } : shown, change, token: hash([FIELDS.map((field) => action[field] ?? null), write, shown]) };
}

// Refuses an action that isn't what was shown.
function checkShown(action, token, now) {
  if (SHOWN.has(action.type) && token !== now) {
    throw stale();
  }
}

module.exports = { usableIn, library, answer, workOut, checkShown, temporaryList, temporaryAddition, savings };
