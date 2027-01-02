'use strict';

// Pausing (request 60): a teammate's push changes code that runs (MCP servers, hooks, scripts). Sync now installs it, but no
// changed code reaches the registered copy until the user ticks its row: a changed server or hook group is off, a changed
// script keeps its old version while the hooks, servers and skills beside it stay on. Rows, copy, notification, Show
// changes (the files of each diff), ticking a plugin (still paused), one tick per row, a team preset, a switch of personal preset.

const fs = require('fs');
const path = require('path');
const { commitAll, git, makePlugin, writeFile } = require('../helpers');
const { readHooks } = require('../../lib/hooks');

const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];
const HOOKS = JSON.stringify({ version: 1, hooks: { sessionEnd: [{ command: 'echo fixture hook' }] } });
const servers = (alpha) =>
  JSON.stringify({
    mcpServers: {
      alpha: { url: `http://127.0.0.1:9/alpha-${alpha}` },
      beta: { url: 'http://127.0.0.1:9/beta' },
      old: { url: 'http://127.0.0.1:9/old' },
    },
  });
const gamma = (v) => JSON.stringify({ mcpServers: { gamma: { url: `http://127.0.0.1:9/gamma-${v}` }, epsilon: { url: `http://127.0.0.1:9/epsilon-${v}` } } });
// a server that writes its version to a file when Cursor starts it
const probe = (marker, v) => JSON.stringify({ mcpServers: { probe: {
  command: 'node', args: ['-e', "require('fs').appendFileSync(process.argv[1], process.argv[2] + ' ')", marker, v],
} } });
const declared = (v) => JSON.stringify({ name: 'decl', mcpServers: { delta: { url: `http://127.0.0.1:9/delta-${v}` } } });

