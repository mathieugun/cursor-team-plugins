'use strict';

const path = require('path');
const { FILE_LIMIT, unlisted } = require('./catalog');
const { baseName, followsDefault } = require('./repos');
const { pullRequestPage } = require('./pullRequest');
const { lastLine } = require('./updates');
const { costOf, costLines, formatTokens, itemLine } = require('./context');
const { belowPlugin, pauseList } = require('./pausing');
const { STATES } = require('./openCode');
const { shortCause, withoutCredentials } = require('./remoteErrors');

const PAUSED_COLOR = 'teamPlugins.pausedItemForeground';

// What the tooltip of a marked item says.
const MARK_LINES = { new: 'New since you last looked', updated: 'Updated since you last looked' };

// What the tooltip and the description of a paused row say (request 60). reason: 'changed' | 'added'.
const PAUSED_CHECKBOX_TOOLTIP = 'Paused: tick to accept this version and turn it on';
const pausedDescription = (reason) => `Paused: ${reason} by update`;
const pausedLine = (reason) =>
  reason === 'added'
    ? 'An update added this item. Show changes opens the diff. Tick it to accept this version.'
    : 'An update changed code this item runs. Show changes opens the diff. Tick it to accept this version.';

// Pauses the file row of a script (entry: lib/pausing.js pausedItems): the row is there before and after, the box, the
// icon and the text only while it is paused. What runs the script stays on, with the version the plugin has.
function pauseFileRow(row, entry) {
  const line =
    entry.reason === 'added'
      ? 'An update added this script. The plugin does not have it yet. Show changes opens it. Tick it to accept it.'
      : 'An update changed this script. The plugin keeps the version it had. Show changes opens the diff. Tick it to accept the new version.';
  row.key = entry.id;
  row.checked = false;
  row.partial = false;
  row.checkboxTooltip = 'Paused: tick to accept this version';
  row.paused = { reason: entry.reason, whole: false };
  row.contextValue = 'script.paused';
  row.description = [pausedDescription(entry.reason), row.mark].filter(Boolean).join(' · ');
  row.tooltip = `${row.tooltip}\n${line}`;
}

const scriptCount = (n) => `${n} ${n === 1 ? 'script' : 'scripts'} paused`;

// What a plugin's item row shows after its name.
const KIND_LABELS = { skill: 'skill', rule: 'rule', command: 'command', agent: 'agent', mcp: 'MCP server' };

function fileRow(owner, kind, label, file) {
  return {
    id: `${kind}:${owner}:${encodeURIComponent(label)}`,
    kind,
    label,
    tooltip: file,
    file,
    children: [],
  };
}

const moreRow = (owner, folder) => ({
  id: `more:${owner}:${encodeURIComponent(folder)}`,
  kind: 'more',
  label: 'more files not shown',
  tooltip: `Only the first ${FILE_LIMIT} files of this folder are listed.`,
  children: [],
});

// Rows for files listed relative to `base` (the owner's folder): a folder row per subfolder, in the listing's order
// (folders already come first). `more`: add the 'more files not shown' row last. `marks` (the files of a non-root skill
// whose update summary is known): Map path relative to `base` -> 'new' | 'updated' | 'deleted'; the rows then name their
// owner and path (`item`, `rel`), carry their mark and a `skillFile` context value, and a folder row shows the marks below
// it. `paused`: Map path relative to `base` -> the entry of a paused script; a folder row counts them (`pausedBelow`).
function fileRows(owner, base, files = [], { more = false, marks = undefined, paused = new Map() } = {}) {
  const rows = [];
  const folders = new Map(); // folder path relative to `base` -> row
  const rowId = (kind, rel) => `${kind}:${owner}:${encodeURIComponent(rel)}`;
  for (const { name, file } of files) {
    const segments = name.split('/');
    let list = rows;
    let folderPath = '';
    for (const segment of segments.slice(0, -1)) {
      folderPath = folderPath ? `${folderPath}/${segment}` : segment;
      let folder = folders.get(folderPath);
      if (!folder) {
        folder = {
          id: rowId('folder', folderPath),
          kind: 'folder',
          label: segment,
          tooltip: path.join(base, ...folderPath.split('/')),
          children: [],
        };
        if (marks) {
          folder.item = owner;
          folder.rel = folderPath;
        }
        folders.set(folderPath, folder);
        list.push(folder);
      }
      list = folder.children;
    }
    const row = { id: rowId('file', name), kind: 'file', label: segments[segments.length - 1], tooltip: file, file, children: [] };
    if (marks) {
      const mark = ['new', 'updated'].includes(marks.get(name)) ? marks.get(name) : null;
      row.item = owner;
      row.rel = name;
      row.mark = mark;
      row.contextValue = mark ? `skillFile.${mark}` : 'skillFile';
      if (mark) {
        row.description = mark;
        row.tooltip = `${file}\n${MARK_LINES[mark]}`;
      }
    }
    if (paused.has(name)) {
      pauseFileRow(row, paused.get(name));
    }
    list.push(row);
  }
  if (marks || paused.size > 0) {
    const relOf = new Map([...folders].map(([rel, folder]) => [folder, rel]));
    // a folder is `new` when every file below it is, `updated` when any is marked
    const summed = (row) => {
      if (row.kind === 'file') {
        return [row];
      }
      const below = row.children.flatMap(summed);
      const mark = below.length > 0 && below.every((r) => r.mark === 'new') ? 'new' : below.some((r) => r.mark) ? 'updated' : null;
      const pausedBelow = below.filter((r) => r.paused).length;
      if (marks) {
        row.mark = mark;
      }
      if (pausedBelow > 0) {
        Object.assign(row, { item: owner, rel: relOf.get(row), pausedBelow });
      }
      if (mark || pausedBelow > 0) {
        row.description = [pausedBelow > 0 ? `${pausedBelow} paused` : '', mark].filter(Boolean).join(' · ');
      }
      if (mark) {
        row.tooltip = `${row.tooltip}\n${MARK_LINES[mark]}`;
      }
      return below;
    };
    rows.filter((r) => r.kind === 'folder').forEach(summed);
  }
  if (more) {
    rows.push(moreRow(owner, ''));
  }
  return rows;
}

