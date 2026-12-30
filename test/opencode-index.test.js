'use strict';

// The team agents that the plugin's entry point gives to OpenCode (request 73), with a fake of its registry that runs as
// OpenCode 2.6.7 does: the transforms on fresh drafts, the user's global rules and the browser denials after the first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const agentsLib = require('../opencode/agents');
const openCode = require('../lib/openCode');
const { git } = require('./helpers');
const { makeManager, openPlugin } = require('./opencode-helpers');

const rule = (action, resource, effect) => ({ action, resource, effect });
const DEFAULTS = [rule('*', '*', 'allow'), rule('external_directory', '*', 'ask')];
const DENIALS = [rule('browser', '*', 'deny'), rule('skill', 'browser', 'deny')];
const line = (r) => `${r.action} ${r.resource} ${r.effect}`;
const agentText = (name, rules) => `---\nname: ${name}\nmode: subagent\npermissions:\n${rules.map((r) => `  - { action: "${r.action}", resource: "${r.resource}", effect: ${r.effect} }`).join('\n')}\n---\nBody of ${name}.\n`;
const OWN = {
  reviewer: [rule('*', '*', 'deny'), rule('read', '*', 'allow'), rule('external_directory', '*', 'ask'), rule('read', '~/secret/*', 'deny')],
  closed: [rule('external_directory', '*', 'deny')],
  build: [rule('*', '*', 'allow')],
  mine: [rule('*', '*', 'allow')],
  theirs: [rule('*', '*', 'allow')],
};

