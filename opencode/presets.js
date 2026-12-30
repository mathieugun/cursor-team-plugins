'use strict';

// Personal presets and team starting points (request 100): what each answer says and what each action would write,
// worked out from one fresh read. Nothing here takes a lock or writes: opencode/manager.js does.

const crypto = require('crypto');
const { isScript } = require('../lib/codeVersions');
const { selectionOf } = require('../lib/configured');
const pausing = require('../lib/pausing');
const personal = require('../lib/personal');
const presetActions = require('../lib/presetActions');
const setup = require('../lib/setup');
const temporary = require('../lib/temporary');
const { scopeText } = require('./additions');
const agents = require('./agents');
const collisions = require('./collisions');
const { namingOrder } = require('./effective');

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

// Item id -> what a row or a line says of it.
function indexOf(effectives) {
  const index = new Map();
  for (const { plugin, items } of effectives) {
    const said = new Map(items.map((item) => [item.id, item]));
    for (const child of plugin.children) {
      const item = said.get(child.id);
      index.set(child.id, {
        id: child.id, name: child.name, kind: child.kind, plugin, child, item,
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

// What getState says of the presets. entries: { desc, catalog } of the repositories in use.
function library({ data, merged, entries, usable }) {
  const count = (value) => personal.counts(merged, value, { usable });
  return {
    mine: data.presets.map((preset) => {
      const { items, others, selections, exclusions } = count(preset);
      return {
        id: preset.id, name: preset.name, isDefault: preset.id === data.defaultId,
        projects: presetActions.usage(data, preset.id).count, items, unused: others, unavailable: selections + exclusions,
      };
    }),
    team: entries.flatMap(({ desc, catalog }) => (catalog.presets || []).map((preset) => {
      const { items, others } = count(teamValue(desc, preset));
      return { repoKey: desc.key, repoName: desc.name, name: preset.name, description: preset.description, items, unused: others };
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

// The names, in this project, that are taken: item id -> { winner }. eff: the lasting selection that would load; entries: the
// temporary additions with it, as temporary.overlay gives them.
function collisionsOf(ctx, eff, entries = []) {
  return collisions.resolveCollisions({ items: namingOrder(ctx.effectives, eff, entries), ...ownNames(ctx) }).collisions;
}

const localNote = (desc) => `Changes in ${desc.source} take effect without a review.`;

// The editor's answer, or a team preset's.
function answer(ctx, { id, team } = {}) {
  const index = indexOf(ctx.effectives);
  if (team) {
    const { desc, declared } = teamPreset(ctx, team);
    const { eff } = selectionOf({ catalog: ctx.merged, user: teamValue(desc, declared) });
    const taken = ctx.project ? collisionsOf(ctx, eff) : new Map();
    const chosen = includedIn(ctx.merged, eff).map((one) => index.get(one));
    const row = (one) => ({ id: one.id, name: one.name, kind: one.kind, plugin: one.plugin.name, openable: one.openable });
    return {
      name: declared.name,
      repoName: desc.name,
      description: declared.description,
      local: desc.kind === 'local' ? localNote(desc) : null,
      whole: followedIn(ctx.merged, teamValue(desc, declared)),
      items: chosen.filter((one) => one.usable).map((one) => ({ ...row(one), ...(taken.has(one.id) ? { collision: taken.get(one.id).winner } : {}) })),
      unused: chosen.filter((one) => !one.usable).map((one) => ({ ...row(one), reason: one.reason })),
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

// What an agent may do, by its OpenCode version: the most that a rule gives it, `in some cases` when not for everything.
function agentRights(one, platform) {
  const permissions = one.child.openCode?.agent?.permissions || [];
  return RIGHTS.flatMap(([action, texts]) => {
    const rules = permissions.filter((rule) => agents.matches(action, rule.action, platform));
    const all = rules.findLastIndex((rule) => rule.resource === '*');
    const effects = rules.slice(Math.max(all, 0)).map((rule) => rule.effect); // the last one that fits decides
    const most = ['allow', 'ask', 'deny'].find((effect) => effects.includes(effect));
    return most ? [`${texts[most]}${rules[all]?.effect === most ? '' : ' in some cases'}`] : [];
  });
}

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
      return index.get(entry.id)?.usable ? [label(index.get(entry.id))] : [];
    });
  });
}

const section = (title, items, tone) => (items.length > 0 ? [{ title, items, ...(tone ? { tone } : {}) }] : []);
const notUsed = (ids, index) => section('Not used in OpenCode', ids.map((id) => index.get(id)).filter((one) => !one.usable)
  .map((one) => `${label(one)} — ${one.reason}`));

// What a change of the selection shows, as { about, sections }. here: the change is of this project's setup, where a name
// can be taken. source: the ids that a copy was made from, whose unusable items it may have left out.
function comparison(ctx, index, data, { here = false, source = null, taken: given = null } = {}) {
  let shown = data;
  let taken = given || new Map();
  if (here) {
    // the additions stay whatever the lasting choices become: what they supply isn't turned off
    const [before, after] = [data.from, data.to].map((eff) => temporary.overlay(ctx.merged, eff, entriesOf(ctx)));
    shown = { ...data, from: before.raw, to: after.raw, ...presetActions.selectionData(ctx.merged, before.raw, after.raw, { usable: ctx.usable }) };
    taken = collisionsOf(ctx, data.to, after.entries);
  }
  const { from, to, added, removed, follows, stops, unavailable } = shown;
  const loads = added.items.filter((c) => !taken.has(c.id)).map((c) => index.get(c.id));
  const agentLines = loads.filter((one) => one.kind === 'agent').map((one) => {
    const rights = agentRights(one, ctx.platform);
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
      ...section('Waits for your review', newlyPaused(ctx, index, from, to), 'warning'),
      ...section('Follows new items of', follows),
      ...section('Stops following', stops),
      ...section('Unavailable', choices),
      ...section('Name already used in this project', added.items.filter((c) => taken.has(c.id))
        .map((c) => `${label(index.get(c.id))} — ${taken.get(c.id).winner} has the same name`)),
      ...notUsed(source || includedIn(ctx.merged, to).filter((id) => !before.has(id)), index),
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
    ...notUsed(source, index),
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
    const index = indexOf(ctx.effectives);
    const follow = followChoice(ctx, snapshot);
    const write = { repoKey: desc.key, declared, name, value, project: action.use ? ctx.project : null };
    const change = { type: 'create', name, value, use: Boolean(action.use) };
    const source = includedIn(ctx.merged, selectionOf({ catalog: ctx.merged, user: team }).eff);
    if (action.use) {
      const shown = comparison(ctx, index, presetActions.previewData(ctx.merged, current.preset, value, current.project, { usable: ctx.usable }), { here: true, source });
      shown.about.unshift(`This replaces ${current.preset.name} in this project and keeps all project customizations.`);
      return { write, change, view: view(`Copy ${declared.name} from ${desc.name} and use ${name}?`, 'Copy and use', { ...shown, follow }) };
    }
    return {
      write,
      change,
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
      view: view(`Save the current setup as ${name}`, 'Save', {
        about: [`This project stays on ${preset.name}.`],
        sections: contents(ctx, indexOf(ctx.effectives), value, source),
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
    const shown = comparison(ctx, indexOf(ctx.effectives), presetActions.previewData(ctx.merged, preset, value, null, { usable: ctx.usable }));
    shown.about.unshift(...followers(ctx.data, preset.id), 'Each project keeps its customizations.');
    return {
      write: { id: preset.id, value },
      change: { type: 'edit', id: preset.id, value },
      view: view(`Save changes to ${preset.name}?`, 'Save', shown),
    };
  },

  absorb(ctx) {
    const { preset, project } = projectSetup(ctx);
    if (project.enabled.length === 0 && project.excluded.length === 0) {
      throw invalid('There are no project customizations to save.');
    }
    const value = personal.snapshot(ctx.merged, preset, project, true, { usable: ctx.usable });
    const shown = comparison(ctx, indexOf(ctx.effectives), presetActions.previewData(ctx.merged, preset, value, null, { usable: ctx.usable }));
    shown.about.unshift(
      ...followers(ctx.data, preset.id),
      'The customizations of this project are saved into the preset and cleared here, redundant ones included. Other projects keep theirs.',
    );
    return {
      write: { id: preset.id, value, project: ctx.project, cleared: written(project) },
      change: { type: 'edit', id: preset.id, value, absorb: true },
      view: view(`Save customizations to ${preset.name}?`, 'Save', shown),
    };
  },

  default(ctx, action) {
    const preset = presetById(ctx.data, action.id);
    const old = presetById(ctx.data, ctx.data.defaultId);
    const shown = comparison(ctx, indexOf(ctx.effectives), presetActions.previewData(ctx.merged, old, preset, null, { usable: ctx.usable }));
    const kept = Object.values(ctx.data.projects).filter((p) => p.presetId).length;
    shown.about.unshift(
      `Every project that didn't choose a preset switches from ${old.name} to ${preset.name}.`,
      ...(kept > 0 ? [`${plural(kept, 'project')} chose a preset and keep${kept === 1 ? 's' : ''} it.`] : []),
    );
    return {
      write: { from: old.id, id: preset.id },
      change: { type: 'default', id: preset.id },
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
      shown = comparison(ctx, indexOf(ctx.effectives), presetActions.previewData(ctx.merged, preset, replacement, null, { usable: ctx.usable }));
      shown.about.unshift(
        ...(used.isDefault ? [`${replacement.name} becomes the default, for every project that follows it.`] : []),
        ...(used.count > 0 ? [`${plural(used.count, 'project')} that chose ${preset.name} will use ${replacement.name}.`] : []),
        'Each project keeps its customizations.',
      );
    }
    return {
      write: { id: preset.id, replacement: replacement?.id || null, used },
      change: { type: 'delete', id: preset.id, replacement: replacement?.id },
      view: view(`Delete ${preset.name}?`, 'Delete', shown),
    };
  },

  use(ctx, action) {
    const current = projectSetup(ctx);
    if (action.id !== null && !isText(action.id)) {
      throw invalid('The id of a preset is a text, or null for the default');
    }
    const target = presetById(ctx.data, action.id ?? ctx.data.defaultId);
    const shown = comparison(ctx, indexOf(ctx.effectives),
      presetActions.previewData(ctx.merged, current.preset, target, current.project, { usable: ctx.usable }), { here: true });
    shown.about.unshift(action.id === null
      ? 'This project follows your default preset again. Its customizations stay in place.'
      : 'Your project customizations stay in place.');
    return {
      write: { project: ctx.project, id: action.id, from: current.project.presetId || null, default: ctx.data.defaultId },
      change: { type: 'use', id: action.id ?? undefined },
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

// What the picker lists, in Cursor's order: my presets, the team's, plugins, items. The names that are taken are worked out
// once, and each row asks for its own items alone, so that hundreds of rows stay fast.
function temporaryList(ctx) {
  const { merged, usable } = ctx;
  const index = indexOf(ctx.effectives);
  const { lasting, layer } = projectLayer(ctx);
  const own = ownNames(ctx);
  const nameKey = (item) => `${item.kind} ${item.openCodeName || item.name}`;
  const { active } = collisions.resolveCollisions({ items: namingOrder(ctx.effectives, lasting, layer.entries), ...own });
  const holders = new Map(Object.values(active).flat().filter((item) => item.kind !== 'rule').map((item) => [nameKey(item), item]));
  const position = new Map(ctx.effectives.flatMap(({ items }) => items).map((item, i) => [item.id, i]));
  const extra = temporary.extraItems(merged, layer, (_plugin, child) => usable(child));

  const row = (source, entry, full) => {
    const items = extra(entry).sort((a, b) => position.get(a.id) - position.get(b.id)).map((c) => index.get(c.id).item);
    const present = [...new Set(items.map((item) => holders.get(nameKey(item))).filter(Boolean))];
    const taken = collisions.resolveCollisions({ items: [...present, ...items], ...own }).collisions;
    const unused = full.map((id) => index.get(id)).filter((one) => one && !one.usable);
    const loading = items.filter((item) => !taken.has(item.id));
    return {
      source: { ...source, version: versionOf(entry) },
      label: entry.label,
      detail: entry.source,
      added: temporary.isAdded(layer.entries, entry),
      items: loading.length,
      names: loading.map((item) => item.name),
      skipped: [
        ...unused.map((one) => ({ name: label(one), reason: one.reason })),
        ...items.filter((item) => taken.has(item.id))
          .map((item) => ({ name: label(index.get(item.id)), reason: `${taken.get(item.id).winner} has the same name`, taken: true })),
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
    rows: [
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
    ],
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
  const index = indexOf(ctx.effectives);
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
  const shown = comparison(ctx, index, data, { taken: collisionsOf(ctx, lasting, after.entries), source: full.filter((id) => index.has(id)) });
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
  return { entry, view: added, runsCode, token: hash([entry.id, [...entry.repositories], commits, added, runsCode]) };
}

const FIELDS = ['type', 'id', 'name', 'team', 'follow', 'use', 'changes', 'version', 'replacement'];

// { view, token, change }: what an action would show and write now. token: what the caller was shown, when saving.
function workOut(ctx, action, { token } = {}) {
  if (!Object.hasOwn(ACTIONS, action?.type)) {
    throw invalid('Unknown preset action.');
  }
  const { write, view: shown, change } = ACTIONS[action.type](ctx, action, { token });
  return { view: shown, change, token: hash([FIELDS.map((field) => action[field] ?? null), write, shown]) };
}

// Refuses an action that isn't what was shown.
function checkShown(action, token, now) {
  if (SHOWN.has(action.type) && token !== now) {
    throw stale();
  }
}

module.exports = { usableIn, library, answer, workOut, checkShown, temporaryList, temporaryAddition };
