'use strict';

const fs = require('fs');
const path = require('path');
const checks = require('./checks');
const { itemContext } = require('./context');
const { frontmatterFieldFromLines, frontmatterField, frontmatterDescription } = require('./frontmatter');
const { foldName } = require('./fsUtil');
const { DEFAULT_FILE, hookId, manifestOptions, normalizeDeclaredPath, readHooks } = require('./hooks');
const { NEUTRAL_MARKETPLACE, cursorPath, layoutError, marketplaceFile, readError, validateNeutralPlugin } = require('./layout');
const openCode = require('./openCode');
const { parsePresets } = require('./presets');
const { noteReadError } = require('./strictRead');
const { linkError, linkOnDisk } = require('./teamLinks');

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readJson(file, fsImpl = fs) {
  return JSON.parse(stripBom(fsImpl.readFileSync(file, 'utf8')));
}

function isDir(p, fsImpl = fs) {
  try {
    return fsImpl.statSync(p).isDirectory();
  } catch (err) {
    noteReadError(err);
    return false;
  }
}

function isFile(p, fsImpl = fs) {
  try {
    return fsImpl.statSync(p).isFile();
  } catch (err) {
    noteReadError(err);
    return false;
  }
}

function inside(root, dir) {
  const rel = path.relative(root, dir);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sortedNames(dir, filter, fsImpl = fs) {
  let entries;
  try {
    entries = fsImpl.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    noteReadError(err);
    return [];
  }
  return entries.filter(filter).map((e) => e.name).sort(byName);
}

const ACTION_EXTENSIONS = {
  commands: /\.(md|mdc|markdown|txt)$/,
  agents: /\.(md|mdc|markdown)$/,
};

const FILE_LIMIT = 500;
// Hidden entries, installed packages and Python caches are never listed.
const unlisted = (name) => name.startsWith('.') || name === 'node_modules' || name === '__pycache__';

// The files below `folder` as [{ name, file }], `name` the POSIX path relative to `folder`, in tree order: in each
// folder its subfolders first, then its files, each sorted by name (`byName`). Each entry is resolved with
// realpathSync and must stay inside pluginRoot; a folder already on the current path (a link cycle) is not entered.
// `exclude(file, rel)` true leaves out that file or folder (rel: POSIX path relative to `folder`). Stops at FILE_LIMIT
// files: { files, more }, `more` true when another file was found after the limit.
function listFiles(folder, pluginRoot, exclude = () => false, fsImpl = fs) {
  const files = [];
  const result = { files, more: false };
  if (!pluginRoot) {
    return result;
  }
  let topReal;
  try {
    topReal = fsImpl.realpathSync(folder);
    if (!inside(pluginRoot, topReal) || !fsImpl.statSync(topReal).isDirectory()) {
      return result;
    }
  } catch {
    return result;
  }
  const ancestors = new Set([topReal]);
  const walk = (dir, relDir) => {
    const folders = [];
    const entries = [];
    for (const name of sortedNames(dir, () => true, fsImpl)) {
      if (unlisted(name)) {
        continue;
      }
      const file = path.join(dir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      if (exclude(file, rel)) {
        continue;
      }
      let real;
      let stat;
      try {
        real = fsImpl.realpathSync(file);
        if (!inside(pluginRoot, real)) {
          continue;
        }
        stat = fsImpl.statSync(real);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!ancestors.has(real)) {
          folders.push({ file, rel, real });
        }
      } else if (stat.isFile()) {
        entries.push({ file, rel });
      }
    }
    for (const sub of folders) {
      ancestors.add(sub.real);
      walk(sub.file, sub.rel);
      ancestors.delete(sub.real);
      if (result.more) {
        return;
      }
    }
    for (const { file, rel } of entries) {
      if (files.length >= FILE_LIMIT) {
        result.more = true;
        return;
      }
      files.push({ name: rel, file });
    }
  };
  walk(folder, '');
  return result;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// The entries of an MCP file that are metadata, not servers (top-level form).
const MCP_METADATA = ['author', 'owner', 'source', 'metadata'];

// The server table of an MCP file: its `mcpServers` object when that has at least one key, else null.
function serverTable(obj) {
  return isPlainObject(obj) && isPlainObject(obj.mcpServers) && Object.keys(obj.mcpServers).length > 0 ? obj.mcpServers : null;
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// The server names of a parsed MCP file, as Cursor reads them: the keys of `mcpServers` when it has at least one, else
// the top-level entries that are objects with a `command` or a `url` (not `$schema` and the metadata keys).
function mcpServerNames(obj) {
  if (!isPlainObject(obj)) {
    return [];
  }
  const table = serverTable(obj);
  if (table) {
    return Object.keys(table);
  }
  return Object.keys(obj).filter(
    (k) =>
      k !== 'mcpServers' &&
      k !== '$schema' &&
      !MCP_METADATA.includes(k.toLowerCase()) &&
      isPlainObject(obj[k]) &&
      (hasOwn(obj[k], 'command') || hasOwn(obj[k], 'url')),
  );
}

// The text of an MCP file without the servers `removeNames`, written with two-space indentation. A file that is not
// valid JSON or not an object is returned unchanged.
function filterMcpJson(text, removeNames) {
  let obj;
  try {
    obj = checks.parseJsonc(String(text));
  } catch {
    return text;
  }
  if (!isPlainObject(obj)) {
    return text;
  }
  const table = serverTable(obj);
  if (table) {
    for (const n of removeNames) {
      delete table[n];
    }
  } else {
    const names = new Set(mcpServerNames(obj));
    for (const n of removeNames) {
      if (names.has(n)) {
        delete obj[n];
      }
    }
  }
  return JSON.stringify(obj, null, 2) + '\n';
}

// What a server of an MCP file shows next to its name: its command line, else its url.
function mcpDescription(entry) {
  if (!isPlainObject(entry)) {
    return '';
  }
  if (typeof entry.command === 'string' && entry.command) {
    const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string') : [];
    return [entry.command, ...args].join(' ');
  }
  return typeof entry.url === 'string' ? entry.url : '';
}

function readTextOrNull(file, fsImpl = fs) {
  try {
    return fsImpl.readFileSync(file, 'utf8');
  } catch (err) {
    noteReadError(err);
    return null;
  }
}

function readItem(file, fsImpl = fs) {
  const raw = readTextOrNull(file, fsImpl);
  const parsed = checks.parseItemFrontmatter(raw ?? '');
  return { raw, parsed };
}

// A skill, rule, command or agent: its file is read once, for the description, problems, estimates and metadata.
// keepText: the child also has that `text` (readCatalog).
function readItemChild(keepText, fsImpl, id, kind, name, file, preRead = null) {
  const { raw, parsed } = preRead || readItem(file, fsImpl);
  const text = raw ?? '';
  const lines = parsed.fm.frontmatter ? parsed.fm.frontmatter.lines : null;
  const description = lines ? frontmatterFieldFromLines(lines, 'description') : '';
  const meta = checks.itemMeta(raw, parsed);
  const parsedWithDesc = { fm: parsed.fm, lint: parsed.lint, description };
  const child = { id, kind, name, file, description };
  const problems = checks.checkItemText(kind, text, file, parsedWithDesc);
  const naming = kind === 'skill' && checks.nameProblem(name, file, meta, parsed); // a root skill is called by its `name:`
  if (naming) {
    problems.push(naming);
  }
  if (problems.length > 0) {
    child.problems = problems;
  }
  const itemCost = itemContext(kind, text, parsedWithDesc);
  if (itemCost) {
    child.context = itemCost;
  }
  const bodyChars = parsed.fm.body.trim().length;
  if ((kind === 'command' || kind === 'agent') && !problems.some((p) => p.severity === 'error') && bodyChars > 0) {
    child.instructionChars = bodyChars;
  }
  child.meta = meta;
  if (keepText) {
    child.text = raw; // null when it couldn't be read: the caller doesn't read it again
  }
  return { child, fmName: meta.name, raw };
}

// Cursor loads only one of the skills (or rules) of a plugin that have the same normalised name: the first in our order
// keeps it, each later one gets an error. entries: [{ child, fmName, stem }] of one kind, in order; label(entry): the
// name shown for the first.
function markDuplicates(entries, label) {
  const first = new Map();
  for (const entry of entries) {
    const key = checks.skillKey(entry.fmName || entry.stem);
    const other = first.get(key);
    if (!other) {
      first.set(key, entry);
      continue;
    }
    const problem = {
      file: entry.child.file,
      line: 1,
      severity: 'error',
      message: `Same name as ${label(other)} ("${key}"), so Cursor loads only one of them`,
    };
    entry.child.problems = [...(entry.child.problems || []), problem];
  }
}

function relPosix(base, target) {
  return path.relative(base, target).split(path.sep).join('/');
}

function resolveInside(target, pluginRoot, fsImpl = fs) {
  if (!pluginRoot) {
    return null;
  }
  try {
    const real = fsImpl.realpathSync(target);
    return inside(pluginRoot, real) ? real : null;
  } catch (err) {
    noteReadError(err);
    return null;
  }
}

function declaredEntryTarget(dir, pluginRoot, raw, fsImpl = fs) {
  if (typeof raw !== 'string') {
    return { skip: true };
  }
  const rel = normalizeDeclaredPath(raw);
  if (rel === null) {
    return { refused: true };
  }
  const target = path.join(dir, rel);
  if (!inside(dir, target)) {
    return { refused: true };
  }
  let lstat;
  try {
    lstat = fsImpl.lstatSync(target);
  } catch (err) {
    noteReadError(err);
    return { skip: true };
  }
  if (!pluginRoot) {
    return { skip: true };
  }
  let real;
  try {
    real = fsImpl.realpathSync(target);
  } catch (err) {
    noteReadError(err);
    return lstat.isSymbolicLink() ? { refused: true } : { skip: true };
  }
  if (!inside(pluginRoot, real)) {
    return { refused: true };
  }
  return { rel, target, real };
}

function consumeBudget(budget) {
  if (!budget) {
    return true;
  }
  if (budget.left <= 0) {
    budget.exhausted = true;
    return false;
  }
  budget.left--;
  return true;
}

function skillFolders(base, pluginRoot, budget = null, fsImpl = fs) {
  if (!consumeBudget(budget)) {
    return [];
  }
  const out = [];
  for (const name of sortedNames(base, (e) => e.isDirectory() || (e.isSymbolicLink() && isDir(path.join(base, e.name), fsImpl)), fsImpl)) {
    const sub = path.join(base, name);
    if (!resolveInside(sub, pluginRoot, fsImpl)) {
      continue;
    }
    const file = path.join(sub, 'SKILL.md');
    if (isFile(file, fsImpl) && resolveInside(file, pluginRoot, fsImpl)) {
      out.push(file);
    }
  }
  return out;
}

function markdownFiles(base, pluginRoot, extension, keepAliases = false, budget = null, fsImpl = fs) {
  const out = [];
  const visited = new Set(keepAliases ? [pluginRoot] : []);
  const visit = (folder, realFolder) => {
    if (!realFolder || visited.has(realFolder) || (keepAliases && [...visited].some((p) => inside(realFolder, p)))) {
      return;
    }
    if (!consumeBudget(budget)) {
      return;
    }
    visited.add(realFolder);
    for (const name of sortedNames(folder, (e) => e.name !== '.git', fsImpl)) {
      const full = path.join(folder, name);
      const real = resolveInside(full, pluginRoot, fsImpl);
      if (!real) {
        continue;
      }
      let stat;
      try {
        stat = fsImpl.statSync(real);
      } catch (err) {
        noteReadError(err);
        continue;
      }
      if (stat.isDirectory()) {
        visit(full, real);
      } else if (stat.isFile() && extension.test(name)) {
        out.push(full);
      }
    }
    // Declared rules visit each real directory once. For commands and agents, keep each selectable logical path.
    if (keepAliases) {
      visited.delete(realFolder);
    }
  };
  visit(base, resolveInside(base, pluginRoot, fsImpl));
  return out;
}

function actionFiles(dir, pluginRoot, folder, budget = null, { neutral = false, fs: fsImpl = fs } = {}) {
  return markdownFiles(path.join(dir, cursorPath(folder, neutral)), pluginRoot, ACTION_EXTENSIONS[folder], true, budget, fsImpl);
}

// { children, mcpFiles, warnings, problems, mcpErrors, hasHookConfig, scripts, moreScripts }. Declared skills/rules
// are read as Cursor's loader reads them; when includeDeclared is false, a kind whose paths plugin.json declares
// (commands, agents, mcpServers) is left out: Cursor then reads those paths instead of the default folder or files.
function readChildren(pluginName, dir, manifest, active, {
  includeDeclared = false, budget = null, keepText = false, neutral = false, fs: fsImpl = fs,
} = {}) {
  const activeOpts = active === undefined ? manifestOptions(dir, { fs: fsImpl }) : active;
  const itemChild = (...args) => readItemChild(keepText, fsImpl, ...args);
  const children = [];
  const mcpFiles = {};
  const agentTexts = new Map(); // child id -> the text of the file, for its OpenCode version
  const serverEntries = new Map(); // child id -> its entry in the MCP file
  const warnings = [];
  const problems = [];
  const mcpErrors = [];
  const cursorId = neutral ? `${pluginName}/cursor` : pluginName;
  let pluginRoot;
  try {
    pluginRoot = fsImpl.realpathSync(dir);
  } catch (err) {
    noteReadError(err);
    // A removed or unreadable plugin has no script rows.
  }
  const activeManifest = activeOpts.manifest;
  const refuse = (kind, raw) => {
    const message = `${kind} path "${raw}" is outside the plugin folder, so Cursor skips it`;
    warnings.push(`${pluginName}: plugin.json: ${message}`);
    problems.push({ file: activeOpts.file, line: 0, severity: 'error', message });
  };
  if (activeManifest && activeManifest.skills !== undefined) {
    const value = activeManifest.skills;
    const isArr = Array.isArray(value);
    const entries = isArr ? value : [value];
    const seen = new Set();
    const skills = [];
    for (const raw of entries) {
      const res = declaredEntryTarget(dir, pluginRoot, raw, fsImpl);
      if (res.refused) {
        refuse('skills', raw);
        continue;
      }
      if (res.skip) {
        continue;
      }
      const found = [];
      if (!isArr) {
        if (isDir(res.target, fsImpl)) {
          found.push(...skillFolders(res.target, pluginRoot, budget, fsImpl));
        }
      } else {
        const f = res.rel.endsWith('SKILL.md') ? res.target : path.join(res.target, 'SKILL.md');
        if (isFile(f, fsImpl) && resolveInside(f, pluginRoot, fsImpl)) {
          found.push(f);
        } else if (isDir(res.target, fsImpl)) {
          found.push(...skillFolders(res.target, pluginRoot, budget, fsImpl));
        }
      }
      for (const file of found) {
        const relFile = relPosix(dir, file);
        if (seen.has(relFile)) {
          continue;
        }
        seen.add(relFile);
        if (relFile === 'SKILL.md') {
          const preRead = readItem(file, fsImpl);
          const trimmedName = frontmatterFieldFromLines(preRead.parsed.fm.frontmatter?.lines, 'name').trim();
          if (!trimmedName && raw !== '.') {
            continue;
          }
          const skillName = trimmedName || '.';
          const { child, fmName } = itemChild(`${pluginName}/skills/SKILL.md`, 'skill', skillName, file, preRead);
          child.root = true;
          skills.push({ child, fmName, stem: skillName, label: 'SKILL.md' });
          children.push(child);
        } else {
          const relDir = relPosix(dir, path.dirname(file));
          const skillName = path.posix.basename(relDir);
          const { child, fmName } = itemChild(`${pluginName}/skills/${relDir}`, 'skill', skillName, file);
          skills.push({ child, fmName, stem: skillName, label: relDir });
          children.push(child);
        }
      }
    }
    markDuplicates(skills, (e) => e.label);
  } else {
    const skillsDir = path.join(dir, 'skills');
    const skills = [];
    if (isDir(skillsDir, fsImpl) && consumeBudget(budget)) {
      for (const name of sortedNames(skillsDir, (e) => e.isDirectory() || (e.isSymbolicLink() && isDir(path.join(skillsDir, e.name), fsImpl)), fsImpl)) {
        const file = path.join(skillsDir, name, 'SKILL.md');
        if (!isFile(file, fsImpl)) {
          continue;
        }
        const { child, fmName } = itemChild(`${pluginName}/skills/${name}`, 'skill', name, file);
        skills.push({ child, fmName, stem: name });
        children.push(child);
      }
    }
    if (includeDeclared) {
      const rootSkill = path.join(dir, 'SKILL.md');
      if (isFile(rootSkill, fsImpl) && resolveInside(rootSkill, pluginRoot, fsImpl)) {
        const preRead = readItem(rootSkill, fsImpl);
        const skillName = frontmatterFieldFromLines(preRead.parsed.fm.frontmatter?.lines, 'name').trim() || pluginName;
        const { child, fmName } = itemChild(`${pluginName}/skills/SKILL.md`, 'skill', skillName, rootSkill, preRead);
        child.root = true;
        skills.push({ child, fmName, stem: skillName });
        children.push(child);
      }
    }
    markDuplicates(skills, (e) => e.child.name);
  }
  if (activeManifest && activeManifest.rules !== undefined) {
    const value = activeManifest.rules;
    const isArr = Array.isArray(value);
    const entries = isArr ? value : [value];
    const seen = new Set();
    const rules = [];
    for (const raw of entries) {
      const res = declaredEntryTarget(dir, pluginRoot, raw, fsImpl);
      if (res.refused) {
        refuse('rules', raw);
        continue;
      }
      if (res.skip) {
        continue;
      }
      const found = [];
      if (!isArr) {
        if (isDir(res.target, fsImpl)) {
          found.push(...markdownFiles(res.target, pluginRoot, /\.(md|mdc|markdown)$/, false, budget, fsImpl));
        }
      } else if (isFile(res.target, fsImpl)) {
        found.push(res.target);
      }
      for (const file of found) {
        const relFile = relPosix(dir, file);
        if (seen.has(relFile)) {
          continue;
        }
        seen.add(relFile);
        const stem = path.posix.basename(relFile).replace(/\.(md|mdc|markdown|txt)$/i, '');
        const { child, fmName } = itemChild(`${pluginName}/rules/${relFile}`, 'rule', stem, file);
        rules.push({ child, fmName, stem, label: relFile });
        children.push(child);
      }
    }
    markDuplicates(rules, (e) => e.label);
  } else if (includeDeclared) {
    const rulesDir = path.join(dir, 'rules');
    const rules = [];
    const found = markdownFiles(rulesDir, pluginRoot, /\.(md|mdc|markdown)$/, false, budget, fsImpl)
      .map((file) => ({ file, relFile: relPosix(dir, file) }))
      .sort((a, b) => byName(a.relFile, b.relFile));
    for (const { file, relFile } of found) {
      const stem = path.posix.basename(relFile).replace(/\.(md|mdc|markdown)$/i, '');
      const { child, fmName } = itemChild(`${pluginName}/rules/${relFile}`, 'rule', stem, file);
      rules.push({ child, fmName, stem, label: relFile });
      children.push(child);
    }
    markDuplicates(rules, (e) => e.label);
  } else {
    const rulesDir = path.join(dir, 'rules');
    const rules = [];
    if (isDir(rulesDir, fsImpl) && consumeBudget(budget)) {
      for (const name of sortedNames(
        rulesDir,
        (e) =>
          (e.isFile() || (e.isSymbolicLink() && isFile(path.join(rulesDir, e.name), fsImpl))) &&
          (e.name.endsWith('.mdc') || e.name.endsWith('.md')),
        fsImpl,
      )) {
        const file = path.join(rulesDir, name);
        const stem = name.replace(/\.(mdc|md)$/, '');
        const { child, fmName } = itemChild(`${pluginName}/rules/${name}`, 'rule', stem, file);
        rules.push({ child, fmName, stem, fileName: name });
        children.push(child);
      }
    }
    markDuplicates(rules, (e) => e.fileName);
  }
  for (const [folder, kind] of [['commands', 'command'], ['agents', 'agent']]) {
    const declared = includeDeclared ? activeManifest?.[folder] : manifest[folder];
    if (declared !== undefined) {
      if (!includeDeclared) {
        continue;
      }
      const seen = new Set();
      if (Array.isArray(declared)) {
        for (const raw of declared) {
          const res = declaredEntryTarget(dir, pluginRoot, raw, fsImpl);
          if (res.refused || res.skip || !isFile(res.target, fsImpl)) {
            continue;
          }
          const relFile = relPosix(dir, res.target);
          if (seen.has(relFile)) {
            continue;
          }
          seen.add(relFile);
          children.push(
            itemChild(`${pluginName}/${folder}/${relFile}`, kind, relFile.replace(ACTION_EXTENSIONS[folder], ''), res.target).child,
          );
        }
      } else {
        const res = declaredEntryTarget(dir, pluginRoot, declared, fsImpl);
        if (!res.refused && !res.skip && isDir(res.target, fsImpl)) {
          const found = markdownFiles(res.target, pluginRoot, ACTION_EXTENSIONS[folder], false, budget, fsImpl)
            .map((file) => ({ file, relFile: relPosix(dir, file) }))
            .sort((a, b) => byName(a.relFile, b.relFile));
          for (const { file, relFile } of found) {
            if (seen.has(relFile)) {
              continue;
            }
            seen.add(relFile);
            const name = relPosix(res.target, file).replace(ACTION_EXTENSIONS[folder], '');
            children.push(itemChild(`${pluginName}/${folder}/${relFile}`, kind, name, file).child);
          }
        }
      }
      continue;
    }
    const base = path.join(dir, cursorPath(folder, neutral));
    const group = kind === 'agent' ? cursorId : pluginName;
    const extension = ACTION_EXTENSIONS[folder];
    const paths = actionFiles(dir, pluginRoot, folder, budget, { neutral, fs: fsImpl }).map((file) => relPosix(base, file)).sort(byName);
    for (const rel of paths) {
      const { child, raw } = itemChild(`${group}/${folder}/${rel}`, kind, rel.replace(extension, ''), path.join(base, rel));
      children.push(child);
      if (kind === 'agent') {
        agentTexts.set(child.id, raw);
        if (neutral) {
          child.host = 'cursor';
        }
      }
    }
  }
  if (!includeDeclared) {
    const skillChildren = children.filter((c) => c.kind === 'skill' && !c.root);
    const skillDirs = new Set(skillChildren.map((c) => path.resolve(path.dirname(c.file))));
    for (const child of skillChildren) {
      const own = path.resolve(path.dirname(child.file));
      const { files, more } = listFiles(
        own,
        pluginRoot,
        (file, rel) => rel.toLowerCase() === 'skill.md' || (path.resolve(file) !== own && skillDirs.has(path.resolve(file))),
        fsImpl,
      );
      if (files.length > 0) {
        child.files = files;
      }
      if (more) {
        child.moreFiles = true;
      }
    }
  }
  if (includeDeclared || manifest.mcpServers === undefined) {
    const servers = new Map(); // name -> { file, entry }
    const addMcpFile = (file, override, recordName) => {
      let text = null;
      let obj;
      try {
        text = fsImpl.readFileSync(file, 'utf8');
      } catch (err) {
        warnings.push(`${pluginName}: ${recordName || path.basename(file)}: ${err.message}`);
        mcpErrors.push({ file, kind: 'read' });
        return;
      }
      try {
        obj = checks.parseJsonc(text);
      } catch (err) {
        warnings.push(`${pluginName}: ${recordName || path.basename(file)}: ${err.message}`);
        problems.push(...checks.checkJsonText(text, file, { jsonc: true }));
        mcpErrors.push({ file, kind: 'invalid' });
        return;
      }
      const names = mcpServerNames(obj);
      if (names.length === 0) {
        return;
      }
      if (recordName) {
        mcpFiles[recordName] = names;
      }
      const table = serverTable(obj) || obj;
      for (const n of names) {
        if (override || !servers.has(n)) {
          servers.set(n, { file, entry: table[n] });
        }
      }
    };
    for (const fileName of ['.mcp.json', 'mcp.json'].map((file) => cursorPath(file, neutral))) {
      const file = path.join(dir, fileName);
      if (isFile(file, fsImpl)) {
        addMcpFile(file, false, fileName);
      }
    }
    if (includeDeclared && activeManifest?.mcpServers !== undefined) {
      const specs = Array.isArray(activeManifest.mcpServers) ? activeManifest.mcpServers : [activeManifest.mcpServers];
      for (const spec of specs) {
        if (typeof spec === 'string') {
          const res = declaredEntryTarget(dir, pluginRoot, spec, fsImpl);
          if (!res.refused && !res.skip && isFile(res.target, fsImpl)) {
            addMcpFile(res.target, true, null);
          }
        } else if (isPlainObject(spec)) {
          const names = mcpServerNames(spec);
          const table = serverTable(spec) || spec;
          for (const n of names) {
            servers.set(n, { file: activeOpts.file, entry: table[n] });
          }
        }
      }
    }
    for (const n of [...servers.keys()].sort(byName)) {
      const { file, entry } = servers.get(n);
      const id = `${cursorId}/mcp/${n}`;
      serverEntries.set(id, entry);
      children.push({ id, kind: 'mcp', name: n, file, description: mcpDescription(entry), ...(neutral ? { host: 'cursor' } : {}) });
    }
  }
  const hooks = readHooks(dir, activeOpts, { fs: fsImpl, file: cursorPath(DEFAULT_FILE, neutral) });
  if (hooks.events.length > 0) {
    children.push({
      id: hookId({ name: pluginName, neutral }), kind: 'hooks', name: 'Hooks', file: hooks.file, events: hooks.events,
      ...(neutral ? { host: 'cursor' } : {}),
    });
  }
  const scripts = includeDeclared ? { files: [], more: false } : listFiles(path.join(dir, 'scripts'), pluginRoot, undefined, fsImpl);
  return {
    children,
    agentTexts,
    serverEntries,
    mcpFiles,
    warnings,
    problems,
    mcpErrors,
    hasHookConfig: hooks.candidate,
    scripts: scripts.files,
    moreScripts: scripts.more,
  };
}

function readCursorManifest(dir, pluginRoot = null, fsImpl = fs) {
  let manifest = {};
  const manifestFile = path.join(dir, '.cursor-plugin', 'plugin.json');
  const warnings = [];
  const problems = [];
  if (isFile(manifestFile, fsImpl) && (!pluginRoot || resolveInside(manifestFile, pluginRoot, fsImpl))) {
    try {
      problems.push(
        ...checks.checkJsonText(fsImpl.readFileSync(manifestFile, 'utf8'), manifestFile, {
          what: ' (its name, display name and declared folders)',
        }),
      );
    } catch {
      // unreadable: the parse below reports it
    }
    try {
      const m = readJson(manifestFile, fsImpl);
      manifest = m && typeof m === 'object' ? m : {};
    } catch (err) {
      noteReadError(err);
      warnings.push(`${path.basename(dir)}: plugin.json: ${err.message}`);
    }
  }
  return { manifest, manifestFile, warnings, problems };
}

const nonEmptyString = (v) => (typeof v === 'string' && v ? v : '');

function readPlugin(dir, {
  fallbackName = '', includeDeclared = false, budget = null, keepText = false, neutral = false, view = 'cursor', fs: fsImpl = fs,
} = {}) {
  if (neutral) {
    checkNeutralFolders(dir, [''], fsImpl);
  }
  const active = neutral ? {} : manifestOptions(dir, { fs: fsImpl });
  let pluginRoot;
  try {
    pluginRoot = fsImpl.realpathSync(dir);
  } catch (err) {
    noteReadError(err);
    // Unreadable plugin directory.
  }
  const { manifest: cursorManifest, warnings: manifestWarnings, problems: manifestProblems } = neutral
    ? { manifest: {}, warnings: [], problems: [] }
    : readCursorManifest(dir, includeDeclared ? pluginRoot : null, fsImpl);
  let meta = includeDeclared ? active.manifest || cursorManifest : cursorManifest;
  if (includeDeclared && !neutral && !active.manifest && !nonEmptyString(cursorManifest.name)) {
    for (const rel of ['.claude-plugin/plugin.json', 'plugin.json']) {
      const f = path.join(dir, rel);
      if (isFile(f, fsImpl) && resolveInside(f, pluginRoot, fsImpl)) {
        try {
          const m = readJson(f, fsImpl);
          if (isPlainObject(m)) {
            meta = m;
            break;
          }
        } catch {
          // ignore invalid fallback manifest
        }
      }
    }
  }
  const pluginName = nonEmptyString(meta.name) || nonEmptyString(fallbackName) || path.basename(dir);
  const read = readChildren(pluginName, dir, cursorManifest, active, { includeDeclared, budget, keepText, neutral, fs: fsImpl });
  const versions = includeDeclared ? null : addOpenCodeVersions(dir, pluginName, cursorManifest, read, neutral, fsImpl);
  return {
    name: pluginName,
    displayName: nonEmptyString(meta.displayName) || pluginName,
    version: nonEmptyString(meta.version),
    description: nonEmptyString(meta.description),
    dir,
    children: childrenForView(read.children, neutral, view),
    mcpFiles: read.mcpFiles,
    warnings: [...manifestWarnings, ...read.warnings],
    problems: [...manifestProblems, ...read.problems],
    mcpErrors: read.mcpErrors,
    hasHookConfig: read.hasHookConfig,
    scripts: read.scripts,
    moreScripts: read.moreScripts,
    ...(neutral ? { neutral } : {}),
    ...(versions ? { openCode: { orphans: versions.orphans, unusable: versions.unusable } } : {}),
  };
}

// Gives the agents and servers of a plugin their OpenCode version (lib/openCode.js) as `openCode`, with its problems. A plugin
// that has none is left as it is: a team that only uses Cursor sees nothing new.
function addOpenCodeVersions(dir, pluginName, manifest, read, neutral, fsImpl) {
  const { agentTexts, serverEntries } = read;
  const versions = openCode.readVersions({
    fs: fsImpl,
    pluginDir: dir,
    pluginName,
    neutral,
    children: read.children,
    sources: {
      agentText: (child) => agentTexts.get(child.id),
      serverEntry: (child) => serverEntries.get(child.id),
      serversUnreadable: read.mcpErrors.length > 0,
    },
    declared: ['agents', 'mcpServers'].filter((key) => manifest[key] !== undefined),
  });
  if (versions) {
    read.children.push(...(versions.children || []));
    for (const child of read.children.filter((c) => versions.items.has(c.id))) {
      child.openCode = versions.items.get(child.id);
      if (versions.problems.has(child.id)) {
        child.problems = [...(child.problems || []), ...versions.problems.get(child.id)];
      }
    }
    read.problems.push(...(versions.problems.get('') || []));
  }
  return versions;
}

function childrenForView(children, neutral, view) {
  if (view === 'all') {
    return children;
  }
  if (view === 'opencode') {
    return children.filter((c) => c.host !== 'cursor' && (neutral || !c.openCode?.childId));
  }
  return children.filter((c) => c.host !== 'opencode');
}

function pluginNameOf(manifest, entry, folder) {
  return nonEmptyString(manifest.name) || nonEmptyString(entry.name) || path.basename(folder);
}

function checkNeutralFolders(root, folders, fsImpl) {
  const link = linkOnDisk(root, folders, { fs: fsImpl });
  if (link !== null) {
    throw Object.assign(linkError(link), { linkPath: link });
  }
  for (const folder of folders) {
    validateNeutralPlugin(path.join(root, folder), { fs: fsImpl });
  }
}

function findNeutralFolder(root, rel, fsImpl) {
  let at = root;
  for (const part of rel ? rel.split('/') : []) {
    if (foldName(part) === foldName('.git')) {
      throw layoutError(`${rel} is in a Git metadata folder.`);
    }
    const matches = fsImpl.readdirSync(at, { withFileTypes: true })
      .filter((entry) => foldName(entry.name) === foldName(part));
    if (matches.length > 1) {
      throw layoutError(`${rel} is ambiguous: ${matches.map((e) => e.name).join(' and ')} have the same name.`);
    }
    const [entry] = matches;
    at = path.join(at, part);
    if (entry?.isSymbolicLink()) {
      const linkPath = relPosix(root, at);
      throw Object.assign(linkError(linkPath), { linkPath });
    }
    if (!entry?.isDirectory() || entry.name.normalize('NFC') !== part.normalize('NFC')) {
      return false;
    }
  }
  return isDir(at, fsImpl);
}

// Unlike the legacy marketplace, a neutral marketplace fully describes the repository. Report any bad source instead of
// installing a catalog that would remove previously available plugins from both hosts.
function neutralCandidates(root, file, fsImpl) {
  let market;
  try {
    market = readJson(file, fsImpl);
  } catch (err) {
    throw err.code ? readError(NEUTRAL_MARKETPLACE, err) : layoutError(`Cannot read ${NEUTRAL_MARKETPLACE}: ${err.message}`);
  }
  const fail = (message) => { throw layoutError(`${NEUTRAL_MARKETPLACE}: ${message}`); };
  if (!isPlainObject(market) || !Array.isArray(market.plugins)) {
    fail('"plugins" must be an array');
  }
  if (market.name !== undefined && typeof market.name !== 'string') {
    fail('"name" must be a string');
  }
  const pluginRoot = market.metadata?.pluginRoot ?? '';
  const isPath = (value) => typeof value === 'string' && !/[\\:\0]/.test(value) && !path.posix.isAbsolute(value);
  if ((market.metadata !== undefined && !isPlainObject(market.metadata)) || !isPath(pluginRoot)) {
    fail('"metadata.pluginRoot" must be a folder relative to the repository');
  }
  const root0 = path.resolve(root, pluginRoot);
  if (!inside(root, root0)) {
    fail('"metadata.pluginRoot" is outside the repository');
  }
  const names = new Set();
  const folders = [];
  const foldedFolders = [];
  const candidates = [];
  for (const entry of market.plugins) {
    if (!isPlainObject(entry) || !nonEmptyString(entry.name) || /[:/\\]/.test(entry.name)) {
      fail('Each plugin must have a name without "/" or ":"');
    }
    if (names.has(entry.name)) {
      fail(`Duplicate plugin name "${entry.name}"`);
    }
    names.add(entry.name);
    const source = isPlainObject(entry.source) ? entry.source.path : entry.source;
    if (!isPath(source) || source === '') {
      fail(`Plugin "${entry.name}": unsupported source (only folders of this repository)`);
    }
    const folder = path.resolve(root0, source);
    if (!inside(root, folder)) {
      fail(`Plugin "${entry.name}": source outside the repository`);
    }
    const rel = relPosix(root, folder);
    const folded = foldName(rel);
    const overlaps = (a, b) => a === '' || a === b || b.startsWith(`${a}/`);
    const existing = foldedFolders.findIndex((other) => overlaps(other, folded) || overlaps(folded, other));
    if (existing >= 0) {
      fail(`Plugin folders "${folders[existing] || '.'}" and "${rel || '.'}" overlap`);
    }
    if (!findNeutralFolder(root, rel, fsImpl)) {
      fail(`Plugin "${entry.name}": folder not found or unreadable: ${rel}`);
    }
    folders.push(rel);
    foldedFolders.push(folded);
    candidates.push({ folder, entry });
  }
  checkNeutralFolders(root, folders, fsImpl);
  return { market, folders, candidates };
}

function marketplaceMetadata(market, repoProblem) {
  let renamed = {};
  if (market?.renamed !== undefined) {
    if (isPlainObject(market.renamed)) {
      renamed = Object.fromEntries(Object.entries(market.renamed).filter(
        ([from, to]) => from && typeof to === 'string' && to && from !== to,
      ));
    } else {
      repoProblem('marketplace.json: "renamed" is not an object', 'warning');
    }
  }
  return { name: nonEmptyString(market?.name).trim(), renamed, teamPresets: market?.teamPresets };
}

function discoverCandidates(repoDir, { readMetadata = false, fs: fsImpl = fs } = {}) {
  const warnings = [];
  const problems = [];
  let metadata = { name: '', renamed: {}, teamPresets: undefined };
  if (!repoDir || !isDir(repoDir, fsImpl)) {
    return { missing: true, root: '', ...metadata, candidates: [], folders: [], warnings, problems };
  }
  const root = path.resolve(repoDir);
  let candidates = null;
  let named = []; // every folder marketplace.json names inside the repository, also a missing or a duplicate one
  let file = path.join(root, NEUTRAL_MARKETPLACE);
  const repoProblem = (message, severity = 'error') => {
    if (!readMetadata) {
      return;
    }
    warnings.push(message);
    problems.push({ file, line: 0, severity, message });
  };
  let neutral = false;
  try {
    file = marketplaceFile(root, fsImpl);
    neutral = relPosix(root, file) === NEUTRAL_MARKETPLACE;
    if (neutral) {
      const { market, folders, candidates } = neutralCandidates(root, file, fsImpl);
      metadata = marketplaceMetadata(market, repoProblem);
      return { root, ...metadata, file, candidates, folders, warnings, problems, neutral };
    }
  } catch (err) {
    const error = err.code === 'ETEAMLINK' || err.code === 'ETEAMLAYOUT' ? err : layoutError(err.message, err);
    repoProblem(error.message);
    return { root, ...metadata, file, candidates: [], folders: [], warnings, problems, neutral, error };
  }
  if (isFile(file, fsImpl)) {
    if (readMetadata) {
      try {
        const marketText = fsImpl.readFileSync(file, 'utf8');
        problems.push(
          ...checks.checkJsonText(marketText, file, { what: ' (the plugin list and the repository name)' }),
        );
      } catch {
        // unreadable: the parse below reports it
      }
    }
    try {
      const market = readJson(file, fsImpl);
      if (readMetadata) {
        metadata = marketplaceMetadata(market, repoProblem);
      }
      candidates = [];
      const root0 =
        market && market.metadata && typeof market.metadata.pluginRoot === 'string' && market.metadata.pluginRoot
          ? path.join(root, market.metadata.pluginRoot)
          : root;
      if (market && market.plugins === undefined) {
        // only a name (or nothing): the plugins are found by the folder scan
        candidates = null;
      } else if (!market || !Array.isArray(market.plugins)) {
        repoProblem('marketplace.json: "plugins" is not an array');
      } else {
        for (const entry of market.plugins) {
          const e = entry && typeof entry === 'object' ? entry : {};
          const label = e.name;
          let folder = null;
          if (typeof e.source === 'string') {
            folder = path.resolve(root0, e.source);
          } else if (e.source && typeof e.source === 'object' && typeof e.source.path === 'string') {
            folder = path.resolve(root0, e.source.path);
          } else {
            repoProblem(`plugin "${label}": unsupported source (only folders of this repository)`);
            continue;
          }
          if (!inside(root, folder)) {
            repoProblem(`plugin "${label}": source outside the repository`);
            continue;
          }
          named.push(folder);
          if (!isDir(folder, fsImpl)) {
            repoProblem(`plugin "${label}": folder not found: ${path.relative(root, folder).split(path.sep).join('/')}`);
            continue;
          }
          candidates.push({ folder, entry: e });
        }
      }
    } catch (err) {
      noteReadError(err);
      if (readMetadata) {
        warnings.push(`marketplace.json: ${err.message}`);
      }
      candidates = null;
    }
  }
  if (candidates === null) {
    candidates = sortedNames(root, (e) => e.isDirectory() && !e.name.startsWith('.'), fsImpl)
      .map((n) => path.join(root, n))
      .filter((f) => isFile(path.join(f, '.cursor-plugin', 'plugin.json'), fsImpl))
      .map((folder) => ({ folder, entry: {} }));
    named = candidates.map((c) => c.folder);
  }
  const folders = [...new Set(named.map((folder) => path.relative(root, folder).split(path.sep).join('/')))];
  return { missing: false, root, ...metadata, file, candidates, folders, warnings, problems };
}

function catalogFolders(repoDir, options = {}) {
  const found = discoverCandidates(repoDir, options);
  if (found.error) {
    throw found.error;
  }
  return found.folders;
}

// The plugin names in discovery order, without reading any item files, hooks, or scripts.
function listPluginNames(repoDir, { fs: fsImpl = fs } = {}) {
  const { missing, candidates, neutral } = discoverCandidates(repoDir, { fs: fsImpl });
  if (missing) {
    return [];
  }
  const taken = new Set();
  for (const { folder, entry } of candidates) {
    if (neutral) {
      taken.add(entry.name);
      continue;
    }
    let manifest = {};
    const manifestFile = path.join(folder, '.cursor-plugin', 'plugin.json');
    if (isFile(manifestFile, fsImpl)) {
      try {
        const m = readJson(manifestFile, fsImpl);
        manifest = m && typeof m === 'object' ? m : {};
      } catch {
        manifest = {};
      }
    }
    taken.add(pluginNameOf(manifest, entry, folder));
  }
  return [...taken];
}

// { name, plugins, folders, renamed, presets, missing?, warnings, problems } (folders: the plugin folders the repository
// lists, relative to it with '/', for lib/teamLinks.js; missing: true when the folder does not exist; presets:
// the valid presets of marketplace.json's "teamPresets", see lib/presets.js). warnings are logged; problems (see lib/checks.js) are shown in the view
// and checked before a push: those of the repository itself here, those of a plugin and its items on them.
// keepText: each skill, rule, command and agent keeps the text it was read from, for a caller that loads it.
function readCatalog(repoDir, { keepText = false, view = 'cursor', fs: fsImpl = fs } = {}) {
  const plugins = [];
  const found = discoverCandidates(repoDir, { readMetadata: true, fs: fsImpl });
  if (found.missing) {
    const message = `repository folder not found: ${repoDir}`;
    return {
      name: '',
      plugins,
      folders: [],
      renamed: {},
      presets: [],
      missing: true,
      warnings: [message],
      problems: [{ file: '', line: 0, severity: 'error', message }],
    };
  }
  const { root, name, renamed, candidates, warnings, problems, neutral } = found;
  if (found.error) {
    return { name, plugins, folders: found.folders, renamed, presets: [], warnings, problems, error: found.error };
  }

  const taken = new Set();
  for (const { folder, entry } of candidates) {
    const {
      manifest,
      manifestFile,
      warnings: manifestWarnings,
      problems: manifestProblems,
    } = neutral
      ? { manifest: entry, manifestFile: found.file, warnings: [], problems: [] }
      : readCursorManifest(folder, null, fsImpl);
    warnings.push(...manifestWarnings);
    const pluginName = pluginNameOf(manifest, entry, folder);
    if (taken.has(pluginName)) {
      const message = `duplicate plugin name "${pluginName}" (${path.basename(folder)}): skipped`;
      warnings.push(message);
      problems.push({ file: isFile(manifestFile, fsImpl) ? manifestFile : folder, line: 0, severity: 'error', message });
      continue;
    }
    taken.add(pluginName);
    const active = neutral ? {} : manifestOptions(folder, { fs: fsImpl });
    const declarations = neutral ? {} : manifest;
    const read = readChildren(pluginName, folder, declarations, active, { keepText, neutral, fs: fsImpl });
    const versions = addOpenCodeVersions(folder, pluginName, declarations, read, neutral, fsImpl);
    warnings.push(...read.warnings);
    const pluginProblems = [...manifestProblems, ...read.problems];
    const plugin = {
      name: pluginName,
      displayName: nonEmptyString(manifest.displayName) || pluginName,
      version: nonEmptyString(manifest.version),
      description: nonEmptyString(manifest.description) || nonEmptyString(entry.description),
      dir: folder,
      repoDir: root,
      children: read.children,
      ...(neutral ? { neutral } : {}),
    };
    if (versions) {
      plugin.openCode = { orphans: versions.orphans, unusable: versions.unusable };
    }
    if (read.scripts.length > 0) {
      plugin.scripts = read.scripts;
    }
    if (read.moreScripts) {
      plugin.moreScripts = true;
    }
    if (read.hasHookConfig) {
      plugin.hasHookConfig = true;
    }
    if (pluginProblems.length > 0) {
      plugin.problems = pluginProblems;
    }
    if (Object.keys(read.mcpFiles).length > 0) {
      plugin.mcpFiles = read.mcpFiles;
    }
    // the kinds whose paths plugin.json declares: no file can be scaffolded or renamed for them
    const customPaths = [
      ...['skills', 'rules'].filter((k) => active.manifest?.[k] !== undefined),
      ...['commands', 'agents', 'mcpServers'].filter((k) => declarations[k] !== undefined),
    ];
    if (customPaths.length > 0) {
      plugin.customPaths = customPaths;
    }
    const declaredPaths = {};
    if (active.manifest?.skills !== undefined) {
      declaredPaths.skills = active.manifest.skills;
    }
    if (active.manifest?.rules !== undefined) {
      declaredPaths.rules = active.manifest.rules;
    }
    if (Object.keys(declaredPaths).length > 0) {
      plugin.declaredPaths = declaredPaths;
    }
    plugins.push(plugin);
  }
  const parsed = parsePresets(found.teamPresets, plugins);
  // new plugins and items made here can't take an old name (authoring.oldNameError); one made by hand can
  const ids = new Set(plugins.flatMap((p) => [p.name, ...p.children.map((c) => c.id)]));
  const reused = Object.entries(found.renamed).filter(([old]) => ids.has(old)).map(([old, now]) =>
    `marketplace.json: ${old} is in the repository again, but "renamed" says it became ${now}: ticks saved before the rename ` +
    `turn on the new ${old}. Give it another name.`);
  for (const message of [...parsed.problems, ...reused]) {
    warnings.push(message);
    problems.push({ file: found.file, line: 0, severity: 'warning', message });
  }
  return catalogForView({
    name, plugins, folders: found.folders, renamed, presets: parsed.presets, warnings, problems,
    ...(neutral ? { neutral } : {}),
  }, view);
}

function catalogForView(catalog, view = 'cursor') {
  if (view === 'all') {
    return catalog;
  }
  // A neutral plugin without anything for this editor has no row, unless there is something to repair. Repairs are made in
  // Cursor, so it shows those of both.
  const toRepair = (p) => p.openCode?.orphans.length > 0 ||
    (view === 'opencode' ? p.openCode?.unusable.length > 0 : p.problems?.length > 0);
  const plugins = catalog.plugins.map((p) => ({ ...p, children: childrenForView(p.children, p.neutral, view) }))
    .filter((p) => !p.neutral || p.children.length > 0 || toRepair(p));
  const ids = new Set(plugins.flatMap((p) => [p.name, ...p.children.map((c) => c.id)]));
  const presets = catalog.presets.map((preset) => ({ ...preset, enable: preset.enable.filter((id) => ids.has(id)) }))
    .filter((preset) => !catalog.neutral || preset.enable.length > 0);
  return { ...catalog, plugins, presets };
}

module.exports = {
  FILE_LIMIT,
  unlisted,
  catalogFolders,
  catalogForView,
  readCatalog,
  listPluginNames,
  readPlugin,
  frontmatterDescription,
  frontmatterField,
  mcpServerNames,
  filterMcpJson,
  serverTable,
  inside,
  actionFiles,
  MCP_METADATA,
};
