'use strict';

// What each open project gave to OpenCode, compared with what it should have (request 84). The fake runs the transforms as
// OpenCode 2.6.7 does: the first time after `setup`, each time on a new editor, and never again once one of them threw.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SKILL, RULE, ruleText, makeBase, makeManager, openPlugin, PROJECT, choose, pluginDirOf } = require('./opencode-helpers');
const { writeFile } = require('./helpers');
const pathsLib = require('../opencode/paths');
const resolvedLib = require('../opencode/resolved');

const SECRET = 'S3CRET-TOKEN';
const SERVERS = 'review/opencode/mcp.json';
const AGENT = 'review/opencode/agents/reviewer.md';
const PARTS = ['mcp', 'skill', 'command', 'agent']; // the order in which OpenCode runs them again by itself
const agentText = (effect) => `---\nname: reviewer\nmode: subagent\npermissions:\n  - { action: shell, resource: "*", effect: ${effect} }\n---\nReview.\n`;
const server = (command) => ({ type: 'local', command });
const serversText = (servers) => JSON.stringify({ servers });
const BOTH = serversText({ lint: server(['node', '${env:TICKETS_TOKEN}']), tickets: server(['node', 'b.js']) });

// refuses(part, name): whether the editor throws for that item. mcpReload: what `ctx.mcp.reload` does.
async function openProject(t, options, { name = 'project', project = null, personal = [], ...more } = {}) {
  const host = {
    dead: false, runs: { mcp: 0, skill: 0, command: 0, agent: 0 }, has: {}, events: 0, unregistered: 0, log: [], transforms: {}, handlers: null,
    personal, refuses: () => false, mcpReload: async () => host.run('mcp'), ...more,
  };
  const editorOf = (part) => {
    const items = new Map(host.personal.map((one) => [one, { personal: true }]));
    host.has[part] = items;
    const put = (id, value) => {
      if (host.refuses(part, id)) {
        throw new Error(`SchemaError ${JSON.stringify(value)} ${SECRET}`);
      }
      items.set(id, value);
    };
    return {
      list: () => (part === 'command' || host.badList ? assert.fail('no list') : [...items.keys()].map((id) => ({ id, name: id }))),
      get: (id) => items.get(id),
      add: (item) => put(item.name, item),
      set: put,
      update: (id, change) => {
        const draft = items.get(id) || { permissions: [] };
        items.set(id, draft);
        change(draft);
        put(id, draft);
      },
      remove: (id) => items.delete(id),
    };
  };
  host.run = (part) => {
    if (host.dead) {
      return;
    }
    host.runs[part]++;
    const editor = editorOf(part);
    try {
      for (const transform of host.transforms[part] || []) {
        transform(editor);
      }
    } catch {
      host.dead = true;
    }
  };
  let started = false;
  const part = (which) => ({
    list: async () => (which === 'mcp' ? { data: [] } : []),
    transform: async (fn) => {
      (host.transforms[which] ||= []).push(fn);
      if (started) {
        host.run(which);
      }
    },
    reload: which === 'mcp' ? () => host.mcpReload() : async () => {
      host.run(which);
      await host.gate; // a test can hold the reloads
    },
  });
  const root = path.dirname(options.dataDir);
  const handle = await openPlugin({
    // project: the name of the project's folder, when it is not the tests' usual one
    location: { directory: path.join(root, name), ...(project ? { project: { directory: path.join(root, project) } } : {}) },
    ...Object.fromEntries(PARTS.map((which) => [which, part(which)])),
    session: { hook: async (_name, fn) => { host.message = (agent) => fn({ agent, system: [] }); } },
    rpc: { register: async (_def, h) => {
      host.handlers = h;
      return { dispose: async () => { host.unregistered++; }, events: { emit: async () => { host.events++; } } };
    } },
  }, {
    ...options, env: { ...process.env, TICKETS_TOKEN: SECRET }, managedDir: path.join(root, 'managed'),
    editDelayMs: 600000, catchUpMs: 600000, log: (line) => host.log.push(line),
  });
  host.end = handle.dispose;
  started = true;
  PARTS.forEach(host.run);
  host.events = 0; // the first run of the servers' transform told the windows
  t.after(() => {
    handle.dispose();
    assert.equal(host.dead, false, 'no error left a transform');
    assert.ok(!host.log.join('\n').includes(SECRET), 'no value in the log');
  });
  const instance = [...globalThis[Symbol.for('opencode.teamPlugins.instances')]].at(-1); // the one just opened
  host.check = () => instance.check();
  host.sync = (input = {}) => host.handlers.syncNow(input, {});
  host.names = (which) => [...host.has[which].keys()];
  host.row = async (id) => (await host.handlers.getState({}, {})).plugins.flatMap((p) => [...p.items, ...p.unsupported]).find((i) => i.id === id);
  // the runs of each part while `change` ran, those that ran only
  host.during = async (change) => {
    const before = { ...host.runs };
    await change();
    return Object.fromEntries(PARTS.map((p) => [p, host.runs[p] - before[p]]).filter(([, n]) => n > 0));
  };
  return host;
}

