'use strict';

const path = require('path');
const { FILE_LIMIT, unlisted } = require('./catalog');
const { baseName, followsDefault } = require('./repos');
const { pullRequestPage } = require('./pullRequest');
const { lastLine } = require('./updates');
const { costOf, costLines, formatTokens, itemLine } = require('./context');
const { belowPlugin, pauseList } = require('./pausing');

const PAUSED_COLOR = 'teamPlugins.pausedItemForeground';

// What a project override says of a plugin or item, in its tooltip.
const PROJECT_STATES = {
  all: 'Enabled in this project',
  some: 'Partly enabled in this project',
  disabled: 'Disabled in this project',
  someDisabled: 'Partly disabled in this project',
  mixed: 'Overridden in this project',
};

const PROJECT_LINES = Object.fromEntries(
  Object.entries(PROJECT_STATES).map(([k, v]) => [k, `${v} (.vscode/settings.json)`]),
);

const DISABLED_CHECKBOX_TOOLTIP = 'Disabled in this project. Tick to enable in every project.';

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
  row.description = [row.mark, pausedDescription(entry.reason)].filter(Boolean).join(' · ');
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
        row.description = [mark, pausedBelow > 0 ? `${pausedBelow} paused` : ''].filter(Boolean).join(' · ');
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

function withProjectLine(text, state) {
  return state ? `${text}\n${PROJECT_LINES[state]}` : text;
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

// draft: the catalog is that of the drafts folder (its plugins and items get the `.draft` context values).
// updates (optional): { marks: Map id -> 'new' | 'updated', last: Map id or plugin name -> the commit that last changed
// it, files: Map skill id -> Map path in the skill -> 'new' | 'updated' | 'deleted' (the changed files of an updated
// skill), now: Date }, with the ids of the merged catalog. paused (request 60): Map id -> entry of lib/pausing.js
// pausedItems, of the items, scripts (paused on their file row) and plugins paused as a whole; `eff` is then the
// selection with the pauses applied (lib/pausing.js applyPauses), whose entries keep the selection before them in `raw`:
// a plugin is ticked and counted from `raw`, a paused item is unticked, and the context cost counts only what runs.
// scripts: Map plugin name -> its scripts for pluginFileRows.
function buildTree(catalog, eff, project, { draft = false, updates = null, paused = new Map(), scripts = new Map() } = {}) {
  const proj = project || {};
  const pEnabled = new Set(proj.enabled || []);
  const pDisabled = new Set(proj.disabled || []);
  return catalog.plugins.map((plugin) => {
    const e = eff.get(plugin.name) || {
      active: false,
      full: false,
      included: new Set(),
      fromProject: new Set(),
      disabledByProject: new Set(),
    };
    const raw = e.raw || e;
    const fromProject = e.fromProject || new Set();
    const disabledByProject = e.disabledByProject || new Set();
    const pausedWhole = paused.get(plugin.name) || null;
    const pausedScripts = [...paused.values()].filter((p) => p.kind === 'script' && p.plugin === plugin.name);
    // A paused script shows on the row that lists its file: below an item (the checkout can differ from the commit its
    // `skill` comes from), else below its skill, else below the plugin; in a skill in `scripts/`, on both its rows.
    const itemListing = new Map(plugin.children.flatMap((c) => (c.files || []).map((f) => [posixBelow(plugin.dir, f.file), c.id])));
    const ownerOf = (p) => itemListing.get(p.rel) ?? plugin.children.find((c) => c.id === p.skill)?.id ?? null;
    const inScripts = new Set((plugin.scripts || []).map((f) => `scripts/${f.name}`));
    const pausedFiles = new Map(pausedScripts.filter((p) => ownerOf(p) === null || inScripts.has(p.rel)).map((p) => [p.rel, p]));
    const pausedCount = pausedWhole ? 0: plugin.children.filter((c) => paused.has(c.id)).length + pausedScripts.length;
    const partial = plugin.children.length > 0 && raw.active && !raw.full && !pausedWhole;
    let projectState = null;
    if (plugin.children.length === 0) {
      if (disabledByProject.size > 0) {
        projectState = 'disabled';
      } else if (fromProject.size > 0) {
        projectState = 'all';
      }
    } else {
      const hasEnabled = fromProject.size > 0;
      const hasDisabled = disabledByProject.size > 0;
      if (hasEnabled && hasDisabled) {
        projectState = 'mixed';
      } else if (hasDisabled) {
        projectState = disabledByProject.size === plugin.children.length ? 'disabled' : 'someDisabled';
      } else if (hasEnabled) {
        projectState = [...raw.included].every((id) => fromProject.has(id)) ? 'all' : 'some';
      }
    }
    const parts = [];
    if (plugin.version) {
      parts.push(`v${plugin.version}`);
    }
    if (projectState === 'disabled') {
      parts.push('disabled in this project');
    }
    if (partial) {
      parts.push(`${raw.included.size}/${plugin.children.length}`);
    }
    const counted = e.active ? plugin.children.filter((c) => e.included.has(c.id)) : plugin.children;
    const cost = costOf(counted);
    if (e.active && cost.total > 0) {
      parts.push(`~${formatTokens(cost.total)} tokens`);
    }
    let tooltip = withProjectLine(plugin.description || plugin.name, projectState);
    if (plugin.children.some((c) => c.context)) {
      // a partial plugin with only items that have no context ticked still says "nothing"
      const costPrefix = e.active ? 'In every chat' : 'If enabled, in every chat';
      for (const l of costLines({ ...cost, known: true }, costPrefix)) {
        tooltip += `\n${l}`;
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
    const allEnabled =
      plugin.children.length === 0 ? fromProject.size > 0 : fromProject.size === plugin.children.length;
    const allDisabled =
      plugin.children.length === 0 ? disabledByProject.size > 0 : disabledByProject.size === plugin.children.length;
    const anyOverride =
      fromProject.size > 0 ||
      disabledByProject.size > 0 ||
      pEnabled.has(plugin.name) ||
      pDisabled.has(plugin.name) ||
      plugin.children.some((c) => pEnabled.has(c.id) || pDisabled.has(c.id));
    const pluginContext =
      (draft
        ? 'plugin.draft'
        : allEnabled && disabledByProject.size === 0
          ? 'plugin.projectEnabled'
          : allDisabled && fromProject.size === 0
            ? 'plugin.projectDisabled'
            : anyOverride
              ? 'plugin.projectPartial'
              : 'plugin') + (pausedWhole ? '.paused' : '');
    return {
      id: `plugin:${plugin.name}`,
      key: plugin.name,
      kind: 'plugin',
      label: plugin.displayName,
      description: parts.join(' · '),
      tooltip,
      checked: pausedWhole ? false : plugin.children.length > 0 ? raw.full : raw.active,
      partial,
      paused: pausedWhole ? { reason: pausedWhole.reason, whole: true } : null,
      checkboxTooltip: pausedWhole
        ? PAUSED_CHECKBOX_TOOLTIP
        : partial
          ? `Partly enabled: ${raw.included.size} of ${plugin.children.length} items. Tick to enable all.`
          : projectState === 'disabled'
            ? DISABLED_CHECKBOX_TOOLTIP
            : '',
      project: projectState,
      problems: ownProblems,
      itemProblems,
      problem,
      contextValue: pluginContext,
      children: plugin.children.map((c) => {
        const childProject = disabledByProject.has(c.id) ? 'disabled' : fromProject.has(c.id) ? 'all' : null;
        const mark = (updates && updates.marks.get(c.id)) || null;
        const lines = [withProjectLine(c.description || path.basename(c.file), childProject)];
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
        const context = hooks ? 'hooks' : 'child';
        const kind = hooks ? `${c.events.length} ${c.events.length === 1 ? 'event' : 'events'}` : KIND_LABELS[c.kind] || c.kind;
        const pausedChild = paused.get(c.id) || null;
        if (pausedChild) {
          lines.push(pausedLine(pausedChild.reason));
        }
        const childContext =
          (draft
            ? `${context}.draft`
            : childProject === 'all'
              ? `${context}.projectEnabled`
              : childProject === 'disabled'
                ? `${context}.projectDisabled`
                : context) + (pausedChild ? '.paused' : '');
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
        return {
          id: `item:${c.id}`,
          key: c.id,
          kind: c.kind,
          label: c.name,
          description:
            kind +
            (c.context && c.context.apply === 'always' ? ' · always' : '') +
            (childProject === 'disabled' ? ' · disabled in this project' : '') +
            (mark ? ` · ${mark}` : '') +
            (problems.length > 0 ? ` · ${problems.length === 1 ? 'problem' : problemCount(problems.length)}` : '') +
            (pausedChild ? ` · ${pausedDescription(pausedChild.reason)}` : '') +
            (pausedInside.size > 0 ? ` · ${scriptCount(pausedInside.size)}` : ''),
          tooltip: lines.join('\n'),
          mark,
          pausedBelow: pausedInside.size,
          problems,
          problem: worstProblem(problems),
          checked: e.included.has(c.id),
          partial: false,
          checkboxTooltip: pausedChild ? PAUSED_CHECKBOX_TOOLTIP : childProject === 'disabled' ? DISABLED_CHECKBOX_TOOLTIP : '',
          paused: pausedChild ? { reason: pausedChild.reason, whole: false } : null,
          project: childProject,
          contextValue: childContext,
          file: c.file,
          children: hooks
            ? c.events.map((event) => fileRow(c.id, 'hookEvent', event, c.file))
            : fileRows(c.id, folder, files, { more: c.moreFiles, marks: skillFileMarks, paused: pausedInside }),
        };
      }).concat(pluginFileRows(plugin, scripts.get(plugin.name) || [], pausedFiles)),
    };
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

// The group of partial-copy files changed both in the repository and in the copy (null when there are none).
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
    tooltip: conflicts.some((c) => c.managed)
      ? 'Files with unresolved edits from a plugin copy. Both versions are kept until you choose one.'
      : 'Files changed both in the repository and in a partial copy since the last sync. Both versions are kept until you choose one.',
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

function withOtherClones(desc, status) {
  if (!Array.isArray(desc.otherClones) || desc.otherClones.length === 0) {
    return status;
  }
  return {
    ...status,
    icon: status.icon === 'repo' ? 'warning' : status.icon,
    problem: true,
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
    return withOtherClones(desc, { kind: 'syncing', text: 'updating…', icon: 'sync~spin', problem: false });
  }
  // a symbolic link in a plugin (lib/teamLinks.js): nothing of the repository is copied or pushed. An update that fails
  // is said with it: the repair may be on the server already.
  if (s.link) {
    const failing = desc.kind === 'managed' && ['conflict', 'error', 'offline'].includes(s.lastResult?.kind);
    const sync = failing ? ` · ${repoStatus(desc, { lastResult: s.lastResult }).text}` : '';
    return withOtherClones(desc, { kind: 'error', text: `error: ${s.link.message}${sync}`, icon: 'warning', problem: true });
  }
  if (desc.kind === 'drafts') {
    return { kind: 'drafts', text: 'only on this machine', icon: 'edit', problem: false };
  }
  if (desc.kind === 'local') {
    return { kind: 'local', text: 'local clone', icon: 'folder', problem: false };
  }
  const r = s.lastResult;
  if (!r) {
    return withOtherClones(desc, { kind: 'idle', text: 'not synced yet', icon: 'repo', problem: false });
  }
  switch (r.kind) {
    case 'conflict':
      return { kind: 'conflict', text: 'updates paused: conflict', icon: 'warning', problem: true };
    case 'error':
      return { kind: 'error', text: `error: ${r.message}`, icon: 'warning', problem: true };
    case 'offline':
      return withOtherClones(desc, { kind: 'offline', text: 'offline', icon: 'debug-disconnect', problem: false });
    case 'busy':
      return withOtherClones(desc, { kind: 'busy', text: 'another window is updating it', icon: 'sync', problem: false });
    case 'waiting':
      return withOtherClones(desc, { kind: 'waiting', text: 'Update available', icon: 'cloud-download', problem: false });
    default:
      return withOtherClones(desc, { kind: 'ok', text: 'up to date', icon: 'repo', problem: false });
  }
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

// The node of a repository: its state, then its groups and plugins as children. counts (optional): { new, updated,
// removed } of the update summary. problems (optional): the problems of the repository itself (lib/checks.js).
// contextValue: repo.drafts, repo.local, or for a managed repository repo.managed or repo.managed.projectBranch (the
// project pins the branch), followed by .otherBranch when it follows a branch that is not the team's known default
// branch, then .pullRequest when the hosting service's pull request page can be built from the URL.
function buildRepoNode(desc, state, children, counts, problems) {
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
  const otherClones = Array.isArray(desc.otherClones) ? desc.otherClones : [];
  if (otherClones.length > 0) {
    lines.push(
      `Other clone${otherClones.length === 1 ? '' : 's'} on disk: ${otherClones.join(', ')} (using ${desc.dir}; check for unpublished changes).`,
    );
  }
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
  lines.push(`State: ${status.text}`);
  if (s.lastResult && s.lastResult.kind === 'waiting' && Array.isArray(s.lastResult.items)) {
    lines.push(`Waiting: it will pause ${pauseList(s.lastResult.items)}. Sync now installs it.`);
  }
  const parts = [status.text, ...since];
  if (desc.kind === 'managed' && desc.projectBranch) {
    parts.unshift(`${desc.branch} (project)`);
  } else if (desc.kind === 'managed' && !onDefault) {
    parts.unshift(desc.branch);
  }
  if (otherClones.length > 0) {
    parts.push(`${otherClones.length} other clone${otherClones.length === 1 ? '' : 's'} on disk`);
  }
  if (own.length > 0) {
    parts.push(problemCount(own.length));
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

// The nodes of the repositories a project needs but the user doesn't follow. missing: repos.missingRepos result;
// unlocated: names of repositories the project's settings don't locate.
function buildMissingNodes(missing, unlocated) {
  const nodes = (missing || []).map((e) => ({
    id: `missing:${e.normalized}`,
    kind: 'missing',
    label: e.name || baseName(e.url),
    description: 'needed by this project · not followed',
    tooltip: `${e.url}\nThis project uses plugins from this repository, which you don't follow.`,
    contextValue: 'missing',
    url: e.url,
    branch: e.branch,
    children: [],
  }));
  for (const name of unlocated || []) {
    nodes.push({
      id: `unlocated:${name}`,
      kind: 'missing',
      label: name,
      description: 'needed by this project · location unknown',
      tooltip: `This project uses plugins from repository ${name}, which you don't follow, and its settings don't say where it is (teamPlugins.projectRepositories).`,
      contextValue: 'missing.unknown',
      children: [],
    });
  }
  return nodes;
}

// The file decoration of a plugin, item or skill file row: null, or { badge, color } (color: a theme colour id or null).
// project: 'all' | 'some' | 'disabled' | 'someDisabled' | 'mixed' | null; mark: 'new' | 'updated' | null.
// A badge holds at most two characters: P, P-, N, M, PN, PM, -N, -M.
// `paused`: the row is paused, or it is a folder or a skill with a paused script in it; its colour wins over the others.
function itemDecoration(project, mark, paused = false) {
  if (!project && !mark && !paused) {
    return null;
  }
  const markChar = mark === 'new' ? 'N' : mark === 'updated' ? 'M' : '';
  const badge =
    project === 'disabled' || project === 'someDisabled'
      ? markChar
        ? `-${markChar}`
        : 'P-'
      : project
        ? `P${markChar}`
        : markChar;
  // no tooltip: Cursor appends a decoration's tooltip to the row's own, which already says the same
  const color = paused
    ? PAUSED_COLOR
    : mark === 'new'
      ? 'teamPlugins.newItemForeground'
      : mark === 'updated'
        ? 'teamPlugins.updatedItemForeground'
        : project === 'all'
          ? 'teamPlugins.projectItemForeground'
          : project === 'disabled'
            ? 'teamPlugins.projectDisabledItemForeground'
            : null;
  return { badge, color };
}

// The rows the view opens itself at: Map id -> { state: 'paused' | 'new' | 'updated', parents: the ids of the rows above
// it, outermost first }, of the paused and marked plugins, items and files. A folder only sums up what is below it.
function rowsToShow(roots) {
  const found = new Map();
  const walk = (nodes, parents) => {
    for (const node of nodes) {
      const state = node.paused ? 'paused' : node.kind === 'folder' ? null : node.mark;
      if (state) {
        found.set(node.id, { state, parents });
      }
      walk(node.children || [], [...parents, node.id]);
    }
  };
  walk(roots, []);
  return found;
}

// Of rowsToShow, the ids the view did not open itself at yet. shown: Map id -> state, as it last did. A row that is
// still marked says nothing new, one that became paused does.
function rowsNotShown(rows, shown) {
  return [...rows].filter(([id, r]) => !shown.has(id) || (r.state === 'paused' && shown.get(id) !== 'paused')).map(([id]) => id);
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

// Assembles the full view tree from resolved repository descriptors (`descs`), merged `catalog`, per-repo `catalogs`
// Map (for catalog problems), resolved `states` Map (keyed by `desc.key`, with `defaultBranch` already populated and
// `updates` holding repository-relative IDs), selection `eff` and `project` overrides, partial-copy `conflicts`,
// `missing`/`unlocated` project repositories, optional `machine` name, and optional `now` Date (sampled once for the
// whole build). Returns `{ roots, pluginNodes }`, where `pluginNodes` lists the active plugin rows for decorations.
function buildRepositoryTree({
  descs = [],
  catalog = { plugins: [] },
  catalogs = new Map(),
  states = new Map(),
  eff = new Map(),
  project = null,
  conflicts = [],
  missing = [],
  unlocated = [],
  machine = '',
  now = new Date(),
  paused = new Map(),
} = {}) {
  // deliberate: when no repositories are configured, hide missing/unlocated rows so the empty welcome view shows
  if (!descs || descs.length === 0) {
    return { roots: [], pluginNodes: [] };
  }
  const catalogPlugins = (catalog && catalog.plugins) || [];
  const allConflicts = conflicts || [];
  const pluginNodes = [];
  const repoNodes = descs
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
      const active = isActive(d);
      const summary = active && d.kind !== 'drafts' ? s.updates : null;
      if (active) {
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
        plugins = buildTree({ plugins: catalogPlugins.filter((p) => p.repoKey === d.key) }, eff, project, {
          draft: d.kind === 'drafts',
          updates: upd,
          paused,
          scripts,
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
      return buildRepoNode(
        { ...d, name: d.name || baseName(d.source) },
        s,
        children,
        summary ? summary.counts : undefined,
        active ? (catalogs?.get(d.key) || {}).problems : undefined,
      );
    });
  const roots = [...buildMissingNodes(missing, unlocated), ...repoNodes];
  return { roots, pluginNodes };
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
  buildRepoNode,
  buildMissingNodes,
};
