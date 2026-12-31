'use strict';

// Temporary additions overlap, respect the current project choices, and materialize the selection Cursor receives.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const net = require('net');
const { writeFileAtomic } = require('../../lib/fsUtil');
const { orderedPick } = require('../../lib/orderedPick');
const { holderName } = require('../../lib/materialize');
const { writeFile } = require('../helpers');

const PLUGIN = 'team-test:review';
const skill = (name) => `${PLUGIN}/skills/${name}`;
const [A, B, C, D, E] = ['temp-a', 'temp-b', 'temp-c', 'temp-d', 'temp-e'].map(skill);

module.exports = {
  timeoutSec: 300,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'), {
      presets: { debugging: { enable: ['review/skills/temp-a', 'review/skills/temp-b', 'review/skills/temp-c'] } },
    });
    const work = path.join(ctx.repos, 'temporary-author');
    execFileSync('git', ['clone', '-q', bare, work]);
    for (const name of ['temp-a', 'temp-b', 'temp-c', 'temp-d', 'temp-e']) {
      writeFile(work, `review/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Four words for ${name}.\n---\nBody.\n`);
    }
    execFileSync('git', ['add', '-A'], { cwd: work });
    execFileSync('git', ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Temporary fixture'], { cwd: work });
    execFileSync('git', ['push', '-q', 'origin', 'HEAD'], { cwd: work });
    return { settings: { 'teamPlugins.repositories': [ctx.url(bare)], 'teamPlugins.enabled': [A, B] }, data: { work, url: ctx.url(bare) } };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const setupFile = path.join(hook.storage, 'setup.json');
    const setupText = () => fs.readFileSync(setupFile, 'utf8');
    const active = () => t.find('active-items');
    const summary = () => active().description;
    const rows = () => active().children.flatMap((group) => group.children || []);
    const ids = () => rows().map((row) => row.id).filter((id) => id.startsWith(`active:${PLUGIN}/skills/temp-`)).sort();
    const expected = (...items) => items.map((id) => `active:${id}`).sort();
    const copySkills = () => fs.readdirSync(path.join(hook.registrations()[PLUGIN], 'skills')).sort();
    const cost = () => Number(/~([\d,]+) tokens/.exec(summary())?.[1].replace(/,/g, '') || 0);
    const command = async (name, node, respond) => {
      hook.clearCalls();
      hook.respond(respond || ((r) => r.modal && r.buttons.includes('Add temporarily') ? 'Add temporarily' : undefined));
      await vscode.commands.executeCommand(`teamPlugins.${name}`, node);
      await t.idle();
    };
    const addPreset = (name) => command('addTemporarily', undefined, (r, args) => {
      if (r.kind === 'showQuickPick') return args[0].find((item) => item.label === name);
      return r.modal && r.buttons.includes('Add temporarily') ? 'Add temporarily' : undefined;
    });
    const entry = (name) => t.find('temporary')?.children.find((row) => row.label === name);

    t.step('create an explicit project exclusion and a second personal preset');
    await t.waitFor(() => t.find(`item:${A}`) && hook.registrations()[PLUGIN], 'catalog and registered copy', 60000);
    await t.idle();
    const repoKey = hook.states()[0].key;
    await hook.check(`item:${B}`, false);
    await t.idle();
    const setup = JSON.parse(setupText());
    setup.presets.push({ id: 'performance', name: 'Performance', enabled: [C, D], excluded: [] });
    setup.presets.push({ id: 'other', name: 'Other', enabled: [A], excluded: [] });
    writeFileAtomic(setupFile, JSON.stringify(setup));
    await t.idle();
    const saved = setupText();
    assert.deepEqual(ids(), expected(A));
    const baseCost = cost();
    assert.ok(t.find('add-temporary'));

    // The rows of the picker, as { section, label, detail }, without choosing one.
    const shownRows = async () => {
      let items = [];
      await command('addTemporarily', undefined, (r, args) => {
        items = r.kind === 'showQuickPick' ? args[0] : items;
      });
      let section = '';
      return items.flatMap((item) => {
        if (item.kind === vscode.QuickPickItemKind.Separator) {
          section = item.label;
          return [];
        }
        return [{ section, label: item.label, detail: item.detail }];
      });
    };
    const listedAs = async (label) => {
      const row = (await shownRows()).find((one) => one.label === label);
      return row && [row.section, row.detail.replace(/~\+\d+ tokens per chat/, 'cost')];
    };

    t.step('the picker keeps its sections and their order while the user types');
    {
      const separator = (label) => ({ label, kind: vscode.QuickPickItemKind.Separator });
      let pick;
      const rowsShown = [separator('One'), { label: 'zz', detail: 'apple' }, { label: 'other' }, separator('Two'), { label: 'apple' }];
      const picked = orderedPick(() => (pick = vscode.window.createQuickPick()), rowsShown, { matchOnDetail: true, ignoreFocusOut: true });
      const activeIs = (label) => t.waitFor(() => pick.activeItems[0]?.label === label, `${label} to be the active row`, 5000);
      await activeIs('zz');
      await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
      await activeIs('other');
      pick.value = 'apple';
      await activeIs('zz'); // sorted by label, `apple` would come first
      await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
      await activeIs('apple');
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      assert.equal((await picked).label, 'apple');
    }

    t.step('the picker shows what can be gained, then what is active');
    assert.deepEqual(await listedAs('debugging'), ['Available to add', '+2 items · cost · temp-b, temp-c']);
    assert.deepEqual(await listedAs('temp-a'), ['Already active', 'Already active']);
    assert.deepEqual(await listedAs('Other'), ['Already active', 'Already active']);

    t.step('what is active can be added, and stays when the preset changes');
    await addPreset('temp-a');
    assert.equal(await listedAs('temp-a'), undefined, 'not offered again');
    assert.deepEqual(ids(), expected(A));
    await hook.check(`item:${A}`, false);
    await t.idle();
    assert.deepEqual(ids(), expected(A));
    await command('clearTemporary');
    assert.deepEqual(ids(), []);
    writeFileAtomic(setupFile, saved);
    await t.idle();
    assert.deepEqual(ids(), expected(A));

    t.step('an item of an added preset can be added too, and the preset comes back once it is removed');
    await addPreset('debugging');
    assert.equal(await listedAs('debugging'), undefined);
    assert.deepEqual(await listedAs('temp-c'), ['Already active', 'Already active']);
    await addPreset('temp-c');
    await command('removeTemporary', { temporaryId: entry('debugging').temporaryId });
    assert.deepEqual(ids(), expected(A, C));
    assert.deepEqual(await listedAs('debugging'), ['Available to add', '+1 item · cost · temp-b']);
    await command('clearTemporary');
    assert.equal(setupText(), saved);

    t.step('a team preset temporarily brings back the excluded skill');
    await addPreset('debugging');
    assert.ok(entry('debugging'), JSON.stringify(t.find('temporary')));
    assert.deepEqual(ids(), expected(A, B, C));
    assert.deepEqual(copySkills(), ['temp-a', 'temp-b', 'temp-c']);
    assert.equal(setupText(), saved);
    assert.match(t.find(`item:${B}`).contextValue, /temporaryOnly/);
    assert.match(t.find(`item:${A}`).contextValue, /temporary/);
    const debugCost = cost();
    assert.ok(debugCost > baseCost, summary());

    t.step('an overlapping personal preset adds only its new contribution');
    await command('usePersonalPreset', undefined, (r) => {
      if (r.kind === 'showQuickPick') return ['Performance', 'Add temporarily…'].find((label) => r.items.includes(label));
      return r.modal && r.buttons.includes('Add temporarily') ? 'Add temporarily' : undefined;
    });
    assert.ok(entry('Performance'));
    assert.deepEqual(ids(), expected(A, B, C, D));
    assert.deepEqual(copySkills(), ['temp-a', 'temp-b', 'temp-c', 'temp-d']);
    assert.equal(rows().filter((row) => row.id === `active:${C}`).length, 1);
    assert.equal(t.find(`item:${C}`).temporarySuppliers.length, 2);
    const bothCost = cost();
    assert.ok(bothCost > debugCost, summary());
    assert.equal(setupText(), saved);

    t.step('cancelling the choice of supplier keeps both additions');
    await command('removeTemporary', { key: C }, (r) => {
      assert.deepEqual(r.items, ['debugging', 'Performance']);
      return undefined;
    });
    assert.ok(t.messages('showQuickPick').length);
    assert.deepEqual(ids(), expected(A, B, C, D));
    assert.equal(t.find(`item:${C}`).temporarySuppliers.length, 2);

    t.step('editing the source team preset does not expand its frozen selection');
    const market = path.join(t.cloneDir(repoKey), '.cursor-plugin', 'marketplace.json');
    const originalMarket = fs.readFileSync(market, 'utf8');
    const marketplace = JSON.parse(originalMarket);
    marketplace.teamPresets.debugging.enable.push('review/skills/temp-e');
    fs.writeFileSync(market, JSON.stringify(marketplace));
    await t.idle();
    assert.deepEqual(ids(), expected(A, B, C, D));
    assert.ok(!copySkills().includes('temp-e'));
    fs.writeFileSync(market, originalMarket);
    await t.idle();

    t.step('remove Debugging, keep D and clear the remaining addition');
    await command('removeTemporary', { temporaryId: entry('debugging').temporaryId });
    assert.deepEqual(ids(), expected(A, C, D));
    assert.deepEqual(copySkills(), ['temp-a', 'temp-c', 'temp-d']);
    assert.ok(cost() < bothCost, summary());
    assert.equal(setupText(), saved);
    await command('keepInProject', { key: D });
    assert.deepEqual(ids(), expected(A, C, D));
    const keptCost = cost();
    await command('clearTemporary');
    assert.deepEqual(ids(), expected(A, D));
    assert.deepEqual(copySkills(), ['temp-a', 'temp-d']);
    assert.ok(cost() < keptCost, summary());
    assert.ok(t.find('add-temporary'));
    assert.ok(hook.setup().project.enabled.includes(D));
    assert.ok(hook.setup().project.disabled.includes(B));

    t.step('cancelling the executable confirmation leaves a whole plugin untouched');
    const beforePlugin = setupText();
    const beforePluginCost = cost();
    await command('addTemporarily', { kind: 'plugin', key: PLUGIN }, () => undefined);
    assert.ok(t.messages('showWarningMessage').some((message) => message.modal && message.buttons.includes('Add temporarily')),
      JSON.stringify(t.messages()));
    assert.deepEqual(ids(), expected(A, D));
    assert.equal(cost(), beforePluginCost);
    assert.equal(setupText(), beforePlugin);
    await command('addTemporarily', { kind: 'plugin', key: PLUGIN });
    assert.deepEqual(ids(), expected(A, B, C, D, E));
    assert.ok(copySkills().includes('temp-e'));
    await command('clearTemporary');
    assert.deepEqual(ids(), expected(A, D));
    assert.equal(setupText(), beforePlugin);

    t.step('an individual Catalog item can be added and removed without changing the saved project');
    const kept = setupText();
    await command('addTemporarily', { kind: 'item', key: B });
    assert.deepEqual(ids(), expected(A, B, D));
    await command('removeTemporary', { key: B });
    assert.deepEqual(ids(), expected(A, D));
    assert.equal(setupText(), kept);

    t.step('a removed item that a busy repository keeps in the copy is still active in the picker');
    await command('addTemporarily', { kind: 'item', key: B });
    const busyLock = path.join(hook.storage, 'locks', `${repoKey}.lock`);
    fs.writeFileSync(busyLock, `${process.pid} ${new Date().toISOString()}`);
    try {
      const seen = hook.logLines().length;
      const removing = vscode.commands.executeCommand('teamPlugins.removeTemporary', { key: B });
      await t.waitFor(() => hook.logLines().slice(seen).some((line) => line.includes('Another Cursor window holds the sync lock')), 'a busy apply');
      await removing;
      assert.ok(copySkills().includes('temp-b'));
      // not `listedAs`: the window is never idle while the repository is busy
      let picker = [];
      hook.respond((r, args) => {
        picker = r.kind === 'showQuickPick' ? args[0] : picker;
      });
      await vscode.commands.executeCommand('teamPlugins.addTemporarily');
      assert.equal(picker.find((row) => row.label === 'temp-b').detail, 'Already active');
    } finally {
      fs.rmSync(busyLock);
    }
    await t.waitFor(() => !copySkills().includes('temp-b'), 'the copy without the item');
    await t.idle();
    assert.equal((await listedAs('temp-b'))[0], 'Available to add');

    t.step('clearing an addition preserves a pending edit in the registered copy');
    await command('addTemporarily', { kind: 'item', key: B });
    const relative = path.join('skills', 'temp-b', 'SKILL.md');
    const copyFile = path.join(hook.registrations()[PLUGIN], relative);
    const cloneFile = path.join(t.cloneDir(repoKey), 'review', relative);
    const edited = `${fs.readFileSync(copyFile, 'utf8')}\nA pending copy edit.\n`;
    hook.debounce({ applyMs: 200, copyMs: 60000 });
    fs.writeFileSync(copyFile, edited);
    await new Promise((resolve) => setTimeout(resolve, 500));
    hook.debounce({ applyMs: 200, copyMs: 100 });
    await command('clearTemporary');
    // A file about to be omitted with an unsent edit is kept as a conflict. Resolve it from Catalog.
    const conflict = t.find(`conflicts:${repoKey}`)?.children.find((row) => row.id.endsWith('|skills/temp-b/SKILL.md'));
    assert.ok(conflict, JSON.stringify(t.messages()));
    assert.ok(!fs.existsSync(copyFile));
    hook.respond((r) => r.modal ? 'Keep copy version' : undefined);
    await hook.invoke('teamPlugins.keepCopyVersion', conflict.id);
    await t.idle();
    assert.equal(fs.readFileSync(cloneFile, 'utf8'), edited);
    assert.deepEqual(ids(), expected(A, D));

    t.step('a new window session keeps lasting choices and drops temporary ones');
    await command('addTemporarily', { kind: 'item', key: B });
    await hook.newWindow();
    await t.idle();
    assert.deepEqual(ids(), expected(A, D));
    assert.equal(fs.readFileSync(cloneFile, 'utf8'), edited);
    assert.equal(setupText(), kept);

    t.step('switching the base preset during a session keeps the addition until it is removed');
    await command('addTemporarily', { kind: 'item', key: B });
    await command('usePersonalPreset', undefined, (r) => {
      if (r.kind === 'showQuickPick') return ['Other', 'Use in this project'].find((label) => r.items.includes(label));
      return r.modal ? 'Use' : undefined;
    });
    assert.equal(hook.setup().preset.name, 'Other');
    assert.deepEqual(ids(), expected(A, B, D));
    await command('clearTemporary');
    assert.deepEqual(ids(), expected(A, D));
    assert.equal(hook.setup().preset.name, 'Other');

    t.step('a changed server added temporarily stays paused when additions are cleared');
    // The first clone established the accepted server version. A teammate changes it while off.
    const server = `${PLUGIN}/mcp/lint`;
    const mcp = path.join(data.work, 'review', 'mcp.json');
    fs.writeFileSync(mcp, fs.readFileSync(mcp, 'utf8').replace('9/lint', '9/lint-2'));
    for (const args of [
      ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Change lint'],
      ['push', 'origin', 'HEAD'],
    ]) {
      const result = await t.git(args, data.work);
      assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`);
    }
    // The copy edit was intentionally saved above; restore it so the managed clone can update.
    const restored = fs.readFileSync(cloneFile, 'utf8').replace('\nA pending copy edit.\n', '');
    fs.writeFileSync(cloneFile, restored);
    await t.idle();
    await t.waitFor(async () => (await t.git(['status', '--porcelain'], t.cloneDir(repoKey))).stdout === '', 'clean managed clone');
    await command('syncNow');
    assert.deepEqual(await listedAs('lint'), ['Can\'t come on now', 'Waiting for your review']);
    await command('addTemporarily', { kind: 'item', key: server });
    assert.ok(hook.paused(repoKey).some((item) => item.id === server), JSON.stringify(hook.paused(repoKey)));
    assert.match(t.find(`item:${server}`).contextValue, /paused/);
    await command('clearTemporary');
    await command('addTemporarily', { kind: 'item', key: server });
    assert.ok(hook.paused(repoKey).some((item) => item.id === server), 'clearing did not accept the changed server');
    await command('clearTemporary');

    t.step('an addition is removed from the view at once while a sync holds the queue');
    await command('addTemporarily', { kind: 'item', key: B });
    const config = vscode.workspace.getConfiguration('teamPlugins');
    const sockets = new Set();
    const silent = net.createServer((socket) => sockets.add(socket.on('error', () => {})));
    await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
    let clearing;
    try {
      const slow = `http://127.0.0.1:${silent.address().port}/slow.git`;
      await config.update('repositories', [data.url, slow], vscode.ConfigurationTarget.Global);
      const syncing = () => hook.states().some((s) => s.syncing);
      await t.waitFor(() => syncing() && sockets.size > 0, 'the silent server to be asked');
      let drawn = null; // whether the Temporary group is there when the view is told to redraw
      let last = Date.now();
      const watching = hook.onSetupRefresh(() => {
        last = Date.now();
        drawn = Boolean(t.find('temporary'));
      });
      await t.waitFor(() => Date.now() - last > 1000, 'the other redraws of the sync to end');
      clearing = vscode.commands.executeCommand('teamPlugins.clearTemporary');
      await t.waitFor(() => drawn === false, 'the view to be redrawn without the Temporary group', 5000);
      watching.dispose();
      assert.deepEqual(ids(), expected(A, D));
      assert.ok(syncing(), 'the sync ended before the view changed');
      await config.update('repositories', [data.url], vscode.ConfigurationTarget.Global);
    } finally {
      silent.close();
      for (const socket of sockets) {
        socket.destroy();
      }
    }
    await clearing;
    await t.idle();

    t.step('an addition follows the rename of its skill');
    await command('addTemporarily', { kind: 'item', key: C });
    await command('rename', { kind: 'skill', key: C }, (r) => r.kind === 'showInputBox' ? 'temp-see' : undefined);
    const see = skill('temp-see');
    assert.deepEqual(ids(), expected(A, D, see), JSON.stringify(t.messages()));
    assert.match(t.find(`item:${see}`).contextValue, /temporaryOnly/);
    assert.deepEqual(t.find('temporary').children.map((row) => row.label).filter((label) => label.startsWith('temp-')), ['temp-see']);
    await command('addTemporarily', { kind: 'item', key: see });
    assert.ok(t.messages('showInformationMessage').some((m) => m.message.startsWith('temp-see is already temporary')), JSON.stringify(t.messages()));
    await command('clearTemporary');
    assert.deepEqual(ids(), expected(A, D));

    t.step('a draft added temporarily stays on when it moves to a repository');
    const newPlugin = { 'Where to create the plugin': 'drafts', 'Plugin name': 'moving', 'Plugin description (optional)': '' };
    await command('newPlugin', undefined, (r) => newPlugin[r.placeHolder] ?? newPlugin[r.prompt]);
    await hook.check('plugin:drafts:moving', false);
    await t.idle();
    await command('addTemporarily', { kind: 'plugin', key: 'drafts:moving' });
    assert.ok(hook.registrations()['drafts:moving']);
    await command('moveDraft', { kind: 'plugin', key: 'drafts:moving' }, (r) =>
      r.placeHolder === 'Repository to move moving to' ? 'team-test' : r.buttons?.includes('Move') ? 'Move' : undefined);
    assert.ok(hook.registrations()['team-test:moving'], JSON.stringify(t.messages()));
    assert.match(t.find('plugin:team-test:moving').contextValue, /temporaryOnly/);
    await command('clearTemporary');
    assert.equal(hook.registrations()['team-test:moving'], undefined);

    t.step('a window whose slot was taken over goes on in another one with its additions');
    const windows = path.join(hook.storage, 'window-copies');
    const project = fs.readdirSync(windows)[0];
    await command('addTemporarily', { kind: 'item', key: E });
    const taken = hook.registrations()[PLUGIN];
    const slotFile = (slot, name) => path.join(windows, project, String(slot), name);
    const token = `${process.pid} ${new Date().toISOString()}`; // another window of this Cursor
    const theirs = JSON.stringify({ token, ids: [B] });
    fs.writeFileSync(slotFile(0, 'owner.lock'), token);
    fs.writeFileSync(slotFile(0, 'selection.json'), theirs);
    await command('addTemporarily', { kind: 'item', key: B });
    assert.notEqual(path.dirname(hook.registrations()[PLUGIN]), path.dirname(taken));
    assert.deepEqual(ids(), expected(A, B, D, E));
    assert.deepEqual(JSON.parse(fs.readFileSync(slotFile(1, 'selection.json'), 'utf8')).ids, [B, E].sort());
    assert.equal(fs.readFileSync(slotFile(0, 'selection.json'), 'utf8'), theirs);
    await command('clearTemporary');
    assert.equal(fs.readFileSync(slotFile(0, 'selection.json'), 'utf8'), theirs);
    fs.rmSync(slotFile(0, 'owner.lock'));
    await hook.newWindow();
    await t.idle();
    assert.equal(hook.registrations()[PLUGIN], taken);

    t.step('a window that lost its slot stops using its copies even while its setup cannot be read');
    const readable = setupText();
    writeFileAtomic(setupFile, '{');
    await t.waitFor(() => /personal setup/.test(hook.viewMessage() || ''), 'the damaged setup');
    await t.idle();
    assert.equal(hook.registrations()[PLUGIN], taken, 'what runs stays');
    fs.writeFileSync(slotFile(0, 'owner.lock'), token);
    writeFileAtomic(setupFile, '{ ');
    await t.waitFor(() => !hook.registrations()[PLUGIN], 'the copy of the other window to be left');
    writeFileAtomic(setupFile, readable);
    await t.waitFor(() => hook.registrations()[PLUGIN], 'the copy of the new slot');
    assert.notEqual(hook.registrations()[PLUGIN], taken);
    assert.deepEqual(ids(), expected(A, D));
    fs.rmSync(slotFile(0, 'owner.lock'));
    await hook.newWindow();
    await t.idle();
    assert.equal(hook.registrations()[PLUGIN], taken);

    t.step('a tick is saved while what another window uses cannot be read, and accepts nothing');
    const unreadable = path.join(windows, 'another-project', '0', 'owner.lock');
    fs.mkdirSync(unreadable, { recursive: true });
    const logged = hook.logLines().length;
    await hook.check(`item:${E}`, true);
    await t.idle();
    assert.ok(hook.logLines().slice(logged).some((line) => line.includes('nothing new is accepted')), 'the ids were read');
    assert.deepEqual(ids(), expected(A, D, E));
    fs.rmSync(path.join(windows, 'another-project'), { recursive: true });
    await hook.check(`item:${E}`, false);
    await t.idle();
    assert.deepEqual(ids(), expected(A, D));

    t.step('an edit left by a closed window: a conflict that a busy repository does not hide');
    // What a second window leaves: its slot, and its copy with a file of a skill that is off here.
    fs.mkdirSync(path.join(windows, project, '1'), { recursive: true });
    const registered = hook.registrations()[PLUGIN];
    const filteredRoot = path.dirname(path.dirname(registered));
    const clone = t.cloneDir(repoKey);
    const idleHolder = path.join(filteredRoot, holderName({ name: PLUGIN, dir: path.join(clone, 'review'), copyProject: [project, 1] }));
    fs.cpSync(path.dirname(registered), idleHolder, { recursive: true });
    const idleFile = path.join(idleHolder, 'review', 'skills', 'temp-e', 'SKILL.md');
    fs.mkdirSync(path.dirname(idleFile), { recursive: true });
    fs.writeFileSync(idleFile, 'An edit of the second window.\n');
    const nudge = () => command('addTemporarily', { kind: 'item', key: E });
    const listed = () => t.find(`conflicts:${repoKey}`)?.children.filter((row) => row.id.includes(idleHolder)) || [];
    const warned = (text) => t.messages('showWarningMessage').filter((m) => m.message.includes(text));
    await nudge();
    await command('clearTemporary');
    assert.equal(listed().length, 1, JSON.stringify(t.find(`conflicts:${repoKey}`)));
    const lockFile = path.join(hook.storage, 'locks', `${repoKey}.lock`);
    fs.writeFileSync(lockFile, `${process.pid} ${new Date().toISOString()}`);
    try {
      hook.clearCalls();
      const seen = hook.logLines().length;
      const applying = vscode.commands.executeCommand('teamPlugins.addTemporarily', { kind: 'item', key: E });
      await t.waitFor(() => hook.logLines().slice(seen).some((line) => line.includes('Another Cursor window holds the sync lock')), 'a busy apply');
      await applying;
      assert.equal(listed().length, 1, 'the conflict left the view while the repository was busy');
    } finally {
      fs.rmSync(lockFile);
    }
    await t.idle();
    assert.equal(listed().length, 1);
    assert.deepEqual(warned('unresolved edit'), [], 'announced again');
    await command('clearTemporary');

    t.step('and a warning when its plugin leaves the catalog');
    hook.clearCalls();
    const listing = JSON.parse(fs.readFileSync(market, 'utf8'));
    listing.plugins = listing.plugins.filter((p) => p.name !== 'review');
    fs.writeFileSync(market, JSON.stringify(listing));
    await t.waitFor(() => !hook.registrations()[PLUGIN], 'review to leave');
    await t.idle();
    assert.equal(warned('is no longer used').length, 1, JSON.stringify(t.messages()));
    assert.equal(listed().length, 0);
    t.noSpinner();
  },
};
