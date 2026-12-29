'use strict';

// setup.json, the presets and choices of every project: a start that can't take a window slot, or with a damaged file, still shows the view, the commands and
// why; a repaired file is read; a lock left behind doesn't stop a window; edits are saved while a sync holds the queue and
// don't refuse each other, preset edits included, also before a new window's first apply; a rename in marketplace.json is followed and not saved, and its old name is refused.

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
    fs.writeFileSync(path.join(storage, 'window-copies'), 'a file where the slots go');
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

    t.step('no window slot: the view, the log and the commands are there and say why, and it is tried again');
    await t.waitFor(() => t.find(`plugin:${review}`), 'the catalog', 60000);
    assert.equal(errors().length, 1, JSON.stringify(errors()));
    assert.match(errors()[0], /cannot prepare the plugin copies of this window/);
    assert.match(hook.viewMessage(), /This window's plugin copies can't be prepared/);
    assert.deepEqual(hook.registrations(), {});
    hook.clearCalls();
    fs.rmSync(path.join(hook.storage, 'window-copies'));

    t.step('a damaged setup: the view, the log and the commands are there and say why');
    await t.waitFor(() => /personal setup/.test(hook.viewMessage() || ''), 'the slot to be taken', 60000);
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

      t.step('presets are created, edited and used while a sync holds the queue');
      const guide = 'team-test:docs/skills/write-readme';
      const preset = (name) => stored().presets.find((p) => p.name === name);
      const manage = (respond) => {
        hook.respond(respond);
        edits.push(vscode.commands.executeCommand('teamPlugins.usePersonalPreset'));
      };
      const pick = (name, action) => (c) => c.kind !== 'showQuickPick' ? undefined : [action, name].find((l) => c.items.includes(l));
      manage((c, args) => {
        if (c.kind === 'showQuickPick') {
          return c.canPickMany ? args[0].filter((item) => item.id === guide) : 'New preset…';
        }
        return c.kind === 'showInputBox' ? 'Writing' : undefined;
      });
      await t.waitFor(() => preset('Writing'), 'the new preset in setup.json');
      assert.deepEqual(preset('Writing').enabled, [guide]);
      manage((c, args) => {
        if (c.kind === 'showQuickPick' && c.canPickMany) {
          return args[0].filter((item) => item.id === guide || item.id === skill('code-review'));
        }
        return c.modal ? 'Save' : pick('Writing', 'Edit…')(c);
      });
      await t.waitFor(() => preset('Writing').enabled.length === 2, 'the edited preset in setup.json');
      manage(pick('Writing', 'Use in this project'));
      await t.waitFor(() => choices().presetId === preset('Writing').id, 'the switch in setup.json');
      assert.ok(syncing(), 'the sync ended before the presets were saved');
      manage((c) => c.kind === 'showQuickPick' && c.items.includes('Use default') ? 'Use default' : c.modal ? 'Use' : undefined);
      await t.waitFor(() => !choices().presetId, 'the default again in setup.json');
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

    t.step('a window whose first sync has not ended: the presets show the catalog on disk and can be used');
    const waiting = new Set();
    const stuck = net.createServer((socket) => waiting.add(socket.on('error', () => {})));
    await new Promise((resolve) => stuck.listen(0, '127.0.0.1', resolve));
    const git = async (...args) => {
      const r = await t.git(args, t.cloneDir());
      assert.equal(r.code, 0, r.stderr);
    };
    const silentUrl = `url.http://127.0.0.1:${stuck.address().port}/.insteadOf`;
    const startup = [];
    const market = path.join(t.cloneDir(), '.cursor-plugin', 'marketplace.json');
    const marketText = fs.readFileSync(market, 'utf8');
    try {
      // the clone is there, and its server doesn't answer
      await git('config', silentUrl, data.url);
      startup.push(hook.startupSync());
      await t.waitFor(() => waiting.size > 0, 'the silent server to be asked');
      assert.equal(t.find(`plugin:${review}`), undefined, 'an apply has read the catalog already');
      let rows;
      hook.respond((c, args) => {
        if (c.kind === 'showQuickPick' && c.items.includes('My presets')) {
          rows = args[0];
          return 'Writing';
        }
        return c.kind === 'showQuickPick' ? 'Use in this project' : undefined;
      });
      startup.push(vscode.commands.executeCommand('teamPlugins.usePersonalPreset'));
      const writing = stored().presets.find((p) => p.name === 'Writing');
      await t.waitFor(() => choices().presetId === writing.id, 'the switch in setup.json');
      assert.match(rows.find((row) => row.label === 'Writing').detail, /^2 items · /);
      assert.equal(t.find(`plugin:${review}`), undefined, 'the first sync ended before the switch');

      t.step('before the first apply, a repository rename still prompts for the servers of the old preset');
      const names = path.join(hook.storage, 'repo-names.json');
      const remembered = fs.readFileSync(names, 'utf8');
      const renamed = { ...JSON.parse(marketText), name: 'renamed', teamPresets: { obsolete: { enable: ['docs'] } } };
      fs.writeFileSync(market, JSON.stringify(renamed));
      hook.clearCalls();
      hook.respond((c) => c.kind === 'showQuickPick' ? 'Use default' : undefined);
      startup.push(vscode.commands.executeCommand('teamPlugins.usePersonalPreset'));
      const modal = (button) => t.messages('showWarningMessage').find((c) => c.modal && c.buttons.includes(button));
      await t.waitFor(() => modal('Use') || !choices().presetId, 'review before switching back to Default');
      assert.match(modal('Use')?.detail || '', /renamed:review\/mcp\/lint/);
      assert.equal(choices().presetId, writing.id, 'cancelling keeps Writing');
      assert.equal(fs.readFileSync(names, 'utf8'), remembered, 'a preview does not record a rename');

      t.step('the palette previews team edits before the first apply and writes after the sync');
      hook.respond((c) => {
        if (c.kind === 'showQuickPick') {
          return 'New preset…';
        }
        return c.kind === 'showInputBox' ? 'writing' : c.modal ? 'Save team preset' : undefined;
      });
      startup.push(vscode.commands.executeCommand('teamPlugins.savePreset'));
      await t.waitFor(() => modal('Save team preset'), 'save preview');
      assert.match(modal('Save team preset').message, /in renamed/);
      assert.match(modal('Save team preset').detail, /docs\/skills\/write-readme/);
      hook.respond((c) => c.kind === 'showQuickPick' ? 'obsolete' : c.modal ? 'Remove' : undefined);
      startup.push(vscode.commands.executeCommand('teamPlugins.removePreset'));
      await t.waitFor(() => modal('Remove'), 'removal confirmation');
      assert.match(modal('Remove').message, /obsolete from renamed/);
      assert.ok(syncing());
      assert.deepEqual(JSON.parse(fs.readFileSync(market, 'utf8')), renamed);
    } finally {
      stuck.close();
      for (const socket of waiting) {
        socket.destroy();
      }
    }
    await Promise.all(startup);
    await git('config', '--unset', silentUrl);
    const authored = JSON.parse(fs.readFileSync(market, 'utf8')).teamPresets;
    assert.deepEqual(Object.keys(authored), ['writing'], JSON.stringify(t.messages()));
    assert.deepEqual(authored.writing.enable.sort(), ['docs/skills/write-readme', 'review/skills/code-review']);
    fs.writeFileSync(market, marketText);
    await t.waitFor(() => t.find(`plugin:${review}`), 'the original repository name');
    hook.respond((c) => c.kind === 'showQuickPick' ? 'Use default' : c.modal ? 'Use' : undefined);
    await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
    await t.idle();
    assert.ok(hook.registrations()[review]);

    t.step('a rename is followed, not saved: discarded, the plugin is still on');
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