// A local clone with the plugin ticked, and an OpenCode version of the reviewer and of two servers.
async function localClone(t) {
  const base = makeBase(t);
  const mine = base.clone();
  writeFile(mine, AGENT, agentText('ask'));
  writeFile(mine, SERVERS, BOTH);
  const mgr = base.manager();
  await mgr.addLocalRepository({ path: mine });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  return { base, mine };
}
const skillText = (host) => host.has.skill.get('code-review').content;
const lastRule = (host) => host.has.agent.get('reviewer').permissions.findLast((r) => r.action === 'shell').effect;

for (const first of ['check', 'sync']) {
  test(`an edit that another transform read first still reaches OpenCode (${first} first)`, async (t) => {
    const { base, mine } = await localClone(t);
    const host = await openProject(t, base.options);
    fs.appendFileSync(path.join(mine, SKILL), '\nNEW TEXT\n');
    host.run('mcp');
    assert.ok(!skillText(host).includes('NEW TEXT'));
    assert.deepEqual(await host.during(() => host[first]()), { skill: 1 }, 'the skills alone');
    assert.match(skillText(host), /NEW TEXT$/);

    writeFile(mine, AGENT, agentText('deny')); // the same id, name and text
    host.run('mcp');
    host.run('skill');
    assert.equal(lastRule(host), 'ask');
    assert.deepEqual(await host.during(() => host[first]()), { agent: 1 });
    assert.equal(lastRule(host), 'deny');

    assert.deepEqual(await host.during(async () => {
      assert.equal(await host.check(), false);
      await host.sync();
      await host.handlers.reload({}, {});
    }), {}, 'nothing more to do');
  });
}

test('a path counts though the text stays the same, and so does a server that goes', async (t) => {
  const { base, mine } = await localClone(t);
  const host = await openProject(t, base.options);
  fs.renameSync(path.join(mine, 'review/skills/code-review'), path.join(mine, 'review/skills/moved'));
  host.run('mcp');
  await host.check();
  assert.ok(host.has.skill.get('code-review').path.includes(`${path.sep}moved${path.sep}`));

  writeFile(mine, SERVERS, serversText({ tickets: server(['node', 'b.js']) }));
  host.run('skill');
  await host.check();
  assert.deepEqual(host.names('mcp'), ['tickets']);
});

test('a new snapshot counts though every text stays the same: another file of a skill changed', async (t) => {
  const m = await makeManager(t);
  const host = await openProject(t, m.options);
  const notes = () => path.join(path.dirname(host.has.skill.get('code-review').path), 'notes.md');
  m.push({ 'review/skills/code-review/notes.md': 'x\n' });
  await m.mgr.syncNow(); // by another process: nothing tells this one
  host.run('mcp');
  assert.ok(!fs.existsSync(notes()));
  await host.check();
  assert.ok(fs.existsSync(notes()));
});

test('a description counts', async (t) => {
  const { base, mine } = await localClone(t);
  const host = await openProject(t, base.options);
  const file = path.join(mine, SKILL);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^description:.*$/m, 'description: Other words'));
  host.run('mcp');
  await host.check();
  assert.equal(host.has.skill.get('code-review').description, 'Other words');
});

test('two projects with other names of their own: each gets the edit, and keeps what is its own', async (t) => {
  const { base, mine } = await localClone(t);
  const one = await openProject(t, base.options);
  const two = await openProject(t, base.options, { name: 'other', personal: ['code-review'] });
  fs.appendFileSync(path.join(mine, SKILL), '\nNEW TEXT\n');
  fs.appendFileSync(path.join(mine, 'review/skills/security-check/SKILL.md'), '\nNEW TOO\n');
  one.run('mcp');
  two.run('agent');
  await two.sync();
  assert.match(skillText(one), /NEW TEXT$/);
  assert.deepEqual(two.has.skill.get('code-review'), { personal: true });
  for (const host of [one, two]) {
    assert.match(host.has.skill.get('security-check').content, /NEW TOO$/);
    assert.deepEqual(await host.during(() => one.sync()), {});
  }
});