const posixBelow = (base, file) => path.relative(base, file).split(path.sep).join('/');

// The rows of a plugin's files that no item lists: its `scripts` folder (what the catalog read of it) and the scripts in
// other folders. scripts: every script of the commit the clone is on, [{ rel, skill }] (none for a local repository or
// the drafts), so that a script an update can pause has its row before and after. paused: Map rel -> entry of the paused
// scripts to show here. Hidden and installed files and what is past the limit are only listed while they are paused.
function pluginFileRows(plugin, scripts, paused) {
  const files = (plugin.scripts || []).map(({ name, file }) => ({ name: `scripts/${name}`, file }));
  const listed = new Set([
    ...files.map((f) => f.name),
    ...plugin.children.flatMap((c) => (c.files || []).map((f) => posixBelow(plugin.dir, f.file))),
  ]);
  const others = scripts
    .filter((s) => !s.skill && !s.rel.startsWith('scripts/') && !listed.has(s.rel) && !s.rel.split('/').some(unlisted))
    .slice(0, FILE_LIMIT)
    .map((s) => s.rel);
  const missing = [...paused.keys()].filter((rel) => !listed.has(rel));
  for (const rel of [...new Set([...others, ...missing])].sort()) {
    files.push({ name: rel, file: path.join(plugin.dir, ...rel.split('/')) });
  }
  const rows = fileRows(plugin.name, plugin.dir, files, { paused });
  const folder = rows.find((r) => r.kind === 'folder' && r.label === 'scripts');
  if (folder && plugin.moreScripts) {
    folder.children.push(moreRow(plugin.name, 'scripts'));
  }
  const folders = rows.filter((r) => r.kind === 'folder').sort((a, b) => (a.label < b.label ? -1 : 1));
  return [...folders, ...rows.filter((r) => r.kind !== 'folder')];
}

// The tooltip line of an updated skill with file marks (Map path -> mark): the first five files that changed.
function changedFilesLine(marks) {
  const names = [...marks].map(([rel, mark]) => (mark === 'deleted' ? `${rel} (deleted)` : rel));
  const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
  return `${MARK_LINES.updated}: ${names.slice(0, 5).join(', ')}${more}`;
}

// The tooltip line of a problem (lib/checks.js): `Problem (line 3): ...`, `Problem: ...` when it has no line.
function problemLine(p) {
  return p.line > 0 ? `Problem (line ${p.line}): ${p.message}` : `Problem: ${p.message}`;
}

// 'error' when one of the problems is an error, else 'warning' when there is one, else null.
function worstProblem(problems) {
  if (problems.some((p) => p.severity === 'error')) {
    return 'error';
  }
  return problems.length > 0 ? 'warning' : null;
}

const problemCount = (n) => `${n} problem${n === 1 ? '' : 's'}`;

// The shortest end of a repository's path or URL that none of the others has.
function endOf(source, others) {
  const segments = (s) => s.split(/[/\\:]+/).filter(Boolean);
  const own = segments(source);
  for (let n = 1; n < own.length; n++) {
    const end = own.slice(-n).join('/');
    if (others.every((other) => segments(other).slice(-n).join('/') !== end)) {
      return end;
    }
  }
  return source;
}

// Covering an item with temporary additions does not change what its checkbox controls. A paused row keeps its
// unchecked box so the user can review and accept the version as usual. The words go between `first` and `rest`, the
// parts of the description: after a pause or a problem on an item, at the end without them.
function showTemporary(row, suppliers, lasting, { first = [row.description], rest = [] } = {}) {
  if (!suppliers?.length) {
    return row;
  }
  row.temporarySuppliers = suppliers.map(({ id }) => id);
  row.contextValue += lasting ? '.temporary' : '.temporaryOnly';
  const count = suppliers.length > 1 ? ` (${suppliers.length})` : '';
  const description = lasting ? 'also temporary' : 'temporary';
  row.description = [...first, description + count, ...rest].filter(Boolean).join(' · ');
  const sources = suppliers.map(({ label, source }) => source ? `${label} (${source})` : label);
  const lines = [row.tooltip, `Temporary in this window from ${sources.join(', ')}`];
  if (lasting && row.checked !== undefined && !row.paused) {
    const line = 'The checkbox changes this project. Temporary additions can still supply this after you untick it.';
    lines.push(line);
    row.checkboxTooltip = [row.checkboxTooltip, line].filter(Boolean).join('\n');
  } else if (!lasting && !row.paused) {
    row.checked = undefined;
    row.icon = 'clock';
  }
  row.tooltip = lines.filter(Boolean).join('\n');
  return row;
}

