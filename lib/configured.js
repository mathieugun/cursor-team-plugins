'use strict';

// The configured repositories, from the settings to the merged catalog and what is ticked: the steps that both
// extensions take, in order. Each caller reads the catalogs itself: OpenCode strictly, Cursor without a repository that
// is syncing. Never requires `vscode`.

const fs = require('fs');
const path = require('path');
const { writeFileAtomic, isTempCloneName } = require('./fsUtil');
const { withLockRetry } = require('./lock');
const repos = require('./repos');
const selection = require('./selection');
const { isActive } = require('./treeModel');

// The managed clones on disk, as { key, origin }, sorted by key: one repository has several when projects pin a branch.
// One whose origin can't be read is left out.
function readExistingClones(reposDir) {
  let entries;
  try {
    entries = fs.readdirSync(reposDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const clones = [];
  for (const e of entries) {
    if (!e.isDirectory() || isTempCloneName(e.name) || e.name.startsWith('dup-')) {
      continue;
    }
    let text = '';
    try {
      text = fs.readFileSync(path.join(reposDir, e.name, '.git', 'config'), 'utf8');
    } catch {
      continue;
    }
    const origin = repos.originUrl(text);
    if (origin) {
      clones.push({ key: e.name, origin });
    }
  }
  return clones.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// The last names of the repositories the user follows (`file`: <storage>/repo-names.json), so that one renamed through its
// marketplace.json keeps being found under its old name: records the names read now (`named`: the descriptions with
// their names; `readable(d)`: whether the name of d comes from its catalog) and returns { repository key: [former names] }.
// The file is read, changed and replaced under <file>.lock, so that two windows can't lose a name. While another one
// holds it, or when it can't be written, this refresh still uses the names it can tell.
// A preview follows the same renames without recording names from a checkout still being synced.
async function rememberRepoNames({ file, named, readable, log = () => {}, preview = false }) {
  const compute = () => {
    let memory = {};
    try {
      const text = fs.readFileSync(file, 'utf8');
      memory = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch {
      // missing or damaged: starts again
    }
    return repos.rememberNames(memory, named, readable);
  };
  if (preview) {
    return formerNames(compute().memory);
  }
  const name = path.basename(file);
  let result = null;
  try {
    const locked = await withLockRetry({ lockFile: `${file}.lock` }, () => {
      const r = compute();
      if (r.changed) {
        writeFileAtomic(file, JSON.stringify(r.memory, null, 2));
      }
      return r;
    });
    if (locked.kind === 'done') {
      result = locked.value;
    } else {
      log(`cannot write ${name}: another window holds its lock`);
    }
  } catch (err) {
    log(`cannot write ${name}: ${err.message}`);
  }
  result ??= compute();
  for (const r of result.renamed) {
    log(`repository ${r.from} is now named ${r.to}: its old ids are read with the new name`);
  }
  return formerNames(result.memory);
}

function formerNames(memory) {
  const former = {};
  for (const [key, e] of Object.entries(memory)) {
    if (e && Array.isArray(e.former)) {
      former[key] = e.former.filter((f) => typeof f === 'string');
    }
  }
  return former;
}

// The name of each repository, its former names, which ones are in use, and the catalog of their plugins.
// list: repos.listRepos. catalogs: Map key -> catalog. remember(named): rememberRepoNames, bound by the caller.
// -> { descs, active, merged }, `active` being the descriptions in use.
async function nameAndMerge({ list, catalogs, remember }) {
  const names = new Map(list.filter((d) => catalogs.has(d.key)).map((d) => [d.key, catalogs.get(d.key).name]));
  const named = repos.assignNames(list, names);
  const former = await remember(named);
  const descs = named.map((d) => (former[d.key]?.length > 0 ? { ...d, formerNames: former[d.key] } : d));
  const active = descs.filter(isActive);
  return { descs, active, merged: repos.mergeCatalogs(active.map((desc) => ({ desc, catalog: catalogs.get(desc.key) }))) };
}

// The ids that the user, and in Cursor the project, wrote, brought up to date with the catalog, and what they turn on.
// user, project: { enabled, excluded } as written. Cursor reads both from one private setup snapshot.
function selectionOf({ catalog, user, project = null }) {
  const now = (ids) => repos.normalizeIds(catalog, ids);
  const own = { enabled: now(user.enabled), excluded: now(user.excluded) };
  let overrides;
  if (project) {
    // Two old aliases may now name the same item. Show it once, using the same precedence as effective.
    const disabled = now(project.excluded);
    const minus = new Set(disabled);
    overrides = { enabled: now(project.enabled).filter((id) => !minus.has(id)), disabled };
  }
  return { user: own, project: overrides, eff: selection.effective(catalog, own, overrides) };
}

// What at least one of `setups` (setup.allSetups: every project on this machine) turns on in `catalog`. A project that pins
// another branch has another catalog, which mergedWith gives.
function selectionOfAll({ catalog, setups }) {
  const different = new Map(setups.map(({ preset, project }) => {
    const pair = { user: preset, project };
    return [JSON.stringify([preset.enabled, preset.excluded, project.enabled, project.excluded]), pair];
  }));
  return selection.anyOf([...different.values()].map((pair) => selectionOf({ catalog, ...pair }).eff));
}

// The merged catalog if the repository `key` had `catalog` in place of its own, the others as they are.
// entries: { desc, catalog } of the repositories in use, already named.
function mergedWith({ entries, key, catalog }) {
  return repos.mergeCatalogs(entries.map((e) => (e.desc.key === key ? { ...e, catalog } : e)));
}

// What would be ticked with that catalog: the steps of the publication, for a catalog that isn't installed.
function selectionWith({ entries, key, catalog, user, project = null }) {
  const merged = mergedWith({ entries, key, catalog });
  return { merged, ...selectionOf({ catalog: merged, user, project }) };
}

module.exports = { readExistingClones, rememberRepoNames, nameAndMerge, selectionOf, selectionOfAll, mergedWith, selectionWith };
