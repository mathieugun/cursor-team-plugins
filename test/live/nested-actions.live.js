'use strict';

// Default commands and agents in subfolders have their own flat rows, selection, tooltips and rename records.

const fs = require('fs');
const path = require('path');
const { commitAll, git, makePlugin, writeFile } = require('../helpers');

const PLUGIN = 'team-test:tools';
const COMMAND = `${PLUGIN}/commands/build/ci/run.markdown`;
const RENAMED = `${PLUGIN}/commands/build/ci/verify.markdown`;
const AGENT = `${PLUGIN}/agents/build/ci/helper.md`;
const item = (id) => `item:${id}`;

module.exports = {
  timeoutSec: 120,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'seed');
    const bare = path.join(ctx.repos, 'team.git');
    writeFile(seed, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'team-test', plugins: [{ name: 'tools', source: './tools' }] }));
    makePlugin(seed, 'tools', {
      extra: {
        'rules/style.mdc': '---\nalwaysApply: true\n---\nUse clear names.\n',
        'commands/build/ci/run.markdown': '---\nname: run\ndescription: Run the project checks.\n---\nRun tests.\n',
        'commands/help.md': 'Explain build.\n',
        'agents/build/ci/helper.md': '---\ndescription: Help with builds.\n---\nReview logs.\n',
        'agents/summary.md': '---\ndescription: Summarize a report.\n---\nMake a summary.\n',
      },
    });
    git(['init', '-q', '-b', 'main'], seed);
    commitAll(seed, 'Plugin with nested commands and agents');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    return {
      settings: {
        'teamPlugins.repositories': [{ url: ctx.url(bare), branch: 'main' }],
        'teamPlugins.enabled': [PLUGIN],
      },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const config = () => vscode.workspace.getConfiguration('teamPlugins');
    const registration = () => hook.registrations()[PLUGIN];
    const lower = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    const registeredByCursor = (dir) => lower(t.pluginsLog()).includes(lower(`Registered extension plugin: tools from ${dir}`));

    t.step('check flat rows and the item and per-chat estimates');
    const registered = await t.waitFor(registration, 'tools registered', 60000);
    await t.idle();
    const plugin = t.find(`plugin:${PLUGIN}`);
    assert.deepEqual(plugin.children.map((c) => [c.id, c.label]), [
      [item(`${PLUGIN}/rules/style.mdc`), 'style'],
      [item(COMMAND), 'build/ci/run'],
      [item(`${PLUGIN}/commands/help.md`), 'help'],
      [item(AGENT), 'build/ci/helper'],
      [item(`${PLUGIN}/agents/summary.md`), 'summary'],
    ]);
    assert.match(t.find(item(COMMAND)).tooltip, /When run \(~3 tokens of instructions\)/);
    assert.match(t.find(item(AGENT)).tooltip, /When launched \(~3 tokens of instructions\)/);
    assert.match(plugin.tooltip, /In every chat: ~4 tokens \(1 always-applied rule ~4\)/);
    assert.match(hook.status().tooltip, /In every chat: ~4 tokens \(1 always-applied rule ~4\)/);
    assert.equal(hook.viewDescription(), '~4 tokens per chat');

    t.step('untick the nested command and check the registered copy');
    await hook.check(item(COMMAND), false);
    await t.idle();
    assert.equal(registration(), registered);
    await t.waitFor(() => registeredByCursor(registered), 'Cursor registered the copy');
    assert.equal(t.find(item(COMMAND)).checked, false);
    assert.deepEqual(config().get('excluded'), [COMMAND]);
    assert.ok(!fs.existsSync(path.join(registered, 'commands/build/ci/run.markdown')));
    assert.ok(fs.existsSync(path.join(registered, 'agents/build/ci/helper.md')));
    assert.equal(hook.viewDescription(), '~4 tokens per chat');

    t.step('rename the excluded command and check its nested ID in settings and the record');
    const prompt = 'New name for the command build/ci/run';
    hook.respond((c) => (c.kind === 'showInputBox' && c.prompt === prompt ? 'verify' : undefined));
    await vscode.commands.executeCommand('teamPlugins.rename', { kind: 'command', key: COMMAND });
    await t.idle();
    const input = t.messages('showInputBox').find((c) => c.prompt === prompt);
    assert.equal(input.value, 'run');
    assert.deepEqual(config().get('excluded'), [RENAMED]);
    assert.equal(t.find(item(RENAMED)).label, 'build/ci/verify');
    assert.equal(t.find(item(RENAMED)).checked, false);
    assert.ok(!t.find(item(COMMAND)));
    const clone = t.cloneDir();
    assert.equal(registration(), registered);
    assert.ok(!fs.existsSync(path.join(clone, 'tools', 'commands/build/ci/run.markdown')));
    assert.ok(!fs.existsSync(path.join(registered, 'commands/build/ci/verify.markdown')));
    assert.match(fs.readFileSync(path.join(clone, 'tools', 'commands/build/ci/verify.markdown'), 'utf8'), /^name: verify$/m);
    const market = JSON.parse(fs.readFileSync(path.join(clone, '.cursor-plugin/marketplace.json'), 'utf8'));
    assert.deepEqual(market.renamed, { 'tools/commands/build/ci/run.markdown': 'tools/commands/build/ci/verify.markdown' });

    t.step('tick the renamed command in the same registered copy');
    await hook.check(item(RENAMED), true);
    await t.idle();
    assert.equal(registration(), registered);
    assert.match(fs.readFileSync(path.join(registered, 'commands/build/ci/verify.markdown'), 'utf8'), /^name: verify$/m);
    assert.equal(t.find(item(RENAMED)).checked, true);
    assert.deepEqual(config().get('excluded'), []);
    t.noSpinner();
  },
};