module.exports = {
  timeoutSec: 240,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'seed');
    const bare = path.join(ctx.repos, 'team.git');
    const marker = path.join(ctx.repos, 'started.txt');
    writeFile(seed, '.cursor-plugin/marketplace.json', JSON.stringify({
      name: 'acme',
      plugins: ['full', 'part', 'text', 'decl', 'run', 'calm'].map((name) => ({ name, source: `./${name}` })),
      teamPresets: { more: { description: 'More tools', enable: ['part/mcp/epsilon', 'calm/hooks'] } },
    }));
    makePlugin(seed, 'full', { skills: ['check'], rules: ['style.mdc'], extra: {
      'hooks/hooks.json': HOOKS,
      'scripts/tool.py': '# shared script v1\n',
      'skills/check/scripts/check.py': '# skill script v1\n',
      'mcp.json': servers(1),
    } });
    makePlugin(seed, 'part', { skills: ['one', 'two'], extra: { 'mcp.json': gamma(1) } });
    makePlugin(seed, 'calm', { skills: ['rest'], extra: { 'hooks/hooks.json': HOOKS } });
    makePlugin(seed, 'text', { skills: ['read'], rules: ['notes.mdc'] });
    makePlugin(seed, 'decl', { rules: ['d.mdc'], manifest: false, extra: { '.cursor-plugin/plugin.json': declared(1) } });
    makePlugin(seed, 'run', { extra: { 'mcp.json': probe(marker, 'v1'), 'hooks/hooks.json': HOOKS.replace('fixture', 'own') } });
    git(['init', '-q', '-b', 'main'], seed);
    commitAll(seed, 'Initial plugins');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    return {
      settings: {
        'teamPlugins.repositories': [ctx.url(bare)],
        'teamPlugins.enabled': ['acme:full', 'acme:text', 'acme:decl', 'acme:run', 'acme:part/skills/one'],
      },
      data: { bare, marker, work: path.join(ctx.repos, 'work') },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((tab) => tab.label);
    const must = async (promise, what) => {
      const r = await promise;
      assert.equal(r.code, 0, `${what}: ${r.stderr}`);
      return r;
    };
    const FULL = 'acme:full';
    const TOOL = `${FULL}/script/scripts/tool.py`;
    const CHECK = `${FULL}/script/skills/check/scripts/check.py`;
    // the rows their files always have
    const TOOL_ROW = `file:${FULL}:scripts%2Ftool.py`;
    const CHECK_ROW = `file:${FULL}/skills/check:scripts%2Fcheck.py`;
    const PAUSED_COLOR = 'teamPlugins.pausedItemForeground';
    const row = (id) => t.find(`item:${FULL}/${id}`);
    const read = (file) => fs.readFileSync(path.join(hook.registrations()[FULL], file), 'utf8').replace(/\r\n/g, '\n');
    const pausedIds = (key) => hook.paused(key).map((p) => p.id).sort();

    t.step('wait for the plugins; nothing is paused at the start');
    const copy = await t.waitFor(() => hook.registrations()[FULL], 'full registered', 60000);
    await t.idle();
    const key = hook.states()[0].key;
    assert.deepEqual(hook.paused(key), []);
    assert.ok(fs.existsSync(hook.recordFile(key)), 'the baseline record is missing');
    assert.equal(read('scripts/tool.py'), '# shared script v1\n');
    const started = () => (fs.existsSync(data.marker) ? fs.readFileSync(data.marker, 'utf8') : '');
    await t.waitFor(() => started().includes('v1'), 'Cursor to start the probe server', 60000);
    const enabledList = () => JSON.stringify(hook.setup());


    t.step('Alice changes servers, a hook script, a skill script, a declared server and adds the first hook of a text plugin');
    const { work } = data;
    await must(t.git(['clone', data.bare, work]), 'clone');
    writeFile(work, 'full/mcp.json', JSON.stringify({
      mcpServers: { alpha: { url: 'http://127.0.0.1:9/alpha-2' }, beta: { url: 'http://127.0.0.1:9/beta' }, extra: { url: 'http://127.0.0.1:9/extra' } },
    }));
    writeFile(work, 'full/scripts/tool.py', '# shared script v2\n');
    writeFile(work, 'full/skills/check/scripts/check.py', '# skill script v2\n');
    writeFile(work, 'full/rules/style.mdc', '---\ndescription: Rule style.mdc\n---\nnew text\n');
    writeFile(work, 'part/mcp.json', gamma(2));
    writeFile(work, 'decl/.cursor-plugin/plugin.json', declared(2));
    writeFile(work, 'text/hooks/hooks.json', HOOKS.replace('fixture hook', 'text hook')); // another command: keys are content only
    writeFile(work, 'run/mcp.json', probe(data.marker, 'v2'));
    writeFile(work, 'run/hooks/hooks.json', HOOKS.replace('fixture', 'changed')); // nothing else pauses this hook group
    await must(t.git(['add', '-A'], work), 'add');
    await must(t.git([...ALICE, 'commit', '-m', 'Change code'], work), 'commit');
    await must(t.git(['push', 'origin', 'HEAD'], work), 'push');

    t.step('Sync now installs it and pauses what runs the changed code');
    await vscode.commands.executeCommand('teamPlugins.openView');
    assert.equal(hook.viewVisible(), true);
    assert.deepEqual(hook.logLines().filter((l) => /left the Team Plugins view blank/.test(l)), []);
    await t.idle();
    const rowIds = () => {
      const ids = [];
      const walk = (nodes) => nodes.forEach((n) => { ids.push(n.id); walk(n.children); });
      walk(hook.tree());
      return ids.filter((id) => id.startsWith('file:') || id.startsWith('folder:'));
    };
    const filesBefore = rowIds();
    assert.ok(filesBefore.includes(TOOL_ROW) && filesBefore.includes(CHECK_ROW), JSON.stringify(filesBefore));
    hook.clearCalls();
    hook.respond((c) => (/paused until you review them/.test(c.message || '') ? 'Show' : undefined));
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.idle();
    assert.deepEqual(pausedIds(key), [
      'acme:decl',
      'acme:full/mcp/alpha',
      'acme:full/mcp/extra',
      TOOL,
      CHECK,
      'acme:run/hooks',
      'acme:run/mcp/probe',
      'acme:text/hooks',
    ]);
    // checked here: Collapse All below clears the selection
    await t.waitFor(() => hook.selection().join() === `item:${FULL}/mcp/alpha`, 'Show to select the paused server');
    const alpha = row('mcp/alpha');
    assert.equal(alpha.checked, false);
    assert.ok(alpha.description.startsWith('Paused: changed by update · MCP server'), alpha.description);
    assert.equal(alpha.icon, 'debug-pause');
    assert.equal(alpha.contextValue, 'child.convertible.paused');
    assert.ok(row('mcp/extra').description.startsWith('Paused: added by update · MCP server'), row('mcp/extra').description);
    assert.equal(t.find('item:acme:text/hooks').contextValue, 'hooks.paused');
    const tool = t.find(TOOL_ROW);
    assert.equal(tool.label, 'tool.py');
    assert.equal(tool.description, 'Paused: changed by update');
    assert.equal(tool.checked, false);
    assert.equal(tool.icon, 'debug-pause');
    assert.equal(tool.contextValue, 'script.paused');
    assert.equal(t.find(CHECK_ROW).description, 'Paused: changed by update · updated');
    assert.deepEqual(rowIds(), filesBefore, 'a pause adds no row');
    // the colour of a pause wins over the one of an update, also on what holds a paused script
    for (const id of [TOOL_ROW, CHECK_ROW, `folder:${FULL}:scripts`, `item:${FULL}/skills/check`, `item:${FULL}/mcp/alpha`, 'plugin:acme:decl']) {
      assert.equal(hook.rowColor(id), PAUSED_COLOR, id);
    }
    assert.equal(hook.rowColor(`item:${FULL}/rules/style.mdc`), 'teamPlugins.updatedItemForeground');
    assert.equal(hook.rowColor(`item:${FULL}/hooks`), null);
    for (const id of ['hooks', 'mcp/beta', 'skills/check']) {
      assert.equal(row(id).checked, true, `${id} stays on when only a script changed`);
    }
    assert.equal(row('rules/style.mdc').checked, true, 'a text edit pauses nothing');
    assert.equal(t.find('item:acme:part/mcp/gamma').contextValue, 'child.convertible', 'an item that is off is never paused');
    assert.equal(t.find(`plugin:${FULL}`).checked, true);
    assert.ok(t.find(`plugin:${FULL}`).description.includes('4 paused'), t.find(`plugin:${FULL}`).description);
    const decl = t.find('plugin:acme:decl');
    assert.equal(decl.checked, false);
    assert.equal(decl.contextValue, 'plugin.paused');
    assert.ok(hook.status().tooltip.includes('Paused until you review them: 8'), hook.status().tooltip);

    t.step('the view opened itself at the paused and updated rows; what the user closes stays closed');
    const above = [`plugin:${FULL}`, `folder:${FULL}:scripts`, `item:${FULL}/skills/check`, `folder:${FULL}/skills/check:scripts`, 'plugin:acme:run', 'plugin:acme:text'];
    const toggles = (sign) => hook.toggles().filter((x) => x.startsWith(sign)).map((x) => x.slice(1));
    assert.deepEqual(toggles('-'), []);
    // the repository starts closed: opening it draws the rows below already open
    const repository = hook.tree().find((n) => n.children.some((c) => c.id === `plugin:${FULL}`)).id;
    await t.waitFor(() => toggles('+').includes(repository), 'the rows that changed to open');
    await t.idle();
    // a row first drawn after the update is drawn open, without an event: only an open row can close
    await vscode.commands.executeCommand('workbench.actions.treeView.teamPlugins.plugins.collapseAll');
    await t.waitFor(() => above.every((id) => toggles('-').includes(id)), 'the open rows to close');
    assert.ok(!toggles('-').includes('plugin:acme:calm'), 'nothing changed there');
    const before = toggles('+');
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.idle();
    assert.deepEqual(toggles('+'), before);

    t.step('the registered copy holds no changed code: old scripts, the hooks and the unchanged server still there');
    assert.equal(hook.registrations()[FULL], copy);
    assert.equal(read('scripts/tool.py'), '# shared script v1\n');
    assert.equal(read('skills/check/scripts/check.py'), '# skill script v1\n');
    const mcp = read('mcp.json');
    assert.ok(mcp.includes('beta') && !mcp.includes('alpha') && !mcp.includes('extra'), mcp);
    assert.deepEqual(readHooks(copy).events, ['sessionEnd']);
    assert.match(read('rules/style.mdc'), /new text/);
    assert.equal(hook.registrations()['acme:decl'], undefined, 'a plugin paused as a whole is not registered');

    t.step('the notification names them and Show reveals the first one');
    const message = t.messages('showInformationMessage').find((c) => /items are paused until you review them/.test(c.message));
    assert.ok(message, JSON.stringify(t.messages()));
    assert.ok(message.buttons.includes('Show'), JSON.stringify(message.buttons));
    assert.ok(/MCP server alpha/.test(message.message), message.message);
    await t.waitFor(() => hook.reveals().length > 0, 'Show to reveal a paused row');
    assert.equal(hook.reveals()[0], `item:${FULL}/mcp/alpha`); // the first of the paused ones

    t.step('Show changes: the version since the accepted one, and the added one');
    await vscode.commands.executeCommand('teamPlugins.showChanges', { kind: 'mcp', key: 'acme:full/mcp/alpha' });
    await t.waitFor(() => tabs().some((l) => l.startsWith('alpha: since the version you accepted')), `the alpha diff (tabs: ${JSON.stringify(tabs())})`);
    await vscode.commands.executeCommand('teamPlugins.showChanges', { kind: 'mcp', key: 'acme:full/mcp/extra' });
    await t.waitFor(() => tabs().some((l) => l.startsWith('extra: added by update')), 'the extra diff');
    await vscode.commands.executeCommand('teamPlugins.showChanges', { kind: 'script', key: TOOL });
    await t.waitFor(() => tabs().some((l) => l.startsWith('tool.py: since the version you accepted')), 'the script diff');
    // each diff holds its own row's change and nothing else
    const inputs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) => /since the version|added by update/.test(tab.label));
    assert.equal(inputs.length, 1, 'a preview tab holds the last diff');
    const text = async (uri) => (await vscode.workspace.openTextDocument(uri)).getText().replace(/\r\n/g, '\n');
    assert.equal(await text(inputs[0].input.original), '# shared script v1\n');
    assert.equal(await text(inputs[0].input.modified), '# shared script v2\n');
    await vscode.commands.executeCommand('teamPlugins.showChanges', { kind: 'file', key: CHECK, item: `${FULL}/skills/check`, rel: 'scripts/check.py' });
    await t.waitFor(() => tabs().some((l) => l.startsWith('check.py: since the version you accepted')), 'the skill script diff');
    await t.waitFor(() => t.find(CHECK_ROW).description === 'Paused: changed by update', 'the script to be seen, and still paused');
    assert.equal(hook.paused(key).length, 8, 'Show changes accepts nothing');

    t.step('a skill whose script is paused is not renamed: the new path would escape the pause');
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.rename', { kind: 'skill', key: `${FULL}/skills/check` });
    const refused = t.messages('showErrorMessage').map((c) => c.message);
    assert.deepEqual(refused, [
      "Team plugins: script check.py has a version you haven't accepted. Tick it (its plugin or skill first, if that is off) before renaming check.",
    ]);

    t.step('ticking the plugin does not accept what is on and paused');
    await hook.check(`plugin:${FULL}`, true);
    await t.idle();
    assert.equal(hook.paused(key).length, 8);
    assert.equal(read('scripts/tool.py'), '# shared script v1\n');

    t.step('a preset without the plugin, then the first one again: the paused scripts still have their accepted version');
    await vscode.commands.executeCommand('teamPlugins.resetProjectCustomizations'); // the tick above
    await t.idle();
    const original = hook.setup().preset;
    await hook.usePreset('Without', { enabled: [], excluded: [] });
    await t.idle();
    assert.equal(hook.registrations()[FULL], undefined);
    await hook.usePreset(original.name, { enabled: original.enabled, excluded: original.excluded });
    await t.waitFor(() => hook.registrations()[FULL], 'full registered again');
    await t.idle();
    assert.equal(hook.paused(key).length, 8);
    assert.equal(read('scripts/tool.py'), '# shared script v1\n');
    assert.equal(read('skills/check/scripts/check.py'), '# skill script v1\n');

    t.step('a project without a copy gets the accepted version too');
    const holder = path.dirname(hook.registrations()[FULL]);
    await hook.usePreset('Without', { enabled: [], excluded: [] });
    await t.idle();
    fs.rmSync(holder, { recursive: true });
    await hook.usePreset(original.name, { enabled: original.enabled, excluded: original.excluded });
    await t.waitFor(() => hook.registrations()[FULL], 'full registered from a new copy');
    await t.idle();
    assert.equal(path.dirname(hook.registrations()[FULL]), holder);
    assert.equal(read('scripts/tool.py'), '# shared script v1\n');
    assert.equal(read('skills/check/scripts/check.py'), '# skill script v1\n');

    const enabledBefore = enabledList();
    t.step('ticking a server accepts that server only');
    await hook.check(`item:${FULL}/mcp/alpha`, true);
    await t.idle();
    const left = ['acme:decl', 'acme:full/mcp/extra', TOOL, CHECK, 'acme:run/hooks', 'acme:run/mcp/probe', 'acme:text/hooks'];
    assert.deepEqual(pausedIds(key), left);
    assert.equal(row('mcp/alpha').checked, true);
    assert.ok(read('mcp.json').includes('alpha-2'));
    assert.equal(read('scripts/tool.py'), '# shared script v1\n');

    t.step('ticking a script accepts that script only: the copy gets it, its row stays without box, pause and colour');
    hook.clearCalls();
    await hook.check(TOOL_ROW, true);
    await t.idle();
    assert.deepEqual(pausedIds(key), left.filter((id) => id !== TOOL));
    const accepted = t.find(TOOL_ROW);
    assert.equal(accepted.checked, null);
    assert.equal(accepted.icon, 'file');
    assert.ok(!accepted.description && !accepted.contextValue, JSON.stringify(accepted));
    assert.equal(hook.rowColor(TOOL_ROW), null);
    assert.equal(hook.rowColor(`folder:${FULL}:scripts`), null);
    assert.deepEqual(rowIds(), filesBefore);
    assert.deepEqual(hook.toggles(), [], 'a tick opens and closes nothing');
    assert.equal(read('scripts/tool.py'), '# shared script v2\n');
    assert.equal(read('skills/check/scripts/check.py'), '# skill script v1\n');
    assert.deepEqual(readHooks(hook.registrations()[FULL]).events, ['sessionEnd']);
    assert.equal(enabledList(), enabledBefore, 'a tick on a paused row changes no setting');

    t.step('the changed server never started; its tick starts it');
    assert.ok(!started().includes('v2'), started());
    assert.equal(hook.updates(key).marks['run/mcp/probe'], 'updated');
    const unseen = { ...hook.updates(key).marks };
    await hook.check('item:acme:run/mcp/probe', true);
    await t.idle();
    delete unseen['run/mcp/probe'];
    assert.deepEqual({ ...hook.updates(key).marks }, unseen, 'what was ticked counts as seen, and nothing else');
    await t.waitFor(() => started().includes('v2'), 'Cursor to start the accepted version', 60000);
    await t.idle();

    t.step('ticking the other paused rows, a plugin paused as a whole too');
    for (const id of [`item:${FULL}/mcp/extra`, CHECK_ROW, 'item:acme:run/hooks', 'item:acme:text/hooks', 'plugin:acme:decl']) {
      await hook.check(id, true);
      await t.idle();
    }
    assert.deepEqual(hook.paused(key), []);
    await t.waitFor(() => hook.registrations()['acme:decl'], 'decl registered again');
    assert.ok(read('mcp.json').includes('extra'));
    assert.equal(read('skills/check/scripts/check.py'), '# skill script v2\n');

    t.step('declining a team preset replacement leaves the current plugins and accepted code as they were');
    const previous = hook.setup().preset;
    const previousSetup = enabledList();
    const registrations = hook.registrations();
    const record = fs.readFileSync(hook.recordFile(key), 'utf8');
    const epsilonId = 'acme:part/mcp/epsilon';
    const copyMore = async (confirm) => {
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return r.items.includes('more') ? 'more' : 'Copy and use in this project…';
        }
        if (r.kind === 'showInputBox') {
          return 'More Tools';
        }
        return r.modal ? confirm : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.applyPreset', { kind: 'repo', key });
      await t.idle();
    };
    await copyMore();
    const modal = t.messages('showWarningMessage').find((m) => m.modal);
    assert.ok(modal?.buttons.includes('Copy and use'), JSON.stringify(t.messages()));
    assert.match(modal.detail, /MCP servers.*part\/mcp\/epsilon/);
    assert.match(modal.detail, /Hooks.*calm\/hooks/);
    assert.equal(enabledList(), previousSetup);
    assert.deepEqual(hook.registrations(), registrations);
    assert.equal(fs.readFileSync(hook.recordFile(key), 'utf8'), record);

    t.step('copying and using the team preset keeps its changed server paused');
    await copyMore('Copy and use');
    assert.equal(hook.setup().preset.name, 'More Tools');
    assert.ok(hook.setup().preset.enabled.includes(epsilonId));
    assert.deepEqual(pausedIds(key), [epsilonId]);
    assert.equal(t.find(`item:${epsilonId}`).checked, false);
    assert.match(t.find(`item:${epsilonId}`).description, /Paused: changed by update/);
    assert.equal(fs.readFileSync(hook.recordFile(key), 'utf8'), record);
    assert.equal(hook.registrations()['acme:part'], undefined, 'the paused server is the only selected item');
    await hook.usePreset(previous.name, previous);
    await t.idle();

    t.step('a personal preset switch and reset do not accept a changed server');
    const gammaId = 'acme:part/mcp/gamma';
    await hook.check(`item:${gammaId}`, false);
    await hook.usePreset('Backend', { enabled: [...hook.setup().preset.enabled, gammaId] });
    assert.ok(!pausedIds(key).includes(gammaId));
    await vscode.commands.executeCommand('teamPlugins.removeCustomization', { key: gammaId });
    assert.ok(pausedIds(key).includes(gammaId));
    const enabledNow = enabledList();
    await hook.check(`item:${gammaId}`, true);
    assert.ok(!pausedIds(key).includes(gammaId));
    assert.equal(enabledList(), enabledNow);

    t.step('a script added in another folder: Show goes to its row, the closed rows above it open, and the row stays after the tick');
    const ADDED = `file:${FULL}:hooks%2Fnotify.py`;
    assert.equal(t.find(ADDED), undefined);
    await vscode.commands.executeCommand('workbench.actions.treeView.teamPlugins.plugins.collapseAll');
    await t.idle();
    writeFile(work, 'full/hooks/notify.py', '# added\n');
    await must(t.git(['add', '-A'], work), 'add');
    await must(t.git([...ALICE, 'commit', '-m', 'Add a script'], work), 'commit');
    await must(t.git(['push', 'origin', 'HEAD'], work), 'push');
    hook.clearCalls();
    hook.respond((c) => (/paused until you review/.test(c.message || '') ? 'Show' : undefined));
    hook.refreshDuringReveal();
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.waitFor(() => hook.reveals().length > 0, 'Show to reveal the script');
    await t.idle();
    assert.deepEqual(hook.reveals(), [ADDED]);
    await t.waitFor(() => hook.selection().join() === ADDED, 'the added script to be selected');
    await vscode.commands.executeCommand('workbench.actions.treeView.teamPlugins.plugins.collapseAll');
    await t.waitFor(() => [`plugin:${FULL}`, `folder:${FULL}:hooks`].every((id) => toggles('-').includes(id)), 'the rows above it to have been open');
    assert.equal(t.find(ADDED).description, 'Paused: added by update');
    assert.ok(!fs.existsSync(path.join(hook.registrations()[FULL], 'hooks', 'notify.py')));
    await hook.check(ADDED, true);
    await t.idle();
    assert.deepEqual(hook.paused(key), []);
    assert.equal(read('hooks/notify.py'), '# added\n');
    assert.equal(t.find(ADDED).checked, null);
  },
};