test('an edit of a rule reloads nothing, and the windows are told, also when a transform read it first', async (t) => {
  const { base, mine } = await localClone(t);
  writeFile(mine, RULE, ruleText(true, 'Before'));
  const host = await openProject(t, base.options);
  for (const text of ['After', 'Later']) {
    writeFile(mine, RULE, ruleText(true, text));
    host.run('mcp');
    assert.deepEqual(await host.during(async () => assert.equal(await host.check(), true)), {});
    assert.equal(await host.check(), false);
  }
});

const REVIEWER = 'team-test:review/opencode/agents/reviewer.md';
const LINT = 'team-test:review/opencode/mcp/lint';
const refusing = (times) => {
  let left = times;
  return (part, name) => part === 'mcp' && name === 'lint' && left-- > 0;
};

test('a server refused once: the other is there, its row says so, and only a sync that the user asks for tries again', async (t) => {
  const m = await makeManager(t, { [SERVERS]: BOTH });
  const host = await openProject(t, m.options, { refuses: refusing(1) });
  assert.deepEqual(host.names('mcp'), ['tickets']);
  const row = await host.row(LINT);
  assert.deepEqual([row.refused, row.loaded, row.published], [true, false, true]);
  assert.ok(!JSON.stringify(await host.handlers.getState({}, {})).includes(SECRET));

  assert.deepEqual(await host.during(async () => {
    await host.check();
    await host.sync({ timed: true });
    await host.sync({ startup: true });
    await host.handlers.reload({}, {});
  }), {});
  assert.deepEqual(await host.during(() => host.sync()), { mcp: 1 });
  assert.deepEqual(host.names('mcp').sort(), ['lint', 'tickets']);
  assert.deepEqual([(await host.row(LINT)).refused, (await host.row(LINT)).loaded], [undefined, true]);
  assert.deepEqual(await host.during(() => host.sync()), {});
});

test('a server refused each time has one try for each sync, and none once it is unticked', async (t) => {
  const m = await makeManager(t, { [SERVERS]: BOTH });
  const host = await openProject(t, m.options, { refuses: refusing(Infinity) });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await host.during(() => host.sync({ repoKeys: [m.key] })), { mcp: 1 });
    assert.deepEqual(await host.during(() => host.check()), {});
  }
  m.push({ 'review/skills/code-review/SKILL.md': '---\nname: code-review\ndescription: d\n---\nchanged\n' });
  assert.deepEqual(await host.during(() => host.sync()), { mcp: 1, skill: 1, command: 1 }, 'with the update'); // no agent changed
  await host.handlers.toggleItem({ project: PROJECT, id: LINT, checked: false }, {});
  assert.deepEqual([(await host.row(LINT)).refused, await host.during(() => host.sync())], [undefined, {}]);
});

test('a reload of the servers that comes late, never ends or fails', async (t) => {
  const { base, mine } = await localClone(t);
  const host = await openProject(t, base.options);
  const edit = (file) => writeFile(mine, SERVERS, serversText({ lint: server(['node', file]) }));
  const given = () => host.has.mcp.get('lint').command[1];
  let asked = 0;
  host.mcpReload = () => {
    asked++;
    return new Promise(() => {});
  };
  edit('one');
  await host.check();
  await host.check();
  await host.sync();
  assert.equal(asked, 1, 'not again while its transform hasn\'t run');
  edit('two');
  await host.check();
  assert.equal(asked, 2, 'another list');
  host.run('mcp');
  assert.equal(given(), 'two');
  await host.check();
  assert.equal(asked, 2);

  host.mcpReload = async () => {
    asked++;
    throw new Error(SECRET);
  };
  edit('three');
  await host.check();
  await new Promise((resolve) => setImmediate(resolve));
  host.mcpReload = async () => host.run('mcp');
  assert.equal(await host.check(), true);
  assert.equal(given(), 'three');
});

