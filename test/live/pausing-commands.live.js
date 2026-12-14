'use strict';

// Pausing (request 60) with the commands the user starts: Commit and push, Merge default branch, Discard local changes and
// a branch switch go ahead without a question, pause what a teammate changed, say so once, and the changed code stays out of
// the registered copy until its tick. Going back to a branch whose versions were accepted pauses nothing.

const fs = require('fs');
const path = require('path');
const { commitAll, git, makePlugin, writeFile } = require('../helpers');
const { readHooks } = require('../../lib/hooks');

const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];
const FULL = 'acme:full';
const servers = (alpha, beta = 1) =>
  JSON.stringify({ mcpServers: { alpha: { url: `http://127.0.0.1:9/alpha-${alpha}` }, beta: { url: `http://127.0.0.1:9/beta-${beta}` } } });
const hooks = (v) => JSON.stringify({ version: 1, hooks: { sessionEnd: [{ command: `echo fixture hook ${v}` }] } });

module.exports = {
  timeoutSec: 240,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'seed');
    const bare = path.join(ctx.repos, 'team.git');
    writeFile(seed, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'acme', plugins: [{ name: 'full', source: './full' }] }));
    makePlugin(seed, 'full', { skills: ['check'], extra: { 'mcp.json': servers(1), 'hooks/hooks.json': hooks(1) } });
    git(['init', '-q', '-b', 'main'], seed);
    commitAll(seed, 'Initial plugins');
    git(['branch', 'stable'], seed);
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    const url = ctx.url(bare);
    return {
      settings: { 'teamPlugins.repositories': [{ url, branch: 'stable' }], 'teamPlugins.enabled': [FULL] },
      data: { bare, url },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const ALPHA = `${FULL}/mcp/alpha`;
    const BETA = `${FULL}/mcp/beta`;
    const HOOKS = `${FULL}/hooks`;
    const mcp = () => fs.readFileSync(path.join(hook.registrations()[FULL], 'mcp.json'), 'utf8');
    const push = async (branch, files) => {
      const dir = path.join(path.dirname(data.bare), `work-${branch}`);
      const must = async (args, cwd) => {
        const r = await t.git(args, cwd);
        assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
      };
      if (!fs.existsSync(dir)) {
        await must(['clone', '-q', '-b', branch, data.bare, dir], path.dirname(data.bare));
      }
      await must(['pull', '-q'], dir);
      for (const [rel, text] of Object.entries(files)) {
        writeFile(dir, rel, text);
      }
      await must(['add', '-A'], dir);
      await must([...ALICE, 'commit', '-q', '-m', 'Change code'], dir);
      await must(['push', '-q', 'origin', branch], dir);
    };
    // after a command: exactly `ids` are paused, one message says so, and no question was asked
    const paused = async (key, ids, what) => {
      await t.waitFor(() => hook.paused(key).length === ids.length, `${what} to pause ${ids}`, 60000);
      await t.idle();
      assert.deepEqual(hook.paused(key).map((p) => p.id), ids);
      const said = t.messages('showInformationMessage').filter((c) => /paused until you review/.test(c.message));
      assert.equal(said.length, 1, JSON.stringify(t.messages()));
      assert.ok(said[0].buttons.includes('Show'));
      assert.ok(!t.messages('showInformationMessage').some((c) => /will pause/.test(c.message)), `${what} asked`);
    };
    const tick = async (key, id) => {
      await hook.check(`item:${id}`, true);
      await t.idle();
      assert.deepEqual(hook.paused(key), []);
    };
    const follow = (branch) =>
      vscode.workspace.getConfiguration('teamPlugins').update('repositories', [{ url: data.url, branch }], vscode.ConfigurationTarget.Global);

    t.step('start: the repository follows stable, nothing is paused');
    await t.waitFor(() => hook.registrations()[FULL], 'full registered', 60000);
    await t.idle();
    const { key } = hook.states()[0];
    const clone = t.cloneDir(key);
    assert.deepEqual(hook.paused(key), []);

    t.step('Commit and push brings a teammate\'s server change: it pauses');
    await push('stable', { 'full/mcp.json': servers(2) });
    const skill = path.join(clone, 'full', 'skills', 'check', 'SKILL.md');
    fs.appendFileSync(path.join(hook.registrations()[FULL], 'skills', 'check', 'SKILL.md'), '\nown edit\n');
    await t.waitFor(() => fs.readFileSync(skill, 'utf8').includes('own edit'), 'the edit in the clone');
    await t.idle();
    hook.clearCalls();
    hook.respond((c) => (c.kind === 'showInputBox' && /^Commit message for your changes to/.test(c.prompt) ? 'Own edit' : undefined));
    await vscode.commands.executeCommand('teamPlugins.commitAndPush', { repo: key });
    await paused(key, [ALPHA], 'Commit and push');
    assert.equal((await t.git(['--git-dir', data.bare, 'log', '-1', '--format=%s', 'stable'])).stdout, 'Own edit');
    assert.ok(!mcp().includes('alpha-2'));
    await tick(key, ALPHA);
    assert.ok(mcp().includes('alpha-2'));

    t.step('Merge default branch brings a teammate\'s hook change: it pauses, although the merge is the user\'s');
    await push('main', { 'full/hooks/hooks.json': hooks(2) });
    await vscode.commands.executeCommand('teamPlugins.syncNow'); // the clone learns the new main
    await t.idle();
    assert.deepEqual(hook.paused(key), []);
    hook.clearCalls();
    hook.respond((c) => (c.kind === 'showWarningMessage' && c.buttons.includes('Merge and push') ? 'Merge and push' : undefined));
    await vscode.commands.executeCommand('teamPlugins.mergeDefault', { repo: key });
    await paused(key, [HOOKS], 'Merge default branch');
    assert.deepEqual(readHooks(hook.registrations()[FULL]).events, []);
    await tick(key, HOOKS);
    assert.deepEqual(readHooks(hook.registrations()[FULL]).events, ['sessionEnd']);

    t.step('Discard local changes moves the clone to the team\'s version: it pauses');
    fs.appendFileSync(skill, '\nto discard\n');
    await t.waitFor(() => t.find(`changes:${key}`) || hook.states()[0].changes?.files?.length > 0, 'the local change in the view');
    await t.idle();
    await push('stable', { 'full/mcp.json': servers(3) });
    hook.clearCalls();
    hook.respond((c) => (c.kind === 'showWarningMessage' && c.buttons.includes('Discard') ? 'Discard' : undefined));
    await vscode.commands.executeCommand('teamPlugins.discardLocalChanges', { repo: key });
    await paused(key, [ALPHA], 'Discard local changes');
    assert.ok(!fs.readFileSync(skill, 'utf8').includes('to discard'));
    assert.ok(!mcp().includes('alpha-3'));
    await tick(key, ALPHA);
    assert.ok(mcp().includes('alpha-3'));

    t.step('a branch switch pauses what this branch alone changed');
    await push('main', { 'full/mcp.json': servers(1, 9) });
    hook.clearCalls();
    hook.respond(() => undefined);
    await follow('main');
    await paused(key, [BETA], 'the branch switch');
    assert.ok(mcp().includes('alpha-1') && !mcp().includes('beta-9'), mcp());
    await tick(key, BETA);
    assert.ok(mcp().includes('beta-9'));

    t.step('back and forth between two accepted branches: nothing pauses');
    for (const [branch, alpha] of [['stable', 'alpha-3'], ['main', 'alpha-1']]) {
      hook.clearCalls();
      await follow(branch);
      await t.waitFor(() => mcp().includes(alpha), `the copy of ${branch}`, 60000);
      await t.idle();
      assert.deepEqual(hook.paused(key), []);
      assert.ok(!t.messages('showInformationMessage').some((c) => /paused until you review/.test(c.message)));
    }
  },
};