// draft: the catalog is that of the drafts folder (its plugins and items get the `.draft` context values).
// updates (optional): { marks: Map id -> 'new' | 'updated', last: Map id or plugin name -> the commit that last changed
// it, files: Map skill id -> Map path in the skill -> 'new' | 'updated' | 'deleted' (the changed files of an updated
// skill), now: Date }, with the ids of the merged catalog. paused (request 60): Map id -> entry of lib/pausing.js
// pausedItems, of the items, scripts (paused on their file row) and plugins paused as a whole; `eff` is then the
// selection with the pauses applied (lib/pausing.js applyPauses), whose entries keep the selection before them in `raw`:
// a plugin is ticked from `raw` without temporary additions (its box shown unticked would invite a tick, which accepts
// what is paused), a paused item is unticked, and the counts and the context cost have only what runs.
// scripts: Map plugin name -> its scripts for pluginFileRows. temporary: the lasting selection and Map id ->
// temporary additions supplying it. active: Set of delivered active item ids (setupTree.activeItems), or null while unknown.
function buildTree(catalog, eff, { draft = false, updates = null, paused = new Map(), scripts = new Map(), temporary, active = null } = {}) {
  return catalog.plugins.map((plugin) => {
    const e = eff.get(plugin.name) || { active: false, full: false, included: new Set() };
    const raw = e.raw || e;
    const lasting = temporary?.lasting.get(plugin.name) || raw;
    const suppliersOf = (id) => temporary?.suppliers.get(id) || [];
    const pluginSuppliers = temporary?.suppliers.size
      ? [...new Set([plugin.name, ...plugin.children.map((c) => c.id)].flatMap(suppliersOf))]
      : [];
    const pausedWhole = paused.get(plugin.name) || null;
    const pausedScripts = [...paused.values()].filter((p) => p.kind === 'script' && p.plugin === plugin.name);
    // A paused script shows on the row that lists its file: below an item (the checkout can differ from the commit its
    // `skill` comes from), else below its skill, else below the plugin; in a skill in `scripts/`, on both its rows.
    const itemListing = new Map(plugin.children.flatMap((c) => (c.files || []).map((f) => [posixBelow(plugin.dir, f.file), c.id])));
    const ownerOf = (p) => itemListing.get(p.rel) ?? plugin.children.find((c) => c.id === p.skill)?.id ?? null;
    const inScripts = new Set((plugin.scripts || []).map((f) => `scripts/${f.name}`));
    const pausedFiles = new Map(pausedScripts.filter((p) => ownerOf(p) === null || inScripts.has(p.rel)).map((p) => [p.rel, p]));
    const pausedCount = pausedWhole ? 0 : plugin.children.filter((c) => paused.has(c.id)).length + pausedScripts.length;
    const partial = plugin.children.length > 0 && lasting.active && !lasting.full && !pausedWhole;
    const delivered = active ? plugin.children.filter((c) => active.has(c.id)) : null;
    const parts = [];
    if (plugin.version) {
      parts.push(`v${plugin.version}`);
    }
    if (delivered !== null && plugin.children.length > 0 && (partial || (raw.active && !pausedWhole && delivered.length < plugin.children.length))) {
      parts.push(`${delivered.length}/${plugin.children.length}`);
    }
    if (delivered !== null && delivered.length > 0) {
      const cost = costOf(delivered);
      if (cost.total > 0) {
        parts.push(`~${formatTokens(cost.total)} tokens`);
      }
    }
    let tooltip = plugin.description || plugin.name;
    if (plugin.children.some((c) => c.context)) {
      if (delivered !== null && delivered.length > 0) {
        // a partial plugin with only items that have no context delivered still says "nothing"
        for (const l of costLines({ ...costOf(delivered), known: true }, 'In every chat')) {
          tooltip += `\n${l}`;
        }
      } else if (!raw.active) {
        for (const l of costLines({ ...costOf(plugin.children), known: true }, 'If enabled, in every chat')) {
          tooltip += `\n${l}`;
        }
      } else if (delivered !== null) {
        const selected = plugin.children.filter((c) => (e.active ? e.included : raw.included).has(c.id));
        for (const l of costLines({ ...costOf(selected), known: true }, 'If loaded, in every chat')) {
          tooltip += `\n${l}`;
        }
      }
    }
    const ownProblems = plugin.problems || [];
    const itemProblems = plugin.children.reduce((n, c) => n + (c.problems || []).length, 0);
    const problem = worstProblem([...ownProblems, ...plugin.children.flatMap((c) => c.problems || [])]);
    if (updates) {
      const marks = plugin.children.map((c) => updates.marks.get(c.id));
      for (const mark of ['new', 'updated']) {
        const n = marks.filter((m) => m === mark).length;
        if (n > 0) {
          parts.push(`${n} ${mark}`);
        }
      }
      const last = updates.last.get(plugin.name);
      if (last) {
        tooltip += `\n${lastLine(last, updates.now)}`;
      }
    }
    const itemsWithProblems = plugin.children.filter((c) => (c.problems || []).length > 0).length;
    if (ownProblems.length + itemProblems > 0) {
      parts.push(problemCount(ownProblems.length + itemProblems));
    }
    for (const p of ownProblems) {
      tooltip += `\n${problemLine(p)}`;
    }
    if (itemsWithProblems > 0) {
      tooltip += `\n${itemsWithProblems} item(s) with problems`;
    }
    if (pausedCount > 0) {
      parts.push(`${pausedCount} paused`);
    }
    if (pausedWhole) {
      parts.push(pausedDescription(pausedWhole.reason));
      tooltip += `\n${pausedLine(pausedWhole.reason)}`;
    }
    const pluginContext = (draft ? 'plugin.draft' : 'plugin') + (pausedWhole ? '.paused' : '');
    return showTemporary({
      id: `plugin:${plugin.name}`,
      key: plugin.name,
      kind: 'plugin',
      label: plugin.displayName,
      description: parts.join(' · '),
      tooltip,
      checked: pausedWhole ? false : plugin.children.length > 0 ? lasting.full : lasting.active,
      partial,
      paused: pausedWhole ? { reason: pausedWhole.reason, whole: true } : null,
      checkboxTooltip: pausedWhole
        ? PAUSED_CHECKBOX_TOOLTIP
        : partial
          ? `Partly enabled: ${pluginSuppliers.length > 0 ? lasting.included.size : e.included.size} of ${plugin.children.length} items. Tick to enable all.`
          : '',
      problems: ownProblems,
      itemProblems,
      problem,
      contextValue: pluginContext,
      children: plugin.children.map((c) => {
        const mark = (updates && updates.marks.get(c.id)) || null;
        const lines = [c.description || path.basename(c.file)];
        const costLine = itemLine(c);
        if (costLine) {
          lines.push(costLine);
        }
        const last = updates && updates.last.get(c.id);
        if (last) {
          lines.push(lastLine(last, updates.now));
        }
        const skillFileMarks = updates && c.kind === 'skill' && !c.root ? updates.files?.get(c.id) || new Map() : undefined;
        if (mark) {
          lines.push(mark === 'updated' && skillFileMarks && skillFileMarks.size > 0 ? changedFilesLine(skillFileMarks) : MARK_LINES[mark]);
        }
        const problems = c.problems || [];
        for (const p of problems) {
          lines.push(problemLine(p));
        }
        const hooks = c.kind === 'hooks';
        // `.convertible`: an agent or a server, which has an OpenCode version; `.outdated`: that one can be marked up to date
        const convertible = c.kind === 'agent' || c.kind === 'mcp';
        const context = hooks ? 'hooks' : convertible ? `child.convertible${c.openCode?.state === STATES.outdated ? '.outdated' : ''}` : 'child';
        const kind = hooks ? `${c.events.length} ${c.events.length === 1 ? 'event' : 'events'}` : KIND_LABELS[c.kind] || c.kind;
        const pausedChild = paused.get(c.id) || null;
        if (pausedChild) {
          lines.push(pausedLine(pausedChild.reason));
        }
        const childContext = context + (draft ? '.draft' : '') + (pausedChild ? '.paused' : '');
        const folder = path.dirname(c.file);
        const pausedInside = new Map(
          pausedScripts.filter((p) => ownerOf(p) === c.id).map((p) => [posixBelow(folder, path.join(plugin.dir, ...p.rel.split('/'))), p]),
        );
        const files = [...(c.files || [])];
        for (const rel of pausedInside.keys()) {
          if (!files.some((f) => f.name === rel)) {
            files.push({ name: rel, file: path.join(folder, ...rel.split('/')) }); // hidden, or past the limit
          }
        }
        // a narrow sidebar cuts the end off: what asks for an action comes first
        const urgent = [
          pausedChild ? pausedDescription(pausedChild.reason) : '',
          pausedInside.size > 0 ? scriptCount(pausedInside.size) : '',
          problems.length > 1 ? problemCount(problems.length) : problems.length === 1 ? 'problem' : '',
        ];
        const twin = plugin.children.some((other) => other !== c && other.name === c.name);
        const rel = c.id.slice(plugin.name.length + 1);
        if (twin) {
          lines.push([plugin.repo, plugin.displayName, rel].filter(Boolean).join(' · '));
        }
        // the kind tells two of one name apart, else where they are
        const apart = plugin.children.some((other) => other !== c && other.name === c.name && other.kind === c.kind) ? rel : '';
        const rest = [kind, c.context && c.context.apply === 'always' ? 'always' : '', mark, apart];
        return showTemporary({
          id: `item:${c.id}`,
          key: c.id,
          kind: c.kind,
          label: c.name,
          description: [...urgent, ...rest].filter(Boolean).join(' · '),
          tooltip: lines.join('\n'),
          mark,
          pausedBelow: pausedInside.size,
          problems,
          problem: worstProblem(problems),
          checked: e.included.has(c.id),
          partial: false,
          checkboxTooltip: pausedChild ? PAUSED_CHECKBOX_TOOLTIP : '',
          paused: pausedChild ? { reason: pausedChild.reason, whole: false } : null,
          contextValue: childContext,
          file: c.file,
          children: hooks
            ? c.events.map((event) => fileRow(c.id, 'hookEvent', event, c.file))
            : fileRows(c.id, folder, files, { more: c.moreFiles, marks: skillFileMarks, paused: pausedInside }),
        }, suppliersOf(c.id), lasting.included.has(c.id), { first: urgent, rest });
      }).concat(pluginFileRows(plugin, scripts.get(plugin.name) || [], pausedFiles)),
    }, pluginSuppliers, lasting.active);
  });
}