test('a skill, a command or an agent that OpenCode refuses stops no other, and its row says so', async (t) => {
  const { base } = await localClone(t);
  const refused = { skill: 'code-review', command: 'review-pr', agent: 'reviewer' };
  const host = await openProject(t, base.options, { refuses: (part, name) => refused[part] === name });
  assert.deepEqual([host.names('skill'), host.names('command'), host.names('agent')], [['security-check'], [], []]);
  const { plugins } = await host.handlers.getState({}, {});
  assert.deepEqual(plugins.flatMap((p) => p.items).filter((i) => i.refused).map((i) => i.name).sort(), ['code-review', 'review-pr', 'reviewer']);
  host.refuses = () => false;
  assert.deepEqual(await host.during(() => host.sync()), { skill: 1, command: 1, agent: 1 });
  assert.deepEqual([host.names('skill').length, host.names('command').length, host.names('agent').length], [2, 1, 1]);
});

test('a team agent whose permissions can\'t be put last gets no message until they are', async (t) => {
  const { base } = await localClone(t);
  const host = await openProject(t, base.options);
  let updates = 0;
  host.refuses = (part) => part === 'agent' && ++updates === 2; // the first transform is taken, the second one isn't
  await assert.rejects(() => host.message('reviewer'), /team agent reviewer can't be applied/);
  await host.message('build');
  const { refused, loaded } = await host.row(REVIEWER);
  assert.deepEqual([refused, loaded], [true, false]);
  await host.sync();
  await host.message('reviewer');
});

test('an agent that OpenCode keeps half made gets no message', async (t) => {
  const { base } = await localClone(t);
  const host = await openProject(t, base.options);
  await host.message('reviewer');
  host.transforms.agent[0]({
    list: () => [],
    get: () => (host.half ? {} : undefined),
    update: () => {
      host.half = true;
      throw new Error('no');
    },
    remove: () => { throw new Error('no'); },
  });
  await assert.rejects(() => host.message('reviewer'), /team agent reviewer can't be applied/);
});

test('a sync in one project tries again what another one was refused', async (t) => {
  const m = await makeManager(t, { [SERVERS]: BOTH });
  const one = await openProject(t, m.options);
  const two = await openProject(t, m.options, { name: 'other', refuses: refusing(1) });
  assert.deepEqual(two.names('mcp'), ['tickets']);
  assert.deepEqual(await one.during(() => one.sync()), {});
  assert.deepEqual(two.names('mcp').sort(), ['lint', 'tickets']);
});

test('the windows are told when a late run changes only what is refused', async (t) => {
  const { base, mine } = await localClone(t);
  const lint = (url) => writeFile(mine, SERVERS, serversText({ lint: { type: 'remote', url } }));
  lint('${env:NOT_SET_HERE}'); // no address: it isn't given
  const host = await openProject(t, base.options, { refuses: refusing(1) });
  assert.equal((await host.row(LINT)).refused, undefined);
  lint('https://lint.example/mcp');
  const before = host.events;
  host.run('mcp');
  assert.equal(host.events, before + 1);
  assert.equal((await host.row(LINT)).refused, true);
});

test('an agent that was refused gets no rules from the second transform', async (t) => {
  const { base } = await localClone(t);
  const host = await openProject(t, base.options);
  await host.message('reviewer');
  let updates = 0;
  host.refuses = (part) => part === 'agent' && ++updates > 0;
  // by itself, OpenCode can have an agent of that name in the second one: it is not the team's
  host.transforms.agent.splice(1, 0, (editor) => { host.refuses = () => false; editor.set('reviewer', { permissions: [] }); });
  host.run('agent');
  assert.equal(updates, 1);
  assert.deepEqual(host.has.agent.get('reviewer').permissions, []);
});

test('a list of names that can\'t be read stops no later reload', async (t) => {
  const { base, mine } = await localClone(t);
  const host = await openProject(t, base.options);
  host.badList = true;
  PARTS.forEach(host.run);
  assert.ok(host.log.includes('cannot read the skills of OpenCode'));
  host.badList = false;
  fs.appendFileSync(path.join(mine, SKILL), '\nNEW TEXT\n');
  await host.check();
  assert.match(skillText(host), /NEW TEXT$/);
});

test('unticking a disabled agent that waits takes it out of OpenCode, and nothing else', async (t) => {
  const m = await makeManager(t, { [AGENT]: agentText('ask') });
  const host = await openProject(t, m.options);
  m.push({ [AGENT]: agentText('ask').replace('mode:', 'disabled: true\nmode:') });
  await host.sync();
  assert.deepEqual(host.names('agent'), ['reviewer']);
  const others = [host.names('skill'), host.names('command')];
  await host.handlers.toggleItem({ project: PROJECT, id: REVIEWER, checked: false }, {});
  assert.deepEqual(host.names('agent'), []);
  assert.deepEqual([host.names('skill'), host.names('command')], others);
});

// ---- two projects with their own choices ------------------------------------------------------------------------------

const keyOf = (options, name) => pathsLib.projectKey(path.join(path.dirname(options.dataDir), name));
const tickIn = (host, options, name, id, checked) => host.handlers.toggleItem({ project: keyOf(options, name), id, checked }, {});

test('an item that moves from a project to another reloads those two, and a third one not', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, {});
  const open = (name) => openProject(t, m.options, { name, project: name });
  const hosts = [await open('a'), await open('b'), await open('c')];
  const [one, two, three] = hosts;
  const skill = 'team-test:review/skills/code-review';
  await tickIn(one, m.options, 'a', skill, true);
  const list = () => resolvedLib.readResolved(m.mgr.paths.resolvedFile);
  const before = list();
  assert.deepEqual([one.names('skill'), two.names('skill'), three.names('skill')], [['code-review'], [], []]);

  // B first, so that the union stays what it was; then A lets it go
  let runs;
  const others = await three.during(async () => {
    runs = await two.during(() => tickIn(two, m.options, 'b', skill, true));
  });
  assert.deepEqual([others, runs, two.names('skill')], [{}, { skill: 1 }, ['code-review']]);
  assert.deepEqual(list().items, before.items, 'the same union');
  assert.ok(list().generation > before.generation);
  const left = await three.during(async () => {
    runs = await one.during(() => tickIn(one, m.options, 'a', skill, false));
  });
  assert.deepEqual([left, runs, one.names('skill'), two.names('skill')], [{}, { skill: 1 }, [], ['code-review']]);
});

