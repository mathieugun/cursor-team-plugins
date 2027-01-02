'use strict';

// How the views of the presets dialog are drawn (presets.js has the flows). A view: { kind, flow, data, message, busy,
// loading }, with what its kind adds. Self-contained: see init.js.

const KIND_NAMES = { mcp: 'MCP server' };
const kindName = (kind) => KIND_NAMES[kind] || kind;

// The boxes of the editor's answer: { key, choice, id, on }. A change of the user is kept by its key.
function boxesOf(data) {
  const box = (choice, id, on) => ({ key: `${choice} ${id}`, choice, id, on });
  return [
    ...(data?.plugins || []).flatMap((plugin) => [
      box('follow', plugin.id, plugin.follow),
      ...[...plugin.items, ...plugin.unused].filter((item) => item.on !== undefined).map((item) => box('item', item.id, item.on)),
    ]),
    ...(data?.unavailable || []).map(({ choice, id }) => box(choice, id, true)),
  ];
}

function helpers(ui) {
  const text = (content, props) => ui.text(content, { wrap: true, w: 'full', ...props });
  const note = (content, props) => text(content, { size: 12, color: 'text-weak', ...props });
  const heading = (content, props) => text(content, { weight: 'semibold', ...props });
  const button = (key, label, onPress, props) => ui.button({ key, text: label, onPress, ...props });
  return { text, note, heading, button };
}

// The frame of every view: the head, what scrolls, and the buttons, which are always in view.
function frame(ui, view, head, body, buttons) {
  const { note, text } = helpers(ui);
  return ui.col({ w: 'full', h: 'full', gap: 12, pad: 16 }, [
    ui.col({ w: 'full', gap: 6 }, [
      ...head,
      ...(view.message ? [text(view.message, { color: 'status-danger' })] : []),
    ]),
    ui.col({ key: 'body', grow: 1, minH: 0, w: 'full', gap: 4, scrollY: true }, view.loading && !view.data ? [note('Loading…')] : body),
    ui.row({ w: 'full', gap: 8, wrap: true }, buttons),
  ]);
}

function drawTeams(ui, view, on) {
  const { heading, button, note, text } = helpers(ui);
  return frame(ui, view, [heading(view.title)], view.presets.map((preset) => ui.frame({
    key: `team-preset:${preset.name}`,
    direction: 'col',
    w: 'full',
    pad: 6,
    radius: 6,
    hover: 'surface-hover',
    focusable: true,
    role: 'button',
    label: preset.name,
    onPress: () => on.openTeam(view, preset),
  }, [text(preset.name), note([`${preset.items} item${preset.items === 1 ? '' : 's'}`, preset.cost, preset.description].filter(Boolean).join(' · '))])),
  [button('preset-skip', 'Skip', on.close)]);
}

function drawTeam(ui, view, on) {
  const { heading, button, note, text } = helpers(ui);
  const data = view.data;
  const itemRow = (item, detail, props) => ui.frame({
    key: `preset-item:${item.id}`,
    direction: 'col',
    w: 'full',
    px: 6,
    py: 2,
    radius: 6,
    ...(item.openable ? {
      hover: 'surface-hover', focusable: true, role: 'button', onPress: () => on.openFile(view, item.id),
    } : { role: 'listitem' }),
    label: `${item.name} · ${kindName(item.kind)}`,
  }, [text(`${item.name} · ${kindName(item.kind)} · ${item.plugin}`, props), ...(detail ? [note(detail)] : [])]);
  const part = (title, rows) => (rows.length > 0 ? [heading(title, { size: 12 }), ...rows] : []);
  const body = data ? [
    ...(data.local ? [text(data.local, { color: 'status-warning' })] : []),
    ...data.whole.map((plugin) => note(`It takes all of ${plugin}: following it also brings what the team adds to it later.`)),
    ...part('In this preset', data.items.filter((item) => !item.collision).map((item) => itemRow(item, ''))),
    ...part('Name already used in this project', data.items.filter((item) => item.collision)
      .map((item) => itemRow(item, `${item.collision} has the same name.`))),
    ...part('Not used in OpenCode', data.unused.map((item) => itemRow(item, item.reason, { color: 'text-weaker' }))),
  ] : [];
  return frame(ui, view, data ? [heading(data.name), note([data.repoName, data.description].filter(Boolean).join(' · '))] : [], body, [
    button('preset-copy', 'Make a personal copy…', () => on.copy(view, false), { disabled: !data }),
    ...(view.flow.project ? [button('preset-temporary', 'Add temporarily', () => on.addTeam(view), { disabled: !data, help: view.scope })] : []),
    ...(view.flow.project ? [button('preset-copy-use', 'Copy and use in this project…', () => on.copy(view, true), { disabled: !data })] : []),
    ...(on.depth > 1 ? [button('preset-back', 'Back', on.back)] : []),
    button('preset-close', 'Close', on.close),
  ]);
}

