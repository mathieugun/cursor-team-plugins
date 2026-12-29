'use strict';

// The status bar entry and its picker (request 96), against what My setup shows.
const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');
const { writeFileAtomic } = require('../../lib/fsUtil');
const { writeFile } = require('../helpers');

const PLUGIN = 'team-test:review';
const skill = (name) => `${PLUGIN}/skills/${name}`;
const [A, B, C, D] = ['temp-a', 'temp-b', 'temp-c', 'temp-d'].map(skill);
const SERVER = `${PLUGIN}/mcp/lint`;
const LONG = 'Backend services and data pipelines';
const SHORT = 'Backend services and da…';
const COMMIT = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A server that accepts connections and never answers: the sync of it lasts until release().
async function silentServer(name) {
  const sockets = new Set();
  const server = net.createServer((socket) => sockets.add(socket.on('error', () => {})));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const drop = () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
  };
  return {
    url: `http://127.0.0.1:${server.address().port}/${name}.git`,
    asked: () => sockets.size > 0,
    drop, // fails what waits now; the next request waits again
    release() {
      server.close();
      drop();
    },
  };
}

module.exports = {
  timeoutSec: 300,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'), {
      presets: { debugging: { enable: ['review/skills/temp-a', 'review/skills/temp-b', 'review/skills/temp-c'] } },
    });
    const work = path.join(ctx.repos, 'author');
    execFileSync('git', ['clone', '-q', bare, work]);
    for (const name of ['temp-a', 'temp-b', 'temp-c', 'temp-d']) {
      writeFile(work, `review/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Four words for ${name}.\n---\nBody.\n`);
    }
    execFileSync('git', ['add', '-A'], { cwd: work });
    execFileSync('git', [...COMMIT, 'Status fixture'], { cwd: work });
    execFileSync('git', ['push', '-q', 'origin', 'HEAD'], { cwd: work });
    return {
      settings: { 'teamPlugins.repositories': [ctx.url(bare)], 'teamPlugins.enabled': [A, SERVER] },
      data: { work, url: ctx.url(bare) },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const config = vscode.workspace.getConfiguration('teamPlugins');
    const setRepositories = (list) => config.update('repositories', list, vscode.ConfigurationTarget.Global);
    const setupFile = path.join(hook.storage, 'setup.json');
    const text = () => hook.status().text;
    const tooltip = () => hook.status().tooltip;
    const label = () => hook.status().label;
    const syncing = () => hook.states().some((s) => s.syncing);
    const additions = () => (t.find('temporary')?.children || []).filter((row) => row.temporaryId);
    const attention = () => t.find('needs-attention')?.children.length || 0;
    const focused = () => t.messages('focusEditor').length;

    // waits until the entry is as `ok` wants, and says what it showed otherwise
    const entryShows = async (ok, what, timeoutMs) => {
      try {
        await t.waitFor(() => ok(text()), what, timeoutMs);
      } catch (err) {
        throw new Error(`${err.message}: ${text()}`);
      }
    };

    const isStatusPicker = (r) => r.kind === 'showQuickPick' && r.items.some((item) => item.endsWith('Open Team Plugins'));
    const confirm = (r) => (r.modal ? ['Add temporarily', 'Use'].find((button) => r.buttons.includes(button)) : undefined);
    // choose(rows): the row of the status picker; next: the answer to what the action asks
    const answer = (choose, next) => (r, args) => (isStatusPicker(r) ? choose(args[0]) : next?.(r, args) ?? confirm(r));
    // what a click on the entry runs
    const click = () => {
      const { command, arguments: args } = hook.status().command;
      return vscode.commands.executeCommand(command, ...args);
    };
    const clickAndPick = async (choose, next) => {
      hook.clearCalls();
      hook.respond(answer(choose, next));
      await click();
      await t.idle();
    };
    // reads the picker and dismisses it. No t.idle(): a copy that fails is retried, and never leaves the extension idle
    const peek = async () => {
      let rows;
      hook.clearCalls();
      hook.respond(answer((items) => {
        rows = items;
        return undefined;
      }));
      await click();
      assert.equal(focused(), 0, 'a dismissal must not touch the focus');
      return { title: t.messages('showQuickPick')[0].title, rows };
    };
    const action = (name) => (rows) => rows.find((row) => row.action === name);
    // the entry and the picker say what My setup shows
    const compare = async (name) => {
      const { title, rows } = await peek();
      assert.deepEqual(
        rows.filter((row) => row.action === 'remove').map((row) => [row.temporaryId, row.description]),
        additions().map((row) => [row.temporaryId, row.description]),
      );
      assert.equal(rows.some((row) => row.action === 'clear'), additions().length > 0);
      const [count, cost] = t.find('active-items').description.split(' · ');
      const preset = t.find('active-preset').label;
      assert.equal(title, `${preset} · ${count} active items · ${cost}`);
      const clock = additions().length ? ` · $(clock) ${additions().length}` : '';
      assert.equal(text(), `$(plug) ${name}${clock} · ${cost.replace(' tokens per chat', '')}`);
      assert.ok(label().startsWith(`Team plugins: preset ${preset}`), label());
      assert.ok(label().endsWith(cost), label());
      assert.ok(tooltip().startsWith(`Preset: ${preset}`), tooltip());
    };
    // Add temporarily…, then the preset `name` of the source `source`
    const addPreset = async (name, source) => {
      await clickAndPick(action('add'), (r, args) =>
        r.kind === 'showQuickPick' ? args[0].find((row) => row.label === name && row.description.startsWith(source)) : undefined);
      assert.deepEqual(hook.calls().map((call) => call.kind).slice(0, 2), ['showQuickPick', 'focusEditor']);
      assert.equal(focused(), 1);
    };
    const run = async (name, node) => {
      hook.clearCalls();
      hook.respond(confirm);
      await vscode.commands.executeCommand(`teamPlugins.${name}`, node);
      await t.idle();
    };

    t.step('a single preset: the entry says Team plugins, the tooltip and the label name it');
    await t.waitFor(() => t.find(`item:${A}`) && hook.registrations()[PLUGIN], 'catalog and registered copy', 60000);
    await t.idle();
    const repoKey = hook.states()[0].key;
    await compare('Team plugins');
    assert.equal(t.find('active-preset').label, 'Default');
    assert.ok(tooltip().startsWith('Preset: Default (following default)\nIn every chat: ~'), tooltip());
    assert.ok(tooltip().includes(`Registered plugins (1): ${PLUGIN} (partial)`), tooltip());
    assert.equal(hook.status().command.command, 'teamPlugins.currentSetup');

    t.step('a second preset: the entry names the current one, cut past 24 characters');
    const setup = JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    setup.presets.push({ id: 'long', name: LONG, enabled: [A, SERVER], excluded: [] });
    setup.presets.push({ id: 'performance', name: 'Performance', enabled: [C, D], excluded: [] });
    setup.presets.push({ id: 'debug', name: 'debugging', enabled: [D], excluded: [] });
    writeFileAtomic(setupFile, JSON.stringify(setup));
    await entryShows((s) => s.startsWith('$(plug) Default · ~'), 'the preset named');
    await t.idle();
    await clickAndPick(action('switch'), (r, args) => {
      if (r.kind !== 'showQuickPick') return undefined;
      return args[0].find((row) => row.label === LONG || row.label === 'Use in this project');
    });
    assert.equal(hook.setup().preset.name, LONG);
    assert.deepEqual(hook.calls().map((call) => call.kind).slice(0, 2), ['showQuickPick', 'focusEditor']);
    await compare(SHORT);
    assert.ok(tooltip().startsWith(`Preset: ${LONG}\n`), tooltip());

    t.step('two presets that overlap, one removed, the preset switched, all cleared');
    await addPreset('debugging', 'Team preset');
    await compare(SHORT);
    await addPreset('Performance', 'Personal preset');
    assert.equal(additions().length, 2);
    await compare(SHORT);
    await clickAndPick((rows) => rows.find((row) => row.action === 'remove' && row.description.endsWith('Team preset · team-test')));
    assert.equal(focused(), 1);
    assert.deepEqual(additions().map((row) => row.label), ['Performance']);
    await compare(SHORT);
    await clickAndPick(action('switch'), (r, args) => {
      if (r.kind !== 'showQuickPick') return undefined;
      return args[0].find((row) => row.label === 'Default' || row.label === 'Use in this project');
    });
    await compare('Default');
    await clickAndPick(action('clear'));
    assert.equal(focused(), 1);
    assert.equal(additions().length, 0);
    await compare('Default');

    t.step('two additions of one name: told apart, and the right one goes');
    await addPreset('debugging', 'Team preset');
    await addPreset('debugging', 'Personal preset');
    assert.ok(tooltip().includes('debugging · Team preset · team-test\n'), tooltip());
    assert.ok(tooltip().includes('debugging · Personal preset\n'), tooltip());
    await compare('Default');
    await clickAndPick((rows) => rows.find((row) => row.action === 'remove' && row.description.endsWith('Team preset · team-test')));
    assert.ok(!tooltip().includes('Team preset · team-test'), tooltip());
    assert.ok(tooltip().includes('debugging · Personal preset\n'), tooltip());

    t.step('no focus for Open Team Plugins, a dismissal or the command');
    await clickAndPick(action('open'));
    assert.equal(focused(), 0);
    await t.waitFor(() => hook.viewVisible() || hook.setupVisible(), 'the view');
    hook.clearCalls();
    hook.respond(answer(action('remove')));
    await vscode.commands.executeCommand('teamPlugins.currentSetup');
    await t.idle();
    assert.equal(additions().length, 0);
    assert.equal(focused(), 0, 'Cursor gives the focus back by itself after the command');

    t.step('while a repository syncs, the entry keeps the reminder and changes at once');
    await run('addTemporarily', { kind: 'item', key: B });
    const slow = await silentServer('slow');
    const pending = [];
    try {
      await setRepositories([data.url, slow.url]);
      await t.waitFor(() => syncing() && slow.asked(), 'the silent server to be asked');
      assert.ok(text().startsWith('$(sync~spin) Default · $(clock) 1 · ~'), text());
      assert.ok(label().startsWith('Team plugins: updating, preset Default, 1 temporary addition, ~'), label());
      // an item of the repository that isn't syncing, added and removed
      pending.push(vscode.commands.executeCommand('teamPlugins.addTemporarily', { kind: 'item', key: C }));
      await entryShows((s) => s.includes('$(clock) 2'), 'the second addition', 5000);
      assert.ok(syncing(), 'the sync ended before the entry changed');
      hook.clearCalls();
      hook.respond(answer((rows) => rows.find((row) => row.label === '$(close) Remove temp-c')));
      let removed = false;
      pending.push(click().then(() => {
        removed = true;
      }));
      await t.waitFor(() => focused() === 1, 'the focus to go to the editor', 5000);
      await entryShows((s) => s.includes('$(clock) 1'), 'one addition again', 5000);
      await sleep(300);
      assert.ok(!removed && syncing(), 'the apply did not wait for the sync: this step shows nothing');
      await setRepositories([data.url]);
    } finally {
      slow.release();
    }
    await Promise.all(pending);
    await t.idle();
    assert.equal(focused(), 1, 'the focus was taken again after the apply');

    t.step('offline after a failed sync, the additions still shown');
    await setRepositories([data.url, 'http://127.0.0.1:1/down.git']);
    await entryShows((s) => s.startsWith('$(debug-disconnect)'), 'offline', 30000);
    await t.idle();
    await run('addTemporarily', { kind: 'item', key: C });
    assert.ok(text().startsWith('$(debug-disconnect) Default · $(clock) 2 · ~'), text());
    assert.ok(label().startsWith('Team plugins: offline, preset Default, 2 temporary additions, ~'), label());
    assert.equal(attention(), 0);
    await setRepositories([data.url]);
    await t.idle();
    await run('clearTemporary');

    t.step('paused code: the warning icon, and the picker counts what Needs attention has');
    const mcp = path.join(data.work, 'review', 'mcp.json');
    fs.writeFileSync(mcp, fs.readFileSync(mcp, 'utf8').replace('9/lint', '9/lint-2'));
    for (const args of [['add', '-A'], [...COMMIT, 'Change lint'], ['push', 'origin', 'HEAD']]) {
      const result = await t.git(args, data.work);
      assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`);
    }
    await run('syncNow');
    const warned = async (count) => {
      await entryShows((s) => attention() === count && s.startsWith('$(warning)'), `${count} rows to look at`);
      const { rows } = await peek();
      const open = rows.at(-1);
      assert.equal(open.label, '$(warning) Open Team Plugins');
      assert.equal(open.description, `${count} need${count === 1 ? 's' : ''} attention`);
      assert.ok(label().startsWith('Team plugins: needs attention, preset Default'), label());
    };
    await warned(1);
    assert.ok(tooltip().includes('Paused until you review them: 1'), tooltip());
    await run('addTemporarily', { kind: 'item', key: B });
    assert.ok(text().startsWith('$(warning) Default · $(clock) 1 · ~'), text());

    t.step('a conflict and a copy that failed are counted too');
    const copy = () => hook.registrations()[PLUGIN];
    const copyFile = path.join(copy(), 'skills', 'temp-b', 'SKILL.md');
    hook.debounce({ applyMs: 200, copyMs: 60000 });
    fs.writeFileSync(copyFile, `${fs.readFileSync(copyFile, 'utf8')}\nA pending copy edit.\n`);
    await sleep(500);
    hook.debounce({ applyMs: 200, copyMs: 100 });
    await run('clearTemporary');
    await warned(2);
    assert.ok(t.find(`conflicts:${repoKey}`), 'no conflict');
    // a link where an unticked skill would be: the copy can't be updated
    const link = path.join(copy(), 'skills', 'security-check');
    fs.symlinkSync(path.join(copy(), 'rules'), link, process.platform === 'win32' ? 'junction' : 'dir');
    await hook.check(`item:${D}`, true);
    await t.waitFor(() => /Plugin copies not updated/.test(tooltip()), 'the copy to fail');
    await warned(3);
    fs.unlinkSync(link);
    await t.waitFor(() => !/Plugin copies not updated/.test(tooltip()), 'the copy to work again', 60000);
    await t.idle();
    await warned(2);

    t.step('a setup that cannot be read');
    const readable = fs.readFileSync(setupFile, 'utf8');
    writeFileAtomic(setupFile, '{');
    await t.waitFor(() => /personal setup/.test(hook.viewMessage() || ''), 'the damaged setup');
    await t.idle();
    assert.ok(text().startsWith('$(warning) Default'), text());
    assert.ok(label().startsWith('Team plugins: needs attention, preset Default'), label());
    assert.match(tooltip(), /Your personal setup can't be read/);
    assert.equal((await peek()).rows.at(-1).description, "your setup can't be read");
    writeFileAtomic(setupFile, readable);
    await t.waitFor(() => !hook.viewMessage(), 'the setup to be read again');
    await t.idle();

    t.step('the first sync of a window never says not configured');
    const starting = await silentServer('starting');
    let first;
    try {
      await setRepositories([starting.url]);
      await t.waitFor(() => syncing() && starting.asked(), 'the check of the new repository');
      // forgets what the applies knew, as in a window that just started; it runs once the check above has failed
      first = hook.startupSync();
      starting.drop();
      await t.waitFor(() => syncing() && starting.asked(), 'the first sync of the new window');
      assert.ok(text().startsWith('$(sync~spin) Default'), text());
      assert.ok((await peek()).rows.some((row) => row.action === 'switch'), 'no picker during the first sync');
      await setRepositories([]);
    } finally {
      starting.release();
    }
    await first;

    t.step('nothing configured: the click and the command open the view');
    await entryShows((s) => s === '$(plug) Team plugins: not configured', 'not configured', 30000);
    await t.idle();
    assert.equal(label(), 'Team plugins: not configured');
    for (const open of [click, () => vscode.commands.executeCommand('teamPlugins.currentSetup')]) {
      hook.clearCalls();
      await open();
      await t.idle();
      assert.deepEqual(t.messages('showQuickPick'), []);
      assert.equal(focused(), 0);
    }

    t.step('a draft alone is something to show');
    const draft = { 'Where to create the plugin': 'drafts', 'Plugin name': 'alone', 'Plugin description (optional)': '' };
    hook.respond((r) => draft[r.placeHolder] ?? draft[r.prompt]);
    await vscode.commands.executeCommand('teamPlugins.newPlugin');
    await t.idle();
    assert.ok(!text().includes('not configured'), text());
    assert.ok(!text().includes('~'), text());
    assert.ok((await peek()).rows.some((row) => row.action === 'add'));
    t.noSpinner();
  },
};