test('a list published by another process reloads only what differs', async (t) => {
  const m = await makeManager(t, { [SERVERS]: BOTH });
  const host = await openProject(t, m.options);
  await m.mgr.toggleItem({ id: 'team-test:docs', checked: true }); // tells no project of this one
  assert.deepEqual(await host.during(() => host.handlers.reload({}, {})), { skill: 1 });
  assert.deepEqual(await host.during(() => host.handlers.reload({}, {})), {});
});

test('a tick of another plugin leaves the server of the first as it was given', async (t) => {
  const m = await makeManager(t, { [SERVERS]: BOTH });
  const host = await openProject(t, m.options);
  const dir = pluginDirOf(m.mgr, m.key, 'review');
  const runs = await host.during(() => host.handlers.toggleItem({ project: PROJECT, id: 'team-test:docs', checked: true }, {}));
  assert.deepEqual([runs, pluginDirOf(m.mgr, m.key, 'review')], [{ skill: 1 }, dir]);
});

test('two spellings of a project\'s folder share its choices, and both get a change', async (t) => {
  const m = await makeManager(t);
  choose(m.options.dataDir, {});
  const real = await openProject(t, m.options, { name: 'real', project: 'real' });
  const linked = await openProject(t, m.options, { name: 'linked', project: 'real' });
  await tickIn(real, m.options, 'real', 'team-test:docs', true);
  assert.deepEqual([real.names('skill'), linked.names('skill')], [['write-readme'], ['write-readme']]);
  const data = JSON.parse(fs.readFileSync(path.join(m.options.dataDir, 'setup.json'), 'utf8'));
  assert.deepEqual(Object.keys(data.projects).sort(), [PROJECT, keyOf(m.options, 'real')].sort());
});

// ---- the end of a project's instance: OpenCode ends it, and sets the plugin up again, at each reload of a location -----

const instances = () => [...globalThis[Symbol.for('opencode.teamPlugins.instances')]];
const usersOf = (options) => globalThis[Symbol.for('opencode.teamPlugins.watching')]?.get(path.resolve(options.dataDir))?.users.size ?? 0;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('an instance that ended is gone: one tick reloads only the one that took its place', async (t) => {
  const { base } = await localClone(t);
  const before = instances().length;
  const old = await openProject(t, base.options);
  await old.handlers.getState({}, {}); // it follows the clone
  const now = await openProject(t, base.options);
  await old.end();
  await old.end();
  assert.equal(old.unregistered, 1);
  assert.equal(instances().length, before + 1);
  assert.equal(usersOf(base.options), 0, 'the watchers are closed');

  let runs;
  const oldRuns = await old.during(async () => {
    runs = await now.during(() => now.handlers.toggleItem({ project: PROJECT, id: 'team-test:docs', checked: true }, {}));
  });
  assert.deepEqual([oldRuns, runs.skill, old.events], [{}, 1, 0]);
  await now.end();
  assert.equal(usersOf(base.options), 0);
});

