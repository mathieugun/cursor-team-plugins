'use strict';

// setup.json, the presets and choices of every project: a start with a damaged file still shows the view, the commands and
// why; a repaired file is read; a lock left behind doesn't stop a window; edits are saved while a sync holds the queue and
// don't refuse each other; a rename in marketplace.json is followed and not saved, and its old name is refused.

const fs = require('fs');
const net = require('net');
const path = require('path');

const EXTENSION = 'mathieugun.cursor-team-plugins';

module.exports = {
  // the damaged file must be there before the extension starts
  launch: 'own',

  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    const storage = path.join(ctx.root, 'ud', 'User', 'globalStorage', EXTENSION);
    fs.mkdirSync(storage, { recursive: true });
    fs.writeFileSync(path.join(storage, 'setup.json'), '{');
    return { settings: { 'teamPlugins.repositories': [url], 'teamPlugins.enabled': ['team-test:docs'] }, data: { url } };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const file = path.join(hook.storage, 'setup.json');
    const review = 'team-test:review';
    const skill = (name) => `${review}/skills/${name}`;
    const rule = `${review}/rules/style.mdc`;
    const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const choices = () => Object.values(stored().projects)[0] || { enabled: [], excluded: [] };
    const errors = () => t.messages('showErrorMessage').map((c) => c.message);

    t.step('a damaged setup: the view, the log and the commands are there and say why');
    await t.waitFor(() => t.find(`plugin:${review}`), 'the catalog', 60000);
    await t.idle();
    assert.equal(errors().length, 1, JSON.stringify(errors()));
    assert.ok(errors()[0].includes('cannot read your personal setup') && errors()[0].includes(file), errors()[0]);
    assert.match(hook.viewMessage(), /Your personal setup can't be read/);
    assert.match(hook.status().text, /warning/);
    assert.deepEqual(hook.registrations(), {});
    assert.equal(fs.readFileSync(file, 'utf8'), '{', 'a damaged file is not replaced');
    await hook.check(`plugin:${review}`, true);
    assert.equal(fs.readFileSync(file, 'utf8'), '{');

    t.step('the repaired file is read without a reload');
    const setup = { defaultId: 'default', presets: [{ id: 'default', name: 'Default', enabled: [review], excluded: [] }], projects: {} };
    fs.writeFileSync(file, JSON.stringify(setup));
    await t.waitFor(() => hook.registrations()[review], 'review registered');
    await t.idle();
    assert.equal(hook.viewMessage(), undefined);
    assert.doesNotMatch(hook.status().text, /warning/);

    t.step('a lock left behind by a window that closed does not stop a new one');
    fs.writeFileSync(`${file}.lock`, `${process.pid} ${new Date().toISOString()}`);
    try {
      await hook.newWindow();
      assert.ok(hook.registrations()[review]);
    } finally {
      fs.rmSync(`${file}.lock`);
    }
    await t.idle();

    t.step('ticks are saved while a sync holds the queue');
    hook.clearCalls();
    const sockets = new Set();
    const silent = net.createServer((socket) => sockets.add(socket.on('error', () => {})));
    await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const syncing = () => hook.states().some((s) => s.syncing);
    const edits = [];
    try {
      const slow = `http://127.0.0.1:${silent.address().port}/slow.git`;
      const config = vscode.workspace.getConfiguration('teamPlugins');
      await config.update('repositories', [data.url, slow], vscode.ConfigurationTarget.Global);
      await t.waitFor(() => syncing() && sockets.size > 0, 'the silent server to be asked');
      const off = [skill('security-check'), skill('code-review'), rule];
      edits.push(...off.map((id) => hook.check(`item:${id}`, false)));
      await t.waitFor(() => choices().excluded.length === 3, 'the ticks in setup.json');
      assert.ok(syncing(), 'the sync ended before the ticks were saved');
      assert.deepEqual(choices().excluded, [...off].sort());
      assert.equal(t.find(`item:${rule}`).checked, false, 'the view shows the tick at once');

      t.step('customizations removed one right after the other are all removed');
      const remove = (key) => vscode.commands.executeCommand('teamPlugins.removeCustomization', { key });
      edits.push(remove(off[0]), remove(off[1]));
      await t.waitFor(() => choices().excluded.length === 1, 'the removals in setup.json');
      assert.ok(syncing(), 'the sync ended before the removals were saved');
      assert.deepEqual(choices().excluded, [rule]);
      await config.update('repositories', [data.url], vscode.ConfigurationTarget.Global);
    } finally {
      silent.close();
      for (const socket of sockets) {
        socket.destroy();
      }
    }
    await Promise.all(edits);
    await t.idle();
    assert.ok(!errors().some((m) => /setup changed/.test(m)), JSON.stringify(errors()));
    assert.ok(!fs.existsSync(path.join(hook.registrations()[review], 'rules', 'style.mdc')));
    assert.ok(fs.existsSync(path.join(hook.registrations()[review], 'skills', 'code-review', 'SKILL.md')));

    t.step('a rename is followed, not saved: discarded, the plugin is still on');
    const market = path.join(t.cloneDir(), '.cursor-plugin', 'marketplace.json');
    const marketText = fs.readFileSync(market, 'utf8');
    const latest = stored();
    latest.presets[0].enabled.push('team-test:docs');
    fs.writeFileSync(file, JSON.stringify(latest));
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered');
    await t.idle();
    const answer = (name) => hook.respond((c) => (c.kind === 'showInputBox' ? name : undefined));
    answer('guides');
    await vscode.commands.executeCommand('teamPlugins.rename', { kind: 'plugin', key: 'team-test:docs' });
    await t.waitFor(() => hook.registrations()['team-test:guides'], 'the renamed plugin registered');
    await t.idle();
    assert.deepEqual(stored().presets, latest.presets);

    t.step('the old name is not given to something else');
    hook.clearCalls();
    answer('docs');
    await vscode.commands.executeCommand('teamPlugins.newPlugin', { kind: 'repo', key: path.basename(t.cloneDir()) });
    assert.deepEqual(errors(), ['Team plugins: docs is the old name of guides, and saved ticks still use it: choose another name']);
    fs.renameSync(path.join(t.cloneDir(), 'guides'), path.join(t.cloneDir(), 'docs'));
    const manifest = path.join(t.cloneDir(), 'docs', '.cursor-plugin', 'plugin.json');
    fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace('"guides"', '"docs"'));
    fs.writeFileSync(market, marketText);
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered again');
    await t.idle();
  },
};
