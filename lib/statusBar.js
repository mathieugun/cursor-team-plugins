'use strict';

// What the status bar entry says and what its quick pick offers (request 96). Both start from what My setup shows
// (extension.js setupState), so that they can't disagree. Which state applies and which parts there are is also that of
// OpenCode's control above the message box (request 103). Pure: never requires `vscode`.

const { formatTokens, perChat, statusLines } = require('./context');

// The entry is cut at its end, without "…", past 40% of the window: a long preset name would hide what follows it.
const NAME_MAX = 24;

const STATES = {
  noApi: { icon: '$(error)', words: 'plugins cannot be loaded' },
  unconfigured: { icon: '$(plug)', words: 'not configured' },
  syncing: { icon: '$(sync~spin)', words: 'updating' },
  warning: { icon: '$(warning)', words: 'needs attention' },
  offline: { icon: '$(debug-disconnect)', words: 'offline' },
  ok: { icon: '$(plug)', words: '' },
};

// The first state that applies. attention: the number of rows of Needs attention.
function entryState({ api, configured, setupProblem, syncing, attention, offline }) {
  if (!api) {
    return 'noApi';
  }
  if (!configured) {
    return 'unconfigured';
  }
  if (syncing) {
    return 'syncing';
  }
  if (attention > 0 || setupProblem) {
    return 'warning';
  }
  return offline ? 'offline' : 'ok';
}

// by code points: a cut must not leave half a character
function shortName(name, max) {
  const chars = Array.from(name);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : name;
}

const additionsText = (n) => `${n} temporary addition${n === 1 ? '' : 's'}`;

// The parts of the entry, '' for one that is left out. preset: { id, name }, no id while none is known; onlyPreset: it is
// the single personal one; additions: how many; cost: of the active items, null while they are unknown.
function parts({ preset, onlyPreset, additions, cost, nameMax = NAME_MAX }) {
  return {
    name: preset.id && !onlyPreset ? shortName(preset.name, nameMax) : 'Team plugins',
    additions: additions > 0 ? String(additions) : '',
    cost: cost?.total > 0 ? `~${formatTokens(cost.total)}` : '',
  };
}

// The accessible label, with the full name. unit: see perChat.
function spoken({ state, preset, additions, cost, unit }) {
  const said = [STATES[state].words, preset.id && `preset ${preset.name}`, additions > 0 && additionsText(additions), cost && perChat(cost, unit)]
    .filter(Boolean)
    .join(', ');
  return said ? `Team plugins: ${said}` : 'Team plugins';
}

// The text of the status bar entry and its accessible label.
function entry({ state, preset, onlyPreset, additions, cost }) {
  const { icon, words } = STATES[state];
  if (state === 'noApi' || state === 'unconfigured') {
    const more = state === 'unconfigured' ? `: ${words}` : '';
    return { text: `${icon} Team plugins${more}`, label: `Team plugins: ${words}` };
  }
  const shown = parts({ preset, onlyPreset, additions, cost });
  const text = [`${icon} ${shown.name}`, shown.additions && `$(clock) ${shown.additions}`, shown.cost].filter(Boolean).join(' · ');
  return { text, label: spoken({ state, preset, additions, cost }) };
}

// The first lines of the tooltip. additions: [{ label, source }].
function headLines({ preset, followsDefault, additions, cost }) {
  return [
    preset.id && `Preset: ${preset.name}${followsDefault ? ' (following default)' : ''}`,
    ...(additions.length ? ['Temporary in this window:', ...additions.map((a) => `${a.label} · ${a.source}`)] : []),
    ...(cost ? statusLines(cost) : []),
  ].filter(Boolean);
}

// The quick pick: { title, rows: [{ label, description, action, temporaryId, kind }] }. roots: buildSetupTree's, whose rows
// and texts it takes. separator: vscode.QuickPickItemKind.Separator.
function picker({ roots, preset, active, cost, setupProblem, separator }) {
  const root = (id) => roots.find((r) => r.id === id);
  const additions = (root('temporary')?.children || []).filter((r) => r.temporaryId);
  const attention = root('needs-attention')?.children.length || 0;
  const title = [
    preset.id && preset.name,
    active && `${active.size} active item${active.size === 1 ? '' : 's'}`,
    cost && perChat(cost),
  ].filter(Boolean).join(' · ') || 'Team plugins';
  let problem = '';
  if (setupProblem) {
    problem = "your setup can't be read";
  } else if (attention > 0) {
    problem = `${attention} need${attention === 1 ? 's' : ''} attention`;
  }
  const rows = [
    { label: '$(add) Add temporarily…', action: 'add' },
    ...additions.map((r) => ({ label: `$(close) Remove ${r.label}`, description: r.description, action: 'remove', temporaryId: r.temporaryId })),
    ...(additions.length ? [{ label: '$(clear-all) Clear all temporary additions', action: 'clear' }] : []),
    { label: '', kind: separator },
    ...(preset.id ? [{ label: '$(list-selection) Switch preset…', action: 'switch' }] : []),
    { label: `$(${problem ? 'warning' : 'plug'}) Open Team Plugins`, description: problem, action: 'open' },
  ];
  return { title, rows };
}

module.exports = { entryState, parts, spoken, entry, headLines, picker };