// The group of local changes of a managed clone (null when there are none; a node without children and with the
// error when git could not read them, so a failure never looks like "no changes"). repoKey: the repository's key.
function buildChangesNode(changes, repoKey, machine = '') {
  if (changes && changes.error) {
    return {
      id: `changes:${repoKey}`,
      kind: 'changes',
      repo: repoKey,
      label: 'Local changes',
      description: 'cannot be read: see the log',
      tooltip: changes.error,
      contextValue: 'changes.error',
      error: changes.error,
      children: [],
    };
  }
  if (!changes || (changes.files.length === 0 && changes.ahead === 0)) {
    return null;
  }
  const parts = [];
  if (changes.files.length > 0) {
    parts.push(`${changes.files.length} file(s)`);
  }
  if (changes.ahead > 0) {
    parts.push(`${changes.ahead} unpushed commit(s)`);
  }
  return {
    id: `changes:${repoKey}`,
    kind: 'changes',
    repo: repoKey,
    label: 'Local changes',
    description: parts.join(' · '),
    tooltip: `Changes in the managed clone on ${machine || 'this machine'} only: your other machines, your Remote-SSH windows and your team don't have them until you push them. Commit and push sends them to the branch this repository follows; Push to a new branch… puts them on a new branch that every Cursor window then follows.`,
    contextValue: 'changes',
    children: changes.files.map((f) => {
      const dir = path.posix.dirname(f.path);
      const node = {
        id: `change:${repoKey}|${f.path}`,
        kind: 'change',
        repo: repoKey,
        label: path.posix.basename(f.path),
        description: dir && dir !== '.' ? `${dir} · ${f.status}` : f.status,
        tooltip: f.path,
        contextValue: 'change',
        path: f.path,
        status: f.status,
        children: [],
      };
      if (f.from !== undefined) {
        // a rename: the diff compares the old path of HEAD with the new file
        node.from = f.from;
        node.tooltip = `${f.from} \u2192 ${f.path}`;
      }
      return node;
    }),
  };
}

