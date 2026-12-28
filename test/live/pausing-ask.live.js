'use strict';

// Asking before an automatic update that would pause something (request 60): the timer's sync shows a question (Later, Update
// now), asks once a day, never for a text-only update or the user's own commit; Sync now installs without asking. A clone
// moved by another window never lets changed code into the registered copy.

const fs = require('fs');
const path = require('path');
const { commitAll, git, makePlugin, writeFile } = require('../helpers');

const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];
const OWN = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const servers = (alpha, beta = 1) =>
  JSON.stringify({ mcpServers: { alpha: { url: `http://127.0.0.1:9/alpha-${alpha}` }, beta: { url: `http://127.0.0.1:9/beta-${beta}` } } });

module.exports = {
  timeoutSec: 240,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'seed');
    const bare = path.join(ctx.repos, 'team.git');
    writeFile(seed, '.cursor-plugin/marketplace.json', JSON.stringify({
      name: 'acme',
      plugins: [{ name: 'full', source: './full' }, { name: 'text', source: './text' }],
    }));
    makePlugin(seed, 'full', { skills: ['check'], extra: { 'mcp.json': servers(1) } });
    makePlugin(seed, 'text', { rules: ['notes.mdc'] });
    git(['init', '-q', '-b', 'main'], seed);
    commitAll(seed, 'Initial plugins');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    const other = path.join(ctx.repos, 'other');
    const otherBare = path.join(ctx.repos, 'other.git');
    writeFile(other, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'beta', plugins: [{ name: 'docs', source: './docs' }] }));
    makePlugin(other, 'docs', { rules: ['a.mdc'] });
    git(['init', '-q', '-b', 'main'], other);
    commitAll(other, 'Initial plugin');
    git(['clone', '-q', '--bare', other, otherBare], ctx.repos);
    return {
      settings: {
        'teamPlugins.repositories': [ctx.url(bare), ctx.url(otherBare)],
        'teamPlugins.enabled': ['acme:full', 'acme:text', 'beta:docs'],
      },
      data: { bare, other, otherBare, work: path.join(ctx.repos, 'work') },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const { work } = data;
    const FULL = 'acme:full';
    let key;
    const ALPHA = `item:${FULL}/mcp/alpha`;
    const must = async (promise, what) => {
      const r = await promise;
      assert.equal(r.code, 0, `${what}: ${r.stderr}`);
      return r;
    };
    const questions = () => t.messages('showInformationMessage').filter((c) => c.message.startsWith('Team plugins: updating acme will pause'));
    const mcp = () => fs.readFileSync(path.join(hook.registrations()[FULL], 'mcp.json'), 'utf8');
    const push = async (files, identity, subject) => {
      for (const [rel, text] of Object.entries(files)) {
        writeFile(work, rel, text);
      }
      await must(t.git(['add', '-A'], work), 'add');
      await must(t.git([...identity, 'commit', '-m', subject], work), 'commit');
      await must(t.git(['push', 'origin', 'HEAD'], work), 'push');
    };
    const syncNow = async () => {
      await vscode.commands.executeCommand('teamPlugins.syncNow');
      await t.idle();
    };
    // the question of the day was asked `hours` ago (the record's `asked`)
    const askedAgo = (hours) => {
      const file = hook.recordFile(key);
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      record.asked = new Date(Date.now() - hours * 3600 * 1000).toISOString();
      fs.writeFileSync(file, JSON.stringify(record, null, 2));
    };
    const timed = async () => {
      await hook.timedSync();
      await t.idle();
    };

    t.step('start: nothing is paused; Alice changes a server');
    await t.waitFor(() => hook.registrations()[FULL], 'full registered', 60000);
    await t.idle();
    const keyOf = (id) => hook.states().map((s) => s.key).find((k) => hook.recordFile(k) && t.find(`repo:${k}`).children.some((c) => c.id === `plugin:${id}`));
    key = keyOf(FULL);
    const otherKey = keyOf('beta:docs');
    const stateOf = (k) => hook.states().find((s) => s.key === k);
    const clone = t.cloneDir(key);
    await must(t.git(['clone', data.bare, work]), 'clone');
    await push({ 'full/mcp.json': servers(2) }, ALICE, 'Change alpha');
    writeFile(data.other, 'docs/rules/a.mdc', '---\ndescription: Rule a.mdc\n---\nchanged\n');
    await must(t.git([...ALICE, 'commit', '-a', '-m', 'Edit a rule'], data.other), 'commit');
    await must(t.git(['push', data.otherBare, 'HEAD'], data.other), 'push');

    t.step('the timer asks; Later changes nothing and the row says Update available');
    hook.clearCalls();
    hook.respond((c) => (c.message && c.message.startsWith('Team plugins: updating') ? 'Later' : undefined));
    const head = (await t.git(['rev-parse', 'HEAD'], clone)).stdout;
    await timed();
    assert.equal(questions().length, 1, JSON.stringify(t.messages()));
    assert.equal(
      questions()[0].message,
      'Team plugins: updating acme will pause 1 item until you review it: MCP server alpha.',
    );
    assert.deepEqual(questions()[0].buttons, ['Update now', 'Later']);
    assert.equal((await t.git(['rev-parse', 'HEAD'], clone)).stdout, head);
    assert.ok(mcp().includes('alpha-1'));
    assert.equal(stateOf(key).result.kind, 'waiting');
    assert.equal(stateOf(otherKey).result.kind, 'updated', 'another repository updates meanwhile');
    assert.ok(t.find(`repo:${key}`).description.includes('Update available'), t.find(`repo:${key}`).description);
    assert.ok(t.find(`repo:${key}`).tooltip.includes('Waiting: it will pause MCP server alpha. Sync now installs it.'));
    assert.deepEqual(hook.paused(key), []);

    t.step('asking again within a day shows nothing; 25 hours later it asks again');
    await timed();
    assert.equal(questions().length, 1);
    askedAgo(25);
    hook.respond((c) => (c.message && c.message.startsWith('Team plugins: updating') ? 'Update now' : undefined));
    await timed();
    assert.equal(questions().length, 2);
    await t.waitFor(() => hook.paused(key).length === 1, 'Update now to install and pause');
    await t.idle();
    assert.equal(hook.paused(key)[0].id, `acme:full/mcp/alpha`);
    assert.ok(mcp().includes('beta-1') && !mcp().includes('alpha-2'), mcp());
    assert.equal(t.find(ALPHA).icon, 'debug-pause');

    t.step('a text-only update is silent; the user\'s own commit does not pause');
    await hook.check(ALPHA, true);
    await t.idle();
    assert.deepEqual(hook.paused(key), []);
    hook.clearCalls();
    await must(t.git(['pull', '-q'], work), 'pull');
    await push({ 'text/rules/notes.mdc': '---\ndescription: Rule notes.mdc\n---\nchanged\n' }, ALICE, 'Edit the text');
    await timed();
    assert.equal(questions().length, 0, JSON.stringify(t.messages()));
    await push({ 'full/mcp.json': servers(2, 2) }, OWN, 'Own change of beta');
    await timed();
    assert.equal(questions().length, 0, JSON.stringify(t.messages()));
    assert.deepEqual(hook.paused(key), []);
    assert.ok(mcp().includes('beta-2'));

    t.step('Sync now installs without asking, after a Later');
    await push({ 'full/mcp.json': servers(3, 2) }, ALICE, 'Change alpha again');
    askedAgo(25);
    hook.respond((c) => (c.message && c.message.startsWith('Team plugins: updating') ? 'Later' : undefined));
    await timed();
    assert.equal(questions().length, 1);
    hook.clearCalls();
    await syncNow();
    assert.equal(questions().length, 0);
    assert.deepEqual(hook.paused(key).map((p) => p.id), ['acme:full/mcp/alpha']);
    assert.ok(!mcp().includes('alpha-3'));
    await hook.check(ALPHA, true);
    await t.idle();
    assert.ok(mcp().includes('alpha-3'));

    t.step('the sync of a start asks too, and does not name what was paused before');
    const BETA = `item:${FULL}/mcp/beta`;
    await push({ 'full/mcp.json': servers(3, 3) }, ALICE, 'Change beta');
    await syncNow();
    assert.deepEqual(hook.paused(key).map((p) => p.id), ['acme:full/mcp/beta']);
    await push({ 'text/rules/notes.mdc': '---\ndescription: Rule notes.mdc\n---\nchanged again\n' }, ALICE, 'Edit the text again');
    askedAgo(25);
    hook.clearCalls();
    const start = async () => {
      await hook.startupSync();
      await t.idle();
    };
    await start();
    assert.equal(questions().length, 0, 'an item paused before is no reason to ask');
    assert.equal(stateOf(key).result.kind, 'updated');
    assert.ok(!t.messages('showInformationMessage').some((c) => /paused until you review/.test(c.message)), JSON.stringify(t.messages()));
    await push({ 'full/mcp.json': servers(5, 3) }, ALICE, 'Change alpha before a start');
    hook.respond((c) => (c.message && c.message.startsWith('Team plugins: updating') ? 'Later' : undefined));
    await start();
    assert.equal(questions().length, 1, JSON.stringify(t.messages()));
    assert.ok(questions()[0].message.endsWith('1 item until you review it: MCP server alpha.'), questions()[0].message);
    assert.equal(stateOf(key).result.kind, 'waiting');
    assert.deepEqual(hook.paused(key).map((p) => p.id), ['acme:full/mcp/beta']);
    assert.ok(mcp().includes('alpha-3'));
    await syncNow();
    for (const row of [ALPHA, BETA]) {
      await hook.check(row, true);
      await t.idle();
    }
    assert.deepEqual(hook.paused(key), []);

    t.step('a start after an own commit no apply has seen yet: a teammate\'s change on top of it still asks');
    await must(t.git(['pull', '-q'], work), 'pull');
    await push({ 'full/mcp.json': servers(5, 6) }, OWN, 'Own change of beta again');
    hook.clearCalls();
    hook.debounce({ applyMs: 5000, copyMs: 100 });
    try {
      await must(t.git(['fetch', '-q'], clone), 'fetch');
      await must(t.git(['merge', '--ff-only', 'origin/main'], clone), 'merge');
      await push({ 'full/mcp.json': servers(5, 7) }, ALICE, 'Change beta on top');
      askedAgo(25);
      await start();
    } finally {
      hook.debounce({ applyMs: 200, copyMs: 100 });
    }
    assert.equal(questions().length, 1, JSON.stringify(t.messages()));
    assert.ok(questions()[0].message.endsWith('MCP server beta.'), questions()[0].message);
    await t.idle();
    assert.deepEqual(hook.paused(key), []);
    assert.ok(mcp().includes('beta-6'));
    await syncNow();
    await hook.check(BETA, true);
    await t.idle();

    t.step('another window moves the clone: the copy never holds the changed code');
    await must(t.git(['pull', '-q'], work), 'pull');
    await push({ 'full/mcp.json': servers(4, 2) }, ALICE, 'Change alpha a fourth time');
    hook.debounce({ applyMs: 3000, copyMs: 100 });
    try {
      await must(t.git(['fetch', '-q'], clone), 'fetch');
      await must(t.git(['merge', '--ff-only', 'origin/main'], clone), 'merge');
      fs.appendFileSync(path.join(hook.registrations()[FULL], 'skills', 'check', 'SKILL.md'), '\nedit in the copy\n');
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.ok(!mcp().includes('alpha-4'), 'the changed server reached the copy before the apply');
    } finally {
      hook.debounce({ applyMs: 200, copyMs: 100 });
    }
    await t.waitFor(() => hook.paused(key).some((p) => p.id === 'acme:full/mcp/alpha'), 'the moved clone to pause alpha');
    await t.idle();
    assert.ok(!mcp().includes('alpha-4'));
    assert.match(
      fs.readFileSync(path.join(clone, 'full', 'skills', 'check', 'SKILL.md'), 'utf8'),
      /edit in the copy/,
      'the edit in the copy reached the clone',
    );

    t.step('another project has the plugin on: the question counts it, and a tick here accepts nothing for it');
    await hook.check(ALPHA, true);
    await t.idle();
    assert.deepEqual(hook.paused(key), []);
    const setupFile = path.join(hook.storage, 'setup.json');
    const stored = JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    stored.presets.find((p) => p.id === stored.defaultId).enabled = ['beta:docs'];
    stored.projects['another-project'] = { enabled: [FULL], excluded: [] };
    fs.writeFileSync(setupFile, JSON.stringify(stored));
    await t.waitFor(() => !hook.registrations()[FULL], 'full to be off here');
    await t.idle();
    await must(t.git(['pull', '-q'], work), 'pull');
    await push({ 'full/mcp.json': servers(9, 2) }, ALICE, 'Change alpha for the other project');
    askedAgo(25);
    hook.clearCalls();
    hook.respond((c) => (c.message && c.message.startsWith('Team plugins: updating') ? 'Later' : undefined));
    await timed();
    assert.equal(questions().length, 1, JSON.stringify(t.messages()));
    assert.ok(questions()[0].message.endsWith('MCP server alpha (in another project).'), questions()[0].message);
    await syncNow();
    assert.deepEqual(hook.paused(key), []);
    hook.clearCalls();
    await vscode.commands.executeCommand('teamPlugins.rename', { kind: 'plugin', key: FULL });
    assert.deepEqual(t.messages('showErrorMessage').map((c) => c.message), [
      "Team plugins: MCP server alpha has a version you haven't accepted. Tick it (its plugin or skill first, if that is off) before renaming full.",
    ]);
    await hook.check(`plugin:${FULL}`, true);
    await t.idle();
    assert.deepEqual(hook.paused(key).map((p) => p.id), ['acme:full/mcp/alpha']);
    assert.ok(!mcp().includes('alpha-9'));
    await hook.check(ALPHA, true);
    await t.idle();
    assert.deepEqual(hook.paused(key), []);
    assert.ok(mcp().includes('alpha-9'));

    t.step('the same on a branch where the plugin has another name');
    await vscode.commands.executeCommand('teamPlugins.resetProjectCustomizations');
    await t.waitFor(() => !hook.registrations()[FULL], 'full to be off again');
    await t.idle();
    await must(t.git(['pull', '-q'], work), 'pull');
    await push({ 'full/mcp.json': servers(10, 2) }, ALICE, 'Change alpha once more');
    await syncNow();
    const pinned = `${clone}+0badcafe`;
    await must(t.git(['clone', '-q', '-b', 'main', data.bare, pinned]), 'clone');
    fs.renameSync(path.join(pinned, 'full'), path.join(pinned, 'pinned'));
    const market = path.join(pinned, '.cursor-plugin', 'marketplace.json');
    fs.writeFileSync(market, fs.readFileSync(market, 'utf8').replaceAll('full', 'pinned'));
    const manifest = path.join(pinned, 'pinned', '.cursor-plugin', 'plugin.json');
    fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replaceAll('full', 'pinned'));
    await must(t.git(['add', '-A'], pinned), 'add');
    await must(t.git([...ALICE, 'commit', '-q', '-m', 'Another name on this branch'], pinned), 'commit');
    const choices = JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    choices.projects['another-project'] = { enabled: ['acme:pinned'], excluded: [] };
    fs.writeFileSync(setupFile, JSON.stringify(choices));
    await t.idle();
    await hook.check(`plugin:${FULL}`, true);
    await t.idle();
    assert.deepEqual(hook.paused(key).map((p) => p.id), ['acme:full/mcp/alpha']);
    assert.ok(!mcp().includes('alpha-10'));
  },
};