test('a reload under way when its instance ends stops there, and what was queued after it does nothing', async (t) => {
  const { base, mine } = await localClone(t);
  const host = await openProject(t, base.options);
  const [instance] = instances().slice(-1);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const reached = new Promise((resolve) => { host.transforms.skill.push(resolve); });
  host.gate = gate;
  const runs = await host.during(async () => {
    const first = instance.reload(true);
    await reached;
    fs.appendFileSync(path.join(mine, SKILL), '\nNEW TEXT\n');
    const queued = [instance.check(), instance.reload(true)];
    await host.end();
    release();
    await first;
    assert.deepEqual((await Promise.all(queued)).map((r) => r.reloaded ?? r), [false, false]);
  });
  assert.deepEqual(runs, { skill: 1 }, 'neither the commands, the agents nor the servers');
});

test('a change under way when its project ends reaches the other project, whose window is told', async (t) => {
  const { base } = await localClone(t);
  const one = await openProject(t, base.options);
  const two = await openProject(t, base.options, { name: 'other' });
  let runs;
  const ended = await one.during(async () => {
    runs = await two.during(async () => {
      const ticking = one.handlers.toggleItem({ project: PROJECT, id: 'team-test:docs', checked: true }, {});
      await one.end();
      await ticking;
    });
  });
  assert.deepEqual([ended, runs.skill], [{}, 1]);
  assert.deepEqual([one.events, two.events], [0, 1]);
  assert.equal(usersOf(base.options), 0, 'the ended one watches nothing');
});

test('an instance that ended no longer follows an invalid team-plugins.json, also when it was asked before', async (t) => {
  const { base } = await localClone(t);
  const text = fs.readFileSync(base.options.configFile, 'utf8');
  const options = { ...base.options, configCheckMs: 10 };
  const [asked, asking] = [await openProject(t, options), await openProject(t, options, { name: 'other' })];
  fs.writeFileSync(base.options.configFile, '[');
  assert.ok((await asked.handlers.getState({}, {})).configError);
  await asked.end();
  const answer = asking.handlers.getState({}, {});
  await asking.end();
  assert.ok((await answer).configError);
  fs.writeFileSync(base.options.configFile, text);
  await pause(100);
  assert.deepEqual([asked.events, asking.events], [0, 0]);
});

test('an instance that ended registers nothing more: a message of a team agent fails instead of going without its rules', async (t) => {
  const { base } = await localClone(t);
  const host = await openProject(t, base.options);
  await host.end();
  await assert.rejects(() => host.message('reviewer'), /team agent reviewer can't be applied: this project was loaded again/);
  await host.message('build');
  assert.equal(host.transforms.agent.length, 1);
});

// ---- skills that the model isn't offered --------------------------------------------------------------------------------

const hiding = (value) => `---\nname: code-review\ndescription: d\n${value ? `disable-model-invocation: ${value}\n` : ''}---\nText\n`;

test('a skill with disable-model-invocation is given as one that the model is not offered', async (t) => {
  const m = await makeManager(t, { [SKILL]: hiding('true') });
  const host = await openProject(t, m.options);
  const given = (name) => host.has.skill.get(name);
  assert.equal(given('code-review').autoinvoke, false);
  assert.equal(given('code-review').description, 'd');
  assert.ok(!('autoinvoke' in given('security-check')));
  m.push({ [SKILL]: hiding('') });
  await host.sync();
  assert.ok(!('autoinvoke' in given('code-review')));
});

test('a local clone: an edit of disable-model-invocation alone reloads the skills', async (t) => {
  const { base, mine } = await localClone(t);
  writeFile(mine, SKILL, hiding('false'));
  const host = await openProject(t, base.options);
  for (const [value, expected] of [['true', false], ['', undefined]]) {
    writeFile(mine, SKILL, hiding(value));
    assert.deepEqual(await host.during(() => host.check()), { skill: 1 });
    assert.equal(host.has.skill.get('code-review').autoinvoke, expected);
  }
});