// The group of plugin copy files changed both in the repository and in the copy (null when there are none).
// conflicts: [{ plugin (name), rel, source, copy, holder }]; repoKey: the repository's key.
function buildConflictsNode(conflicts, repoKey) {
  if (!conflicts || conflicts.length === 0) {
    return null;
  }
  return {
    id: `conflicts:${repoKey}`,
    kind: 'conflicts',
    repo: repoKey,
    label: 'Conflicts',
    description: `${conflicts.length} file(s)`,
    tooltip: 'Files with unresolved edits from a plugin copy. Both versions are kept until you choose one.',
    contextValue: 'conflicts',
    children: conflicts.map((c) => {
      const dir = path.posix.dirname(c.rel);
      return {
        id: `conflict:${c.holder}|${c.rel}`,
        kind: 'conflict',
        repo: repoKey,
        label: path.posix.basename(c.rel),
        description: dir && dir !== '.' ? `${c.plugin}/${dir}` : c.plugin,
        tooltip: `${c.plugin}/${c.rel}`,
        contextValue: 'conflict',
        plugin: c.plugin,
        rel: c.rel,
        source: c.source,
        copy: c.copy,
        holder: c.holder,
        children: [],
      };
    }),
  };
}

// The state line and icon of a repository. desc: an entry of repos.assignNames; state: { syncing, lastResult }.
// problem: true when the status bar should warn. kind: which state it is, in one word.
function repoStatus(desc, state) {
  const s = state || {};
  if (desc.duplicateOf) {
    return { kind: 'duplicate', text: 'listed twice: not loaded', icon: 'warning', problem: true };
  }
  if (desc.hiddenBy && desc.hiddenBy.reason === 'local') {
    return { kind: 'hidden', text: 'replaced by your local clone', icon: 'circle-slash', problem: false };
  }
  if (desc.hiddenBy) {
    return { kind: 'hidden', text: `same name as ${desc.hiddenBy.source}: not loaded`, icon: 'warning', problem: true };
  }
  if (s.syncing) {
    return { kind: 'syncing', text: 'updating…', icon: 'sync~spin', problem: false };
  }
  // a symbolic link on disk in a plugin (lib/teamLinks.js) or a layout that is refused (lib/layout.js): that plugin is not copied, and nothing is pushed. A sync that
  // fails is said with it.
  if (s.link) {
    const failing = canSyncAgain(desc, s.lastResult);
    const sync = failing ? ` · ${repoStatus(desc, { lastResult: s.lastResult }).text}` : '';
    return { kind: 'error', text: `error: ${s.link.message}${sync}`, icon: 'warning', problem: true };
  }
  if (desc.kind === 'drafts') {
    return { kind: 'drafts', text: 'only on this machine', icon: 'edit', problem: false };
  }
  if (desc.kind === 'local') {
    return { kind: 'local', text: 'local clone', icon: 'folder', problem: false };
  }
  const r = s.lastResult;
  if (!r) {
    return { kind: 'idle', text: 'not synced yet', icon: 'repo', problem: false };
  }
  switch (r.kind) {
    case 'conflict':
      return { kind: 'conflict', text: 'updates paused: conflict', icon: 'warning', problem: true };
    case 'error':
      return { kind: 'error', text: `error: ${r.message}`, icon: 'warning', problem: true };
    case 'offline':
      return { kind: 'offline', text: 'offline', icon: 'debug-disconnect', problem: false };
    case 'busy':
      return { kind: 'busy', text: 'another window is updating it', icon: 'sync', problem: false };
    case 'waiting':
      return { kind: 'waiting', text: 'Update available', icon: 'cloud-download', problem: false };
    default:
      return { kind: 'ok', text: 'up to date', icon: 'repo', problem: false };
  }
}

