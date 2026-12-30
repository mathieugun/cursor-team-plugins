'use strict';

// The picker of temporary additions, a view of the presets dialog (presets.js has its stack and its flows). The server part
// works out its rows. Self-contained: see init.js.

const { frame, helpers } = require('./presetDialog');

const counted = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const keyOf = ({ kind, repoKey, id, name }) => [kind, repoKey, id, name].filter(Boolean).join(':');

function drawRow(ui, view, on, row) {
  const { note } = helpers(ui);
  const unused = row.skipped.filter((one) => !one.taken).length;
  const second = [...(row.added ? ['Already added'] : [`+${counted(row.items, 'item')}`, row.tokens]), row.detail].filter(Boolean).join(' · ');
  const left = [unused > 0 && `${unused} not used in OpenCode`, row.skipped.length > unused && `${row.skipped.length - unused} name already used`]
    .filter(Boolean).join(' · ');
  return ui.frame({
    key: `temporary-row:${keyOf(row.source)}`,
    direction: 'col',
    w: 'full',
    px: 6,
    py: 4,
    radius: 6,
    ...(row.added ? { role: 'listitem' } : {
      hover: 'surface-hover', focusable: true, role: 'button', onPress: () => on.choose(view, row),
    }),
    label: [row.label, second].join(', '),
    ...(row.skipped.length > 0 ? { help: row.skipped.map((one) => `${one.name}: ${one.reason}`).join('\n') } : {}),
  }, [
    ui.text(row.label, row.added ? { color: 'text-weak' } : {}),
    note(second),
    ...(row.names.length > 0 ? [note(row.names.join(', '))] : []),
    ...(left ? [note(left, { color: 'status-warning' })] : []),
  ]);
}

// on.version(): another number at each drawing, or the list keeps the rows that it has.
function drawTemporary(ui, view, on) {
  const { heading, note, button } = helpers(ui);
  const data = view.data;
  const wanted = (on.filter?.Text() || '').trim().toLowerCase();
  const rows = (data?.rows || []).filter((row) => [row.label, row.detail, ...row.names].some((text) => text.toLowerCase().includes(wanted)));
  return frame(ui, view, [
    heading('Add temporarily'),
    ...(data ? [note(data.scope)] : []),
    ...(on.filter ? [ui.field({ key: 'temporary-filter', editor: on.filter, label: 'Filter', placeholder: 'Filter', w: 'full' })] : []),
  ], data ? [ui.frame({ key: 'temporary-rows', direction: 'col', w: 'full', role: 'list', label: 'Add temporarily', focusGroup: true }, [
    ui.virtualList({
      key: 'temporary-list', w: 'full', scrollY: false, count: rows.length, estimatedRowHeight: 56, version: on.version(),
      rowKey: (i) => keyOf(rows[i].source),
      renderRow: (i) => drawRow(ui, view, on, rows[i]),
    }),
  ])] : [], [button('temporary-cancel', 'Cancel', on.back)]);
}

module.exports = { drawTemporary };
