'use strict';

// The team skills that the plugin's entry point gives to OpenCode (request 109), with a fake of its editor that does as
// OpenCode 2.7.0: it lists the user's skills too, and one that is added takes the place of another with its ID.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { writeFile } = require('./helpers');
const { PROJECT_DIR, loadAll, makeBase, makeManager, openPlugin } = require('./opencode-helpers');

const skill = (name, more = '') => `---\n${name ? `name: ${name}\n` : ''}description: d\n${more}---\nTEAM TEXT\n`;
const ID = 'team-test:review/skills';

// The plugin in a session whose user has the skills `own`, as { id, name }. given(): what OpenCode has of the team, by ID.
async function session(t, m, own = []) {
  let listed = new Map();
  let run = null;
  const editor = {
    list: () => [...listed.values()],
    add: (one) => {
      assert.ok(one.name, 'OpenCode refuses a skill without a label');
      listed.set(one.id, one);
    },
  };
  const reload = async () => {
    listed = new Map(own.map((one) => [one.id, one]));
    run(editor);
  };
  const rpc = {};
  const handle = await openPlugin({
    location: { directory: PROJECT_DIR },
    skill: { transform: async (fn) => { run = fn; await reload(); }, reload },
    rpc: { register: async (_contract, handlers) => {
      Object.assign(rpc, handlers);
      return { dispose: () => {}, events: { emit: async () => {} } };
    } },
  }, { ...m.options, env: { ...process.env, XDG_CONFIG_HOME: path.join(m.options.home, '.config') }, managedDir: path.join(m.root, 'managed') });
  t.after(() => handle.dispose());
  const instance = [...globalThis[Symbol.for('opencode.teamPlugins.instances')]].at(-1);
  const given = () => Object.fromEntries([...listed.values()].filter((one) => one.content).map(({ id, name, autoinvoke }) => [id, [name, autoinvoke]]));
  const rows = async () => (await rpc.getState({})).plugins.flatMap((p) => p.items).filter((i) => i.kind === 'skill');
  const active = async () => (await rpc.getState({})).setup.active.groups.flatMap((g) => g.items).map((i) => i.name);
  return { handle, check: () => instance.check(), given, rows, active, listed: () => listed };
}

test('a skill has its folder as ID, its name as label, and never takes the place of the user\'s', async (t) => {
  const m = await makeManager(t, {
    'review/skills/quick-review/SKILL.md': skill('Quick review'),
    'review/skills/labelled/SKILL.md': skill('labelled'),
    'review/skills/nested/SKILL.md': skill('Of the team'),
    'review/skills/report/SKILL.md': skill('My report'),
    'review/skills/unnamed/SKILL.md': skill('', 'metadata:\n  opencode/autoinvoke: false\n'),
  });
  writeFile(m.options.home, '.config/opencode/skills/group/nested/SKILL.md', skill('Mine'));
  const s = await session(t, m, [{ id: 'report', name: 'Report' }, { id: 'nested', name: 'Mine' }, { id: 'other', name: 'labelled' }]);
  assert.deepEqual(s.given(), {
    'code-review': ['code-review', undefined],
    'security-check': ['security-check', undefined],
    'quick-review': ['Quick review', undefined],
    labelled: ['labelled', undefined], // the user's `other` only has it as its label
    unnamed: ['unnamed', false],
  });
  assert.equal(s.listed().get('nested').name, 'Mine');
  const rows = new Map((await s.rows()).map((row) => [row.id, row]));
  const shown = (name) => [rows.get(`${ID}/${name}`).name, rows.get(`${ID}/${name}`).loaded, rows.get(`${ID}/${name}`).collision?.winner];
  assert.deepEqual(shown('quick-review'), ['quick-review (Quick review)', true, undefined]);
  assert.deepEqual(shown('nested'), ['nested (Of the team)', false, 'personal/project OpenCode item']);
  assert.deepEqual(shown('report'), ['report (My report)', false, 'OpenCode built-in']);
  assert.deepEqual(rows.get(`${ID}/quick-review`).warnings, [], 'two names are right in OpenCode');

  assert.ok((await s.active()).includes('quick-review (Quick review)'));

  m.push({ 'review/skills/quick-review/SKILL.md': skill('Fast review') });
  await m.mgr.syncNow();
  await s.handle.reload();
  assert.equal(s.given()['quick-review'][0], 'Fast review');
});

test('a new label alone in a local clone is loaded', async (t) => {
  const base = makeBase(t);
  const clone = base.clone();
  const file = path.join(clone, 'review/skills/code-review/SKILL.md');
  base.write({ localRepositories: [clone] });
  const mgr = base.manager();
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const s = await session(t, { root: base.root, options: base.options, mgr });
  assert.equal(s.given()['code-review'][0], 'code-review');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^name: .*$/m, 'name: Another label'));
  await s.check();
  assert.equal(s.given()['code-review'][0], 'Another label');
});

test('two skills of one folder name in a plugin: the first is loaded, and the second names it', async (t) => {
  const m = await makeManager(t, {
    'review/.cursor-plugin/plugin.json': JSON.stringify({ name: 'review', skills: ['./a', './b', '.'] }),
    'review/a/same/SKILL.md': skill('One'),
    'review/b/same/SKILL.md': skill('Two'),
    'review/SKILL.md': skill('The root'),
  });
  const s = await session(t, m);
  assert.deepEqual(s.given(), { same: ['One', undefined], review: ['The root', undefined] });
  const rows = new Map((await s.rows()).map((row) => [row.id, row]));
  assert.equal(rows.get(`${ID}/b/same`).collision.winner, `${ID}/a/same`);
  assert.equal(rows.get(`${ID}/SKILL.md`).name, 'review (The root)');
});

test('the list that an earlier version published gives the new ID, also while its repository can\'t be read', async (t) => {
  const m = await makeManager(t, {
    'review/.cursor-plugin/plugin.json': JSON.stringify({ name: 'review', skills: ['./skills', '.'] }),
    'review/skills/quick-review/SKILL.md': skill('Quick review'),
    'review/SKILL.md': skill('The root'),
  });
  const file = m.mgr.paths.resolvedFile;
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  list.items.find((i) => i.name === 'quick-review').openCodeName = 'Quick review';
  fs.writeFileSync(file, JSON.stringify(list));
  assert.ok(loadAll(m.mgr, m.root).active.skills.some((i) => i.openCodeName === 'quick-review' && i.label === 'Quick review'));
  fs.rmSync(path.join(m.clone, '.git', 'HEAD'));
  fs.writeFileSync(path.join(m.clone, 'review/skills/quick-review/SKILL.md'), skill('Not published'));
  const rows = (await m.mgr.getState()).plugins.flatMap((p) => p.items);
  const nameOf = (name) => rows.find((i) => i.id === `${ID}/${name}`).name;
  assert.deepEqual([nameOf('skills/quick-review'), nameOf('SKILL.md')], ['quick-review (Quick review)', 'review (The root)']);
});