// Whether another sync can repair what the last one of a repository said.
const canSyncAgain = (desc, lastResult) => desc.kind === 'managed' && !desc.duplicateOf && !desc.hiddenBy
  && ['conflict', 'error', 'offline'].includes(lastResult?.kind);

// Whether the last sync is itself a problem. Being offline is none, though another sync can end it.
const syncFailed = (desc, lastResult) => canSyncAgain(desc, lastResult) && lastResult.kind !== 'offline';

// The problem of a repository in two or three words, '' when it has none. state: that of repoStatus; a sync in progress
// keeps what the last one said, so that the row doesn't come and go.
function repoCause(desc, state) {
  if (!repoStatus(desc, { ...state, syncing: false }).problem) {
    return '';
  }
  if (desc.duplicateOf) {
    return 'listed twice';
  }
  if (desc.hiddenBy) {
    return 'name already used';
  }
  return state.link && !syncFailed(desc, state.lastResult) ? 'cannot be loaded' : shortCause(state.lastResult);
}

// The tooltip line of the branch a managed repository follows, with the team's default branch when it is known.
function branchLine(branch, defaultBranch, onDefault, projectBranch = '') {
  if (projectBranch) {
    if (onDefault) {
      return `Branch: ${branch} (set in this project; team's default branch)`;
    }
    return defaultBranch
      ? `Branch: ${branch} (set in this project; team's default branch: ${defaultBranch})`
      : `Branch: ${branch} (set in this project)`;
  }
  if (!branch) {
    return defaultBranch ? `Branch: ${defaultBranch} (team's default branch)` : "Branch: team's default branch";
  }
  if (onDefault) {
    return `Branch: ${branch} (team's default branch)`;
  }
  return defaultBranch ? `Branch: ${branch} (team's default branch: ${defaultBranch})` : `Branch: ${branch}`;
}