function drawFile(ui, view, on) {
  const { heading, note, button } = helpers(ui);
  const data = view.data;
  const head = data ? [heading(data.title), note(data.about), ...(data.note ? [note(data.note, { color: 'status-warning' })] : [])] : [];
  return frame(ui, view, head, data
    ? [ui.code({ content: data.text, language: on.languageOf(data.about), wrap: true, lineNumbers: true, w: 'full' })]
    : [], [button('preset-back', 'Back', on.back)]);
}

function drawEditor(ui, view, on) {
  const { heading, note, button } = helpers(ui);
  const data = view.data;
  const boxes = new Map(boxesOf(data).map((box) => [box.key, box]));
  const checkbox = (choice, id, label, props) => {
    const key = `${choice} ${id}`;
    const box = boxes.get(key);
    const checked = view.changes.get(key)?.on ?? box.on;
    return ui.checkbox({
      key: `box:${key}`,
      text: label,
      label,
      checked,
      disabled: Boolean(view.busy),
      onChange: () => {
        // only what differs from what was given is a change
        if (!checked === box.on) {
          view.changes.delete(key);
        } else {
          view.changes.set(key, { choice, id, on: !checked });
        }
        on.redraw();
      },
      ...props,
    });
  };
  const wanted = (on.filter?.Text() || '').trim().toLowerCase();
  const matches = (value) => value.toLowerCase().includes(wanted);
  const body = (data?.plugins || []).flatMap((plugin) => {
    const all = matches(plugin.id);
    const items = plugin.items.filter((item) => all || matches(item.id) || matches(item.name));
    const unused = plugin.unused.filter((item) => all || matches(item.id) || matches(item.name));
    if (!all && items.length + unused.length === 0) {
      return [];
    }
    return [
      heading(plugin.id, { mt: 8 }),
      checkbox('follow', plugin.id, `Follow new items of ${plugin.id}`),
      ...items.map((item) => checkbox('item', item.id, `${item.name} · ${kindName(item.kind)}`, { ml: 18 })),
      ...unused.flatMap((item) => [
        item.on === undefined
          ? note(`${item.name} · ${kindName(item.kind)} — ${item.reason}`, { pl: 18, color: 'text-weaker' })
          : checkbox('item', item.id, `${item.name} · ${kindName(item.kind)}`, { ml: 18 }),
        ...(item.on === undefined ? [] : [note(item.reason, { pl: 36, color: 'text-weaker' })]),
      ]),
    ];
  });
  const unavailable = (data?.unavailable || []).filter(({ id }) => matches(id));
  if (unavailable.length > 0) {
    body.push(heading('Unavailable', { mt: 8 }), ...unavailable.map(({ choice, id }) =>
      checkbox(choice, id, `Keep ${choice === 'enabled' ? 'selection' : 'exclusion'} ${id}`)));
  }
  return frame(ui, view, [
    heading(view.id ? `Edit ${data?.name || view.name}` : `New preset ${view.name}`),
    ...(on.filter ? [ui.field({ key: 'preset-filter', editor: on.filter, label: 'Filter', placeholder: 'Filter', w: 'full' })] : []),
  ], body, [
    button('preset-save', view.id ? 'Save…' : 'Save', () => on.saveEditor(view), {
      variant: 'primary', loading: Boolean(view.busy), disabled: !data || Boolean(view.busy || view.loading),
    }),
    button('preset-cancel', 'Cancel', on.back, { disabled: Boolean(view.busy) }),
  ]);
}

// The last look before saving: what the action adds, removes and starts.
function drawLook(ui, view, on) {
  const { heading, note, text, button } = helpers(ui);
  const shown = view.data?.view;
  const body = shown ? [
    ...shown.about.map((line) => text(line)),
    ...(shown.cost ? [note(shown.cost)] : []),
    ...(shown.follow ? [
      ui.radio({
        key: 'preset-today', text: 'Only the items of today', checked: !view.action.follow, onChange: () => on.follow(view, false),
      }),
      ui.radio({
        key: 'preset-follow',
        text: `Also new items of ${shown.follow.plugins.join(', ')}`,
        checked: Boolean(view.action.follow),
        onChange: () => on.follow(view, true),
      }),
    ] : []),
    ...shown.sections.flatMap(({ title, items, tone }) => [
      heading(title, { mt: 8, ...(tone === 'warning' ? { color: 'status-warning' } : {}) }),
      ...items.map((item) => note(item, { pl: 12, color: tone === 'warning' ? 'status-warning' : 'text-strong' })),
    ]),
  ] : [];
  return frame(ui, view, [heading(shown?.title || '')], body, [
    ...(shown ? [button('preset-confirm', shown.confirm, () => on.confirm(view), {
      variant: 'primary', loading: Boolean(view.busy), disabled: Boolean(view.busy || view.loading),
    })] : []),
    button('preset-cancel', on.depth > 1 ? 'Back' : 'Cancel', on.back, { disabled: Boolean(view.busy) }),
  ]);
}

const VIEWS = { teams: drawTeams, team: drawTeam, file: drawFile, editor: drawEditor, look: drawLook };

// on: what the buttons do, with `depth` (how many views there are), `filter` (the editor of the filter) and `languageOf`.
function drawPreset(ui, view, on) {
  return VIEWS[view.kind](ui, view, on);
}

module.exports = { drawPreset, boxesOf, frame, helpers };
