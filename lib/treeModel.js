'use strict';

const path = require('path');
const { FILE_LIMIT } = require('./catalog');
const { baseName, followsDefault } = require('./repos');
const { pullRequestPage } = require('./pullRequest');
const { lastLine } = require('./updates');
const { costOf, costLines, formatTokens, itemLine } = require('./context');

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

// Rows for files listed relative to `base` (absolute folder): a collapsed folder row per subfolder, in the listing's
// order (folders already come first). `prefix`: POSIX path of `base` relative to the owner's folder ('' or 'scripts/'),
// used in ids. `more`: add the 'more files not shown' row last. `marks` (the files of a non-root skill whose update
// summary is known): Map path relative to `base` -> 'new' | 'updated' | 'deleted'; the rows then name their owner and
// path (`item`, `rel`), carry their mark and a `skillFile` context value, and a folder row shows the marks below it.
function fileRows(owner, base, files = [], more = false, prefix = '', marks = undefined) {
  const rows = [];
  const folders = new Map(); // folder path relative to `base` -> row
  const rowId = (kind, rel) => `${kind}:${owner}:${encodeURIComponent(prefix + rel)}`;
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
    list.push(row);
  }
  if (marks) {
    // a folder is `new` when every file below it is, `updated` when any is marked
    const marked = (row) => {
      if (row.kind === 'file') {
        return [row.mark];
      }
      const below = row.children.flatMap(marked);
      row.mark = below.length > 0 && below.every((m) => m === 'new') ? 'new' : below.some((m) => m) ? 'updated' : null;
      if (row.mark) {
        row.description = row.mark;
        row.tooltip = `${row.tooltip}\n${MARK_LINES[row.mark]}`;
      }
      return below;
    };
    rows.filter((r) => r.kind === 'folder').forEach(marked);
  }
  if (more) {
    rows.push({
      id: `more:${owner}:${encodeURIComponent(prefix.replace(/\/$/, ''))}`,
      kind: 'more',
      label: 'more files not shown',
      tooltip: `Only the first ${FILE_LIMIT} files of this folder are listed.`,
      children: [],
    });
  }
  return rows;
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
// skill), now: Date }, with the ids of the merged catalog.
function buildTree(catalog, eff, project, { draft = false, updates = null } = {}) {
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
    const fromProject = e.fromProject || new Set();
    const disabledByProject = e.disabledByProject || new Set();
    const partial = plugin.children.length > 0 && e.active && !e.full;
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
        projectState = [...e.included].every((id) => fromProject.has(id)) ? 'all' : 'some';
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
      parts.push(`${e.included.size}/${plugin.children.length}`);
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
    const pluginContext = draft
      ? 'plugin.draft'
      : allEnabled && disabledByProject.size === 0
        ? 'plugin.projectEnabled'
        : allDisabled && fromProject.size === 0
          ? 'plugin.projectDisabled'
          : anyOverride
            ? 'plugin.projectPartial'
            : 'plugin';
    return {
      id: `plugin:${plugin.name}`,
      key: plugin.name,
      kind: 'plugin',
      label: plugin.displayName,
      description: parts.join(' · '),
      tooltip,
      checked: plugin.children.length > 0 ? e.full : e.active,
      partial,
      checkboxTooltip: partial
        ? `Partly enabled: ${e.included.size} of ${plugin.children.length} items. Tick to enable all.`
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
        const childContext = draft
          ? `${context}.draft`
          : childProject === 'all'
            ? `${context}.projectEnabled`
            : childProject === 'disabled'
              ? `${context}.projectDisabled`
              : context;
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
            (problems.length > 0 ? ` · ${problems.length === 1 ? 'problem' : problemCount(problems.length)}` : ''),
          tooltip: lines.join('\n'),
          mark,
          problems,
          problem: worstProblem(problems),
          checked: e.included.has(c.id),
          partial: false,
          checkboxTooltip: childProject === 'disabled' ? DISABLED_CHECKBOX_TOOLTIP : '',
          project: childProject,
          contextValue: childContext,
          file: c.file,
          children: hooks
            ? c.events.map((event) => fileRow(c.id, 'hookEvent', event, c.file))
            : fileRows(c.id, path.dirname(c.file), c.files, c.moreFiles, '', skillFileMarks),
        };
      }).concat(
        plugin.scripts && plugin.scripts.length > 0
          ? [
              {
                id: `folder:${plugin.name}:scripts`,
                kind: 'folder',
                label: 'scripts',
                tooltip: path.join(plugin.dir, 'scripts'),
                children: fileRows(plugin.name, path.join(plugin.dir, 'scripts'), plugin.scripts, plugin.moreScripts, 'scripts/'),
              },
            ]
          : [],
      ),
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
// problem: true when the status bar should warn.
function repoStatus(desc, state) {
  const s = state || {};
  if (desc.duplicateOf) {
    return { text: 'listed twice: not loaded', icon: 'warning', problem: true };
  }
  if (desc.hiddenBy && desc.hiddenBy.reason === 'local') {
    return { text: 'replaced by your local clone', icon: 'circle-slash', problem: false };
  }
  if (desc.hiddenBy) {
    return { text: `same name as ${desc.hiddenBy.source}: not loaded`, icon: 'warning', problem: true };
  }
  if (s.syncing) {
    return withOtherClones(desc, { text: 'updating…', icon: 'sync~spin', problem: false });
  }
  if (desc.kind === 'drafts') {
    return { text: 'only on this machine', icon: 'edit', problem: false };
  }
  if (desc.kind === 'local') {
    return { text: 'local clone', icon: 'folder', problem: false };
  }
  const r = s.lastResult;
  if (!r) {
    return withOtherClones(desc, { text: 'not synced yet', icon: 'repo', problem: false });
  }
  switch (r.kind) {
    case 'conflict':
      return { text: 'updates paused: conflict', icon: 'warning', problem: true };
    case 'error':
      return { text: `error: ${r.message}`, icon: 'warning', problem: true };
    case 'offline':
      return withOtherClones(desc, { text: 'offline', icon: 'debug-disconnect', problem: false });
    case 'busy':
      return withOtherClones(desc, { text: 'another window is updating it', icon: 'sync', problem: false });
    default:
      return withOtherClones(desc, { text: 'up to date', icon: 'repo', problem: false });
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
function itemDecoration(project, mark) {
  if (!project && !mark) {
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
  const color =
    mark === 'new'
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
} = {}) {
  // deliberate: when no repositories are configured, hide missing/unlocated rows so the empty welcome view shows
  if (!descs || descs.length === 0) {
    return { roots: [], pluginNodes: [] };
  }
  const catalogPlugins = (catalog && catalog.plugins) || [];
  const allConflicts = conflicts || [];
  const pluginNodes = [];
  const repoNodes = descs
    .filter((d) => !isEmptyDrafts(d, catalog, allConflicts))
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
        plugins = buildTree({ plugins: catalogPlugins.filter((p) => p.repoKey === d.key) }, eff, project, {
          draft: d.kind === 'drafts',
          updates: upd,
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
  buildChangesNode,
  buildConflictsNode,
  repoStatus,
  buildRepoNode,
  buildMissingNodes,
};