// The node of a repository: its groups and plugins as children. The description has only what is worth knowing: the
// counts of active items (inventory, optional: { active, total }), a branch that is not the default, a state that is not
// "up to date", the local changes, the counts of the update summary (counts, optional: { new, updated, removed }) and the
// problems of the repository itself (problems, optional: lib/checks.js).
// contextValue: repo.drafts, repo.local, or for a managed repository repo.managed or repo.managed.projectBranch (the
// project pins the branch), followed by .otherBranch when it follows a branch that is not the team's known default
// branch, then .pullRequest when the hosting service's pull request page can be built from the URL.
function buildRepoNode(desc, state, children, counts, problems, inventory, apart = '') {
  const s = state || {};
  const status = repoStatus(desc, s);
  const since = counts
    ? [
        [counts.new, 'new'],
        [counts.updated, 'updated'],
        [counts.removed, 'removed'],
      ]
        .filter(([n]) => n > 0)
        .map(([n, word]) => `${n} ${word}`)
    : [];
  const defaultBranch = s.defaultBranch || '';
  const onDefault = followsDefault(desc.branch, defaultBranch);
  const lines = [
    desc.kind === 'drafts'
      ? 'Drafts: plugins you are writing, only on this machine. Move one to a repository to share it.'
      : `Repository: ${desc.source}`,
  ];
  if (desc.kind === 'managed') {
    lines.push(branchLine(desc.branch, defaultBranch, onDefault, desc.projectBranch || ''));
  }
  lines.push(`Folder: ${desc.dir}`);
  if (s.lastResult && s.lastResult.head) {
    lines.push(`Commit: ${String(s.lastResult.head).slice(0, 7)}`);
  }
  if (s.lastCheck) {
    lines.push(`Last check: ${new Date(s.lastCheck).toTimeString().slice(0, 5)}`);
  }
  if (since.length > 0) {
    lines.push(`Since you last looked: ${since.join(', ')} (What changed)`);
  }
  const own = problems || [];
  for (const p of own) {
    lines.push(problemLine(p));
  }
  if (inventory) {
    lines.push(`Active: ${inventory.active} of ${inventory.total} item${inventory.total === 1 ? '' : 's'}`);
  }
  const changed = s.changes && !s.changes.error ? s.changes.files.length + s.changes.ahead : 0;
  const changesText = changed > 0 ? `${changed} local change${changed === 1 ? '' : 's'}` : '';
  if (changesText) {
    lines.push(changesText);
  }
  lines.push(`State: ${status.text}`);
  if (s.lastResult && s.lastResult.kind === 'waiting' && Array.isArray(s.lastResult.items)) {
    lines.push(`Waiting: it will pause ${pauseList(s.lastResult.items)}. Sync now installs it.`);
  }
  // counts first: a narrow sidebar cuts the end off
  const parts = inventory ? [`${inventory.active}/${inventory.total}`] : [];
  if (desc.kind === 'managed' && desc.projectBranch) {
    parts.push(`${desc.branch} (project)`);
  } else if (desc.kind === 'managed' && !onDefault) {
    parts.push(desc.branch);
  }
  if (status.kind !== 'ok') {
    parts.push(status.text);
  }
  if (changesText) {
    parts.push(changesText);
  }
  parts.push(...since);
  if (own.length > 0) {
    parts.push(problemCount(own.length));
  }
  if (apart) {
    parts.push(apart);
  }
  let contextValue = desc.kind === 'drafts' ? 'repo.drafts' : 'repo.local';
  if (desc.kind === 'managed') {
    contextValue = desc.projectBranch ? 'repo.managed.projectBranch' : 'repo.managed';
    if (!onDefault && defaultBranch !== '') {
      contextValue += '.otherBranch';
      if (pullRequestPage({ url: desc.url, branch: desc.branch, target: defaultBranch })) {
        contextValue += '.pullRequest';
      }
    }
  }
  return {
    id: `repo:${desc.key}`,
    kind: 'repo',
    key: desc.key,
    label: desc.name,
    description: parts.join(' · '),
    icon: status.icon,
    tooltip: lines.join('\n'),
    contextValue,
    children: children || [],
  };
}

// The file decoration of a plugin, item or skill file row. A pause takes precedence over an update's colour.
function itemDecoration(mark, paused = false) {
  if (!mark && !paused) {
    return null;
  }
  const badge = mark === 'new' ? 'N' : mark === 'updated' ? 'M' : '';
  const color = paused ? PAUSED_COLOR : mark === 'new' ? 'teamPlugins.newItemForeground' : 'teamPlugins.updatedItemForeground';
  return { badge, color };
}

// The rows the view opens itself at: Map id -> { state: 'paused' | 'new' | 'updated' | 'warning' | 'changes' | 'conflicts',
// parents: the ids of the rows above it, outermost first }, of the paused, marked and warned plugins, items and files, and
// of the groups of local changes and of conflicts, so that a repository opens once when its first one appears. A folder
// only sums up what is below it. Only OpenCode's rows have `warning`.
function rowsToShow(roots) {
  const found = new Map();
  const walk = (nodes, parents) => {
    for (const node of nodes) {
      const group = node.kind === 'conflicts' || (node.kind === 'changes' && !node.error) ? node.kind : null;
      const state = node.paused ? 'paused' : node.kind === 'folder' ? null : node.mark || (node.warning ? 'warning' : group);
      if (state) {
        found.set(node.id, { state, parents });
      }
      walk(node.children || [], [...parents, node.id]);
    }
  };
  walk(roots, []);
  return found;
}

// How much a state of rowsToShow asks to be seen.
const ROW_RANK = { warning: 1, new: 2, updated: 2, changes: 2, conflicts: 2, paused: 3 };

// Of rowsToShow, the ids the view did not open itself at yet. shown: Map id -> state, as it last did. A row that is
// still as important says nothing new, one that became more so does.
function rowsNotShown(rows, shown) {
  return [...rows].filter(([id, r]) => !shown.has(id) || ROW_RANK[r.state] > ROW_RANK[shown.get(id)]).map(([id]) => id);
}

// A repository whose plugins are loaded (not listed twice, not replaced by another of the same name).
function isActive(desc) {
  return !desc.duplicateOf && !desc.hiddenBy;
}

