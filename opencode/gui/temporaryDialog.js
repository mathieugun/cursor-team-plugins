'use strict';

// The picker of temporary additions, a view of the presets dialog (presets.js has its stack and its flows). The server part
// works out its rows. Self-contained: see init.js.

const { frame, helpers } = require('./presetDialog');

const counted = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const keyOf = ({ kind, repoKey, id, name }) => [kind, repoKey, id, name].filter(Boolean).join(':');

// What is left out of a row: for each cause the names, or how many, and the whole reason when it is all that the row has to say.
function leftOut({ group, source, skipped, note }) {
  if (group === 'blocked' && skipped.length === 1 && !note) {
    const [{ name, reason }] = skipped;
    return source.kind === 'item' ? reason[0].toUpperCase() + reason.slice(1) : `${name}: ${reason}`;
  }
  return [...[...new Set(skipped.map((one) => one.why))]
    .map((why) => {
      const names = skipped.filter((one) => one.why === why).map((one) => one.what);
      return names[0] ? `${why[0].toUpperCase()}${why.slice(1)}: ${names.join(', ')}` : `${names.length} ${why}`;
    }), note].filter(Boolean).join(' · ');
}

function drawRow(ui, view, on, row) {
  const { note, text } = helpers(ui);
  const gain = { available: [`+${counted(row.items, 'item')}`, row.tokens], active: ['Already active'] }[row.group] || [];
  const second = [gain.filter(Boolean).join(' · '), row.detail].filter(Boolean); // what it adds, and where it is from
  const left = leftOut(row);
  return ui.frame({
    key: `temporary-row:${keyOf(row.source)}`,
    direction: 'col',
    w: 'full',
    px: 6,
    py: 4,
    radius: 6,
    hover: 'surface-hover',
    focusable: true,
    role: 'button',
    onPress: () => on.choose(view, row),
    label: [row.label, second.join(' · '), left].filter(Boolean).join(', '),
    ...(row.skipped.length > 0 ? { help: row.skipped.map((one) => `${one.name}: ${one.reason}`).join('\n') } : {}),
  }, [
    text(row.label),
    ...second.map((line) => note(line)),
    ...(row.names.length > 0 ? [note(row.names.join(', '))] : []),
    ...(left ? [note(left, { color: 'status-warning' })] : []),
  ]);
}

// on.version(): another number at each drawing, or the list keeps the rows that it has.
function drawTemporary(ui, view, on) {
  const { heading, note, button, text } = helpers(ui);
  const data = view.data;
  const wanted = (on.filter?.Text() || '').trim().toLowerCase();
  const rows = (data?.rows || []).filter((row) => [row.label, row.detail, ...row.names, leftOut(row)].some((text) => text.toLowerCase().includes(wanted)));
  // a heading is a row of the same list, before the first row of its section
  const lines = rows.flatMap((row, i) => (row.section === rows[i - 1]?.section ? [{ row }] : [{ section: row.section }, { row }]));
  return frame(ui, view, [
    heading('Add temporarily'),
    ...(data ? [note(data.scope)] : []),
    ...(on.filter ? [ui.field({ key: 'temporary-filter', editor: on.filter, label: 'Filter', placeholder: 'Filter', w: 'full' })] : []),
  ], data ? [ui.frame({ key: 'temporary-rows', direction: 'col', w: 'full', role: 'list', label: 'Add temporarily', focusGroup: true }, [
    ui.virtualList({
      key: 'temporary-list', w: 'full', scrollY: false, count: lines.length, estimatedRowHeight: 56, version: on.version(),
      rowKey: (i) => (lines[i].row ? keyOf(lines[i].row.source) : `section:${lines[i].section}`),
      renderRow: (i) => (lines[i].row ? drawRow(ui, view, on, lines[i].row)
        : ui.col({ key: `temporary-section:${lines[i].section}`, w: 'full', px: 6, pt: 8, pb: 2 }, [
          text(lines[i].section, { size: 12, weight: 'semibold', color: 'text-weak' }),
        ])),
    }),
  ])] : [], [button('temporary-cancel', 'Cancel', on.back)]);
}

module.exports = { drawTemporary };