// A session with the plugin ticked: agents of those names, and the user's own `mine` (personal) and `theirs` (project).
async function session(t, { global = [rule('shell', '*', 'allow')], unlisted = [], prepare = () => {} } = {}) {
  const files = {};
  for (const [name, rules] of Object.entries(OWN)) {
    files[`review/agents/${name}.md`] = `---\nname: ${name}\n---\nx\n`;
    files[`review/opencode/agents/${name}.md`] = agentText(name, rules);
  }
  const m = await makeManager(t, files);
  await prepare(m);
  const home = path.join(m.root, 'home');
  const project = path.join(m.root, 'project');
  for (const [dir, name] of [[path.join(home, '.config', 'opencode', 'agents'), 'mine'], [path.join(project, '.opencode', 'agents'), 'theirs']]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.md`), 'x\n');
  }
  git(['init', '-q'], project);

  const transforms = [];
  let registry = new Map();
  const touched = new Set();
  const make = (permissions) => ({ permissions: permissions.map((r) => ({ ...r })) });
  // `mine` and `theirs` are not listed yet when the first transform runs, as agents of files that OpenCode adds later
  const editor = {
    list: () => [...registry.keys()].filter((id) => !unlisted.includes(id)).map((id) => ({ id })),
    get: (name) => registry.get(name),
    update: (name, fn) => {
      touched.add(name);
      if (!registry.has(name)) {
        registry.set(name, make(DEFAULTS));
      }
      fn(registry.get(name));
    },
  };
  // the user's global rules and the browser plugin come after the transforms that were there
  const reload = async () => {
    registry = new Map(['build', ...unlisted].map((name) => [name, make(DEFAULTS)]));
    for (const [i, fn] of transforms.entries()) {
      fn(editor);
      if (i === 0) {
        for (const agent of registry.values()) {
          agent.permissions.push(...global.map((r) => ({ ...r })), ...DENIALS.map((r) => ({ ...r })));
        }
      }
    }
  };
  let onContext = null;
  let refuse = 0; // how many of the next transforms fail to register
  const events = [];
  const rpc = {};
  const handle = await openPlugin({
    location: { directory: project },
    agent: {
      transform: async (fn) => {
        if (refuse > 0) {
          refuse--;
          throw new Error('not now');
        }
        transforms.push(fn);
        await reload();
      },
      reload,
    },
    session: { hook: (_name, fn) => { onContext = fn; } },
    rpc: { register: async (_contract, handlers) => {
      Object.assign(rpc, handlers);
      return { dispose: () => {}, events: { emit: async (name) => events.push(name) } };
    } },
  }, {
    ...m.options,
    env: { ...(m.options.env || process.env), XDG_CONFIG_HOME: path.join(home, '.config') },
    home,
    platform: process.platform,
    managedDir: path.join(m.root, 'managed'),
  });
  t.after(() => handle.dispose());
  const message = async (agent = 'build') => {
    await onContext({ system: [], agent });
  };
  // what a watcher does after an edit in a local clone
  const instance = [...globalThis[Symbol.for('opencode.teamPlugins.instances')]].find((e) => e.dataDir === path.resolve(m.options.dataDir));
  return { check: () => instance.check(), refuseNext: () => { refuse = 1; }, m, home, rpc, transforms, touched, message, reload, rules: (name) => registry.get(name)?.permissions, agent: (name) => registry.get(name) };
}

// the snapshots folder under both its names: a link can lead to it, as /var does on macOS
const folderAllows = (s) => {
  const dir = s.m.mgr.paths.snapshotsDir;
  return [...new Set([dir, fs.realpathSync(dir)])].reverse().map((d) => line(rule('external_directory', path.join(d, '*'), 'allow')));
};

test('team agents are added with their text and rules; a name that is taken is never touched', async (t) => {
  const s = await session(t);
  assert.deepEqual([...s.touched].sort(), ['closed', 'reviewer']);
  assert.equal(s.agent('reviewer').system, 'Body of reviewer.');
  assert.equal(s.agent('reviewer').mode, 'subagent');
  // one with the name of a built-in agent says so on its row
  const rows = (await s.rpc.getState({})).plugins.flatMap((p) => p.items);
  assert.equal(rows.find((i) => i.id.endsWith('/agents/build.md')).collision.winner, 'OpenCode built-in');
  const first = s.rules('reviewer').map(line);
  assert.ok(first.includes(`read ${path.join(s.home, 'secret/*')} deny`), '~ is the home folder, as in an agent file');
});

test('an agent that OpenCode has already is not merged with the team\'s, also when the list does not say so', async (t) => {
  const s = await session(t, { unlisted: ['reviewer'] });
  await s.message();
  assert.deepEqual([...s.touched], ['closed']);
  assert.ok(!s.rules('reviewer').some((r) => r.effect === 'deny' && r.action === '*'));
});

test('the team rules come again after the global ones, once, with the browser denials last', async (t) => {
  const s = await session(t);
  await s.message();
  await s.message();
  assert.equal(s.transforms.length, 2);
  const rules = s.rules('reviewer').map(line);
  const own = agentsLib.fileRules(OWN.reviewer, s.home).map(line);
  own.splice(3, 0, ...folderAllows(s));
  assert.deepEqual(rules.slice(-2), DENIALS.map(line));
  assert.deepEqual(rules.slice(-2 - own.length, -2), own);
  assert.equal(rules.at(-3 - own.length), 'shell * allow', 'after the global rules');
  // they are there once more after a reload
  await s.reload();
  assert.deepEqual(s.rules('reviewer').map(line), rules);
});

test('a folder that the agent or the user denies stays denied', async (t) => {
  const s = await session(t, { global: [rule('external_directory', '*', 'deny')] });
  await s.message();
  const effect = (name) => s.rules(name).filter((r) => r.action === 'external_directory' || r.action === '*')
    .filter((r) => agentsLib.matches(path.join(s.m.mgr.paths.snapshotsDir, '*'), r.resource)).at(-1).effect;
  assert.equal(effect('closed'), 'deny');
  assert.ok(!s.rules('closed').map(line).some((l) => folderAllows(s).includes(l)), 'nothing was added for its own deny');
  // the reviewer's file asks itself, after the user's deny, as an agent file of it would
  assert.equal(effect('reviewer'), 'allow');
});

test('fileRules: home folders and renamed actions, as OpenCode reads an agent file', () => {
  const read = (...rules) => agentsLib.fileRules(rules, '/home/me').map(line);
  for (const action of ['read', 'edit', 'external_directory']) {
    assert.deepEqual(read(...['~', '$HOME', '~/a/*', '$HOME/a/*', '~x', '/~/a'].map((r) => rule(action, r, 'deny'))),
      ['/home/me', '/home/me', '/home/me/a/*', '/home/me/a/*', '~x', '/~/a'].map((r) => `${action} ${r} deny`));
  }
  assert.deepEqual(read(rule('shell', '~/a', 'deny')), ['shell ~/a deny']);
  assert.deepEqual(read(rule('experimental_image_generate', '*', 'deny'), rule('experimental_video_generate', '*', 'ask')),
    ['generate_image * deny', 'generate_video * ask']);
});

test('allowFolders: only where the rules ask, and a deny below the folder stays', () => {
  const folders = [path.resolve('/data/snapshots')];
  const all = path.join(folders[0], '*');
  const added = (rules, defaults = DEFAULTS) => agentsLib.allowFolders({ defaults, rules, folders }).map(line);
  const allow = `external_directory ${all} allow`;
  assert.deepEqual(added([]), [allow]);
  assert.deepEqual(added([rule('*', '*', 'deny')]), ['* * deny']);
  assert.deepEqual(added([rule('external_directory', '*', 'allow')]), ['external_directory * allow']);
  const narrow = rule('external_directory', path.join(folders[0], 'secret', '*'), 'deny');
  assert.deepEqual(added([rule('*', '*', 'ask'), narrow]), ['* * ask', allow, line(narrow)]);
  assert.deepEqual(added([], [rule('external_directory', '*', 'deny')]), []);
});

test('allowFolders: only a rule that asks for the whole folder counts, and a folder is never taken for a pattern', () => {
  const ask = (resource) => rule('external_directory', resource, 'ask');
  const deny = (resource) => rule('external_directory', resource, 'deny');
  const added = (rules, folders, defaults = []) => agentsLib.allowFolders({ defaults, rules, folders, platform: 'linux' }).length - rules.length;
  assert.equal(added([deny('*'), ask('/team/?')], ['/team']), 0);
  assert.equal(added([deny('*'), ask('/team/a*')], ['/team']), 0);
  assert.equal(added([deny('*'), ask('/team/ *')], ['/team']), 0);
  assert.equal(added([deny('*'), ask('/team*')], ['/team']), 1);
  assert.equal(added([deny('*'), ask('/te?m/*')], ['/team']), 1);
  assert.equal(added([ask('*')], ['/team?/clone']), 0);
  assert.equal(added([ask('*')], ['/te*m']), 0);
  // `\\` is a separator for OpenCode, and a letter for this disk
  assert.equal(added([ask('*')], ['/team/a\\b']), 0);
  assert.equal(agentsLib.allowFolders({ defaults: [ask('*'), deny('C:/team/\u03c2/secret/*')], rules: [], folders: ['C:/team/\u03c3'], platform: 'win32' }).length, 0);
  // the user's deny for a part of the folder, before the team's rules in the list
  assert.equal(added([], ['/team'], [ask('*'), deny('/team/secret/*')]), 0);
  assert.equal(added([], ['/team'], [ask('*'), deny('/te*/secret/*')]), 0);
  assert.equal(added([], ['/team'], [ask('*'), deny('/other/*')]), 1);
});

test('when the team rules can\'t be put last, a message of a team agent fails, and the next one tries again', async (t) => {
  const s = await session(t);
  s.refuseNext();
  await assert.rejects(() => s.message('reviewer'), /team agent reviewer can't be applied: not now/);
  s.refuseNext();
  await s.message('build'); // not a team agent: it goes on
  assert.equal(s.transforms.length, 1);
  await s.message('reviewer');
  assert.equal(s.transforms.length, 2);
});

test('a local clone: an edit of the permissions alone reloads the agent, a state alone tells the page', async (t) => {
  let local = '';
  const s = await session(t, { prepare: async (m) => {
    local = m.work;
    await m.mgr.addLocalRepository({ path: local });
  } });
  const write = (rel, text) => fs.writeFileSync(path.join(local, ...rel.split('/')), text);
  const version = 'review/opencode/agents/reviewer.md';
  assert.equal(await s.check(), false);
  write(version, agentText('reviewer', [rule('grep', '*', 'deny')]));
  assert.equal(await s.check(), true);
  assert.ok(s.rules('reviewer').map(line).includes('grep * deny'));
  assert.ok(!s.rules('reviewer').map(line).includes('* * deny'));

  // marked as up to date: the agent stays the same, its state doesn't
  const before = s.rules('reviewer');
  const source = openCode.textHash(fs.readFileSync(path.join(local, 'review/agents/reviewer.md'), 'utf8'));
  write('review/opencode/converted.json', openCode.recordText({ agents: { 'reviewer.md': { source, written: 'none' } }, servers: {} }));
  assert.equal(await s.check(), true);
  assert.equal(s.rules('reviewer'), before, 'nothing was reloaded');
  assert.equal(await s.check(), false);
});

test('every field of an agent file reaches OpenCode; another local clone alone opens its folder for the agents', async (t) => {
  let local = '';
  const s = await session(t, { prepare: async (m) => {
    local = m.work;
    await m.mgr.addLocalRepository({ path: local });
  } });
  const file = path.join(local, 'review/opencode/agents/reviewer.md');
  const head = 'description: Reads the diff\nmodel: acme/large#high\nsteps: 12\ncolor: "#ff6b6b"\nhidden: true\n';
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('mode: subagent\n', `mode: subagent\n${head}`));
  await s.check();
  const { permissions: _permissions, ...given } = s.agent('reviewer');
  assert.deepEqual(given, {
    system: 'Body of reviewer.', description: 'Reads the diff', mode: 'subagent',
    model: openCode.parseAgent(fs.readFileSync(file, 'utf8')).agent.model, steps: 12, color: '#ff6b6b', hidden: true,
  });

  const other = path.join(s.m.root, 'other');
  const allow = line(rule('external_directory', path.join(fs.realpathSync(s.m.root), 'other', '*'), 'allow'));
  assert.ok(!s.rules('reviewer').map(line).includes(allow));
  git(['clone', '-q', local, other], s.m.root);
  const marketplace = path.join(other, '.cursor-plugin', 'marketplace.json');
  fs.writeFileSync(marketplace, JSON.stringify({ ...JSON.parse(fs.readFileSync(marketplace, 'utf8')), name: 'other' }));
  // the published list names one more folder, with a skill, and every agent stays the same
  const { resolvedFile } = s.m.mgr.paths;
  const list = JSON.parse(fs.readFileSync(resolvedFile, 'utf8'));
  list.local.push({ repoKey: 'local-other', repoName: 'other', dir: other });
  for (const setup of [list.default, ...Object.values(list.projects)]) {
    setup.local.project.enabled.push('other:docs/skills/write-readme');
  }
  fs.writeFileSync(resolvedFile, JSON.stringify(list));
  await s.check();
  assert.ok(s.rules('reviewer').map(line).includes(allow));
});