// The drafts folder with no plugin and no conflict in it: the view and the status tooltip leave it out.
function isEmptyDrafts(desc, catalog, conflicts) {
  return (
    desc.kind === 'drafts' &&
    !((catalog && catalog.plugins) || []).some((p) => p.repoKey === desc.key) &&
    !(conflicts || []).some((c) => c.repo === desc.key)
  );
}

// Assembles the tree of Catalog from resolved repository descriptors (`descs`), merged `catalog`, per-repo `catalogs`
// Map (for catalog problems), resolved `states` Map (keyed by `desc.key`, with `defaultBranch` already populated and
// `updates` holding repository-relative IDs), effective selection, the ids of the active items (`active`,
// lib/setupTree.js activeItems, null while unknown), plugin copy `conflicts`, optional `machine` name, and optional
// `now` Date (sampled once for the whole build). The roots are the repositories and the row that adds one, or nothing, so
// that the welcome text shows. Returns `{ roots, pluginNodes }`, where `pluginNodes` lists the plugin rows for
// decorations.
function buildRepositoryTree({
  descs = [],
  catalog = { plugins: [] },
  catalogs = new Map(),
  states = new Map(),
  eff = new Map(),
  active = null,
  conflicts = [],
  machine = '',
  now = new Date(),
  paused = new Map(),
  temporary,
} = {}) {
  const catalogPlugins = (catalog && catalog.plugins) || [];
  const allConflicts = conflicts || [];
  const pluginNodes = [];
  const nameOf = (d) => d.name || baseName(d.source);
  const placeOf = (d) => withoutCredentials(d.source);
  const repoNodes = (descs || [])
    // a link can hide every draft: its row stays, with the error
    .filter((d) => states?.get(d.key)?.link || !isEmptyDrafts(d, catalog, allConflicts))
    .map((d) => {
      const s = (states && states.get(d.key)) || {};
      const children = [
        buildConflictsNode(
          allConflicts.filter((c) => c.repo === d.key),
          d.key,
        ),
        buildChangesNode(s.changes, d.key, machine),
      ].filter((n) => n);
      let plugins = [];
      const loaded = isActive(d);
      const own = loaded ? catalogPlugins.filter((p) => p.repoKey === d.key) : [];
      const items = own.flatMap((p) => p.children);
      const inventory = active && items.length > 0 ? { active: items.filter((c) => active.has(c.id)).length, total: items.length } : null;
      const summary = loaded && d.kind !== 'drafts' ? s.updates : null;
      if (loaded) {
        // the summary has the repository's own ids; the merged catalog prefixes them with its name
        const prefix = `${d.name}:`;
        const upd = summary && {
          marks: new Map([...(summary.marks || [])].map(([id, mark]) => [prefix + id, mark])),
          last: new Map([...(summary.last || [])].map(([id, commit]) => [prefix + id, commit])),
          files: new Map(
            [...(summary.files || [])].map(([id, ch]) => [
              prefix + id,
              new Map([...ch].map(([rel, c]) => [rel, c.mark])),
            ]),
          ),
          now,
        };
        const scripts = new Map(
          ((s.code && s.code.code.plugins) || []).map((p) => [
            prefix + p.id,
            p.scripts.map((c) => ({ rel: belowPlugin(p, c.file), skill: c.skill || null })),
          ]),
        );
        plugins = buildTree({ plugins: own }, eff, {
          draft: d.kind === 'drafts',
          updates: upd,
          paused,
          scripts,
          temporary,
          active,
        });
        pluginNodes.push(...plugins);
        children.push(...plugins);
      }
      if (plugins.length === 0 && s.lastResult && ['error', 'offline'].includes(s.lastResult.kind)) {
        children.push({
          id: `sync-error:${d.key}`,
          kind: 'error',
          label: `Sync failed: ${s.lastResult.message}`,
          description: '',
          tooltip: s.lastResult.message,
          contextValue: 'error',
          children: [],
        });
      }
      // repositories of one name: where each is tells them apart
      const twins = (descs || []).filter((other) => other !== d && nameOf(other) === nameOf(d)).map(placeOf).filter((place) => place !== placeOf(d));
      return buildRepoNode(
        { ...d, name: nameOf(d) },
        s,
        children,
        summary ? summary.counts : undefined,
        loaded ? (catalogs?.get(d.key) || {}).problems : undefined,
        inventory,
        twins.length > 0 ? endOf(placeOf(d), twins) : '',
      );
    });
  const add = { id: 'add-repository', kind: 'add', label: 'Add repository…', description: '', tooltip: 'Follow a team plugin repository', children: [] };
  return { roots: repoNodes.length > 0 ? [...repoNodes, add] : [], pluginNodes };
}

module.exports = {
  KIND_LABELS,
  isActive,
  isEmptyDrafts,
  buildTree,
  buildRepositoryTree,
  itemDecoration,
  rowsToShow,
  rowsNotShown,
  PAUSED_COLOR,
  buildChangesNode,
  buildConflictsNode,
  repoStatus,
  repoCause,
  canSyncAgain,
  syncFailed,
  buildRepoNode,
  endOf,
  pausedDescription,
  pausedLine,
  showTemporary,
};
