'use strict';

// Convert to OpenCode (request 73): the files a conversion writes in a managed clone, a local clone and a draft, their
// states on the rows and in Problems, a hand edit kept and replaced, Mark as up to date and Rename. A plugin without
// opencode/ looks the same as before, and Cursor still runs each server once.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

module.exports = {
  timeoutSec: 200,

  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    // servers with names of this scenario alone: Cursor names a server's log after it, and the runner only lists new logs
    const work = path.join(ctx.repos, 'work');
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: work });
    execFileSync('git', ['clone', '-q', url, work]);
    const mcpServers = { convlint: { url: 'http://127.0.0.1:9/lint' }, convtickets: { url: 'http://127.0.0.1:9/tickets' } };
    fs.writeFileSync(path.join(work, 'review', 'mcp.json'), JSON.stringify({ mcpServers }, null, 2));
    git('commit', '-q', '-a', '-m', 'servers');
    git('push', '-q');
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'local.git'), { name: 'local-team' });
    const local = path.join(ctx.repos, 'local-team');
    execFileSync('git', ['clone', '-q', bare, local]);
    return {
      settings: {
        'teamPlugins.repositories': [url],
        'teamPlugins.localRepositories': [local],
        'teamPlugins.enabled': ['team-test:review', 'team-test:docs'],
      },
      data: { local },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const read = (file) => fs.readFileSync(file, 'utf8');
    const run = async (command, node) => {
      hook.clearCalls();
      await vscode.commands.executeCommand(command, node);
      await t.idle();
    };
    const convert = (kind, key) => run('teamPlugins.convertToOpenCode', { kind, key });
    const said = (text) =>
      t.waitFor(
        () => hook.calls().find((c) => /^show(Information|Warning|Error)Message$/.test(c.kind) && c.message.includes(text)),
        `the message "${text}" (got ${JSON.stringify(hook.calls().map((c) => c.message))})`,
      );
    const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((tab) => tab.label);
    const problemsOf = (file) =>
      Object.entries(hook.diagnostics())
        .filter(([f]) => fs.existsSync(f) && fs.realpathSync(f) === fs.realpathSync(file))
        .flatMap(([, list]) => list.map((d) => `${d.severity}: ${d.message}`));
    const AGENT = 'item:team-test:review/agents/reviewer.md';
    const SERVER = 'item:team-test:review/mcp/convlint';

    t.step('wait for the plugins to be registered');
    const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered', 60000);
    await t.idle();
    const state = hook.states().find((s) => fs.existsSync(path.join(t.cloneDir(s.key), 'review')));
    const clone = t.cloneDir(state.key);
    const plugin = path.join(clone, 'review');
    const version = path.join(plugin, 'opencode', 'agents', 'reviewer.md');
    const servers = path.join(plugin, 'opencode', 'mcp.json');
    const record = path.join(plugin, 'opencode', 'converted.json');
    const source = path.join(plugin, 'agents', 'reviewer.md');
    const docs = () => JSON.stringify(t.find('plugin:team-test:docs'));
    const docsBefore = docs();
    assert.ok(docsBefore, 'no docs row');
    assert.equal(t.find(AGENT).contextValue, 'child.convertible');
    assert.equal(t.find(SERVER).contextValue, 'child.convertible');
    assert.equal(t.find('item:team-test:review/skills/code-review').contextValue, 'child');
    const serverLogs = () => t.mcpLogs().filter((n) => /-conv(lint|tickets)\./.test(n)).sort();
    await t.waitFor(() => serverLogs().length === 2, `the two servers of review (got ${serverLogs().join()})`, 60000);
    const logsBefore = serverLogs();

    t.step('convert the plugin: the files are local changes, without a problem');
    hook.respond((c) => (c.kind === 'showInformationMessage' && c.buttons.includes('Show changes') ? 'Show changes' : undefined));
    await convert('plugin', 'team-test:review');
    const message = await said('Converted to OpenCode: agent reviewer, server convlint, server convtickets.');
    assert.ok(message.message.includes('Local changes'), message.message);
    assert.match(read(version), /^---\nname: reviewer\n/);
    assert.deepEqual(Object.keys(JSON.parse(read(servers)).servers), ['convlint', 'convtickets']);
    assert.ok(fs.existsSync(record));
    assert.equal((await t.git(['log', '--oneline', 'origin/main..HEAD'], clone)).stdout, '', 'nothing is committed');
    await t.waitFor(() => t.find(`changes:${state.key}`), 'the Local changes node');
    await t.waitFor(() => tabs().some((label) => label.includes('converted to OpenCode')), `the diff of the files (tabs: ${tabs().join()})`);
    assert.ok(!t.find(AGENT).description.includes('problem'), t.find(AGENT).description);
    assert.equal(hook.registrations()['team-test:review'], registered);
    assert.equal(docs(), docsBefore, 'a plugin without opencode/ looks as it did');
    assert.deepEqual(serverLogs(), logsBefore, 'Cursor runs each server once');
    await t.waitFor(() => fs.existsSync(path.join(registered, 'skills', 'code-review', 'SKILL.md')), 'the registered folder');

    t.step('a second conversion writes nothing');
    hook.respond(() => undefined);
    const times = () => [version, servers, record].map((f) => fs.statSync(f).mtimeMs);
    const before = times();
    await convert('plugin', 'team-test:review');
    await said('Nothing to convert.');
    assert.deepEqual(times(), before);

    t.step('a changed agent is outdated: a warning on the row and in Problems');
    fs.writeFileSync(source, read(source).replace('Review the diff', 'Review every line of the diff'));
    await t.waitFor(() => t.find(AGENT)?.contextValue === 'child.convertible.outdated', 'the outdated row', 30000);
    await t.idle();
    assert.ok(t.find(AGENT).tooltip.includes('OpenCode version outdated'), t.find(AGENT).tooltip);
    assert.ok(problemsOf(version).some((p) => p.startsWith('warning: OpenCode version outdated')), JSON.stringify(hook.diagnostics()));

    t.step('a hand edit: closing the question writes nothing, then keep it');
    const edited = read(version).replace('mode: subagent', 'mode: subagent\nsteps: 3');
    fs.writeFileSync(version, edited);
    await t.idle();
    const recorded = read(record);
    await convert('agent', 'team-test:review/agents/reviewer.md');
    await said("isn't the one last converted");
    assert.equal(read(version), edited);
    assert.equal(read(record), recorded);
    assert.ok(tabs().includes('reviewer: your OpenCode version ↔ converted'), tabs().join());
    hook.respond((c) => (c.buttons?.includes('Keep it') ? 'Keep it' : undefined));
    await convert('agent', 'team-test:review/agents/reviewer.md');
    await said('(your version kept)');
    assert.equal(read(version), edited);
    await t.waitFor(() => t.find(AGENT)?.contextValue === 'child.convertible', 'the row up to date', 30000);

    t.step('a later change asks again: replace it');
    fs.writeFileSync(source, read(source).replace('every line', 'each line'));
    await t.waitFor(() => t.find(AGENT)?.contextValue === 'child.convertible.outdated', 'the outdated row', 30000);
    hook.respond((c) => (c.buttons?.includes('Replace it') ? 'Replace it' : undefined));
    await convert('agent', 'team-test:review/agents/reviewer.md');
    await said('Converted to OpenCode: agent reviewer.');
    assert.match(read(version), /each line/);
    assert.ok(!read(version).includes('steps'));

    t.step('mark a server as up to date');
    hook.respond(() => undefined);
    const mcp = path.join(plugin, 'mcp.json');
    fs.writeFileSync(mcp, read(mcp).replace('9/lint', '9/lint2'));
    await t.waitFor(() => t.find(SERVER)?.contextValue === 'child.convertible.outdated', 'the outdated server', 30000);
    const serversBefore = read(servers);
    await run('teamPlugins.markOpenCodeUpToDate', { kind: 'mcp', key: 'team-test:review/mcp/convlint' });
    await said('Marked the OpenCode version of convlint as up to date.');
    assert.equal(read(servers), serversBefore);
    await t.waitFor(() => t.find(SERVER)?.contextValue === 'child.convertible', 'the server up to date', 30000);

    t.step('rename the agent: its OpenCode version follows');
    hook.respond((c) => (c.kind === 'showInputBox' && c.prompt === 'New name for the agent reviewer' ? 'auditor' : undefined));
    await run('teamPlugins.rename', { kind: 'agent', key: 'team-test:review/agents/reviewer.md' });
    const renamed = path.join(plugin, 'opencode', 'agents', 'auditor.md');
    assert.ok(!fs.existsSync(version));
    assert.match(read(renamed), /^name: auditor$/m);
    assert.deepEqual(Object.keys(JSON.parse(read(record)).agents), ['auditor.md']);
    await t.waitFor(() => t.find('item:team-test:review/agents/auditor.md')?.contextValue === 'child.convertible', 'the renamed row');
    assert.equal(docs(), docsBefore);

    t.step('a local clone: the files, and no commit');
    hook.respond(() => undefined);
    const { local } = t.data;
    const head = (await t.git(['rev-parse', 'HEAD'], local)).stdout;
    await convert('plugin', 'local-team:review');
    const localMessage = await said('Converted to OpenCode');
    assert.ok(localMessage.message.includes('your own git tools'), localMessage.message);
    assert.deepEqual(localMessage.buttons, ['Show changes']);
    assert.equal((await t.git(['rev-parse', 'HEAD'], local)).stdout, head);
    assert.equal((await t.git(['diff', '--cached', '--name-only'], local)).stdout, '');
    assert.match((await t.git(['status', '--porcelain', '-uall'], local)).stdout, /review\/opencode\/agents\/reviewer\.md/);

    t.step('a draft: the files stay with it');
    const draft = path.join(hook.storage, '.cursor', 'plugins', 'drafts', 'notes');
    const write = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(draft, rel)), { recursive: true });
      fs.writeFileSync(path.join(draft, rel), text);
    };
    write('.cursor-plugin/plugin.json', JSON.stringify({ name: 'notes' }));
    write('agents/g.md', '---\nname: g\ndescription: An agent.\nmodel: fast-1\n---\nagent\n');
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.waitFor(() => t.find('item:drafts:notes/agents/g.md'), 'the draft agent', 30000);
    await t.idle();
    await convert('plugin', 'drafts:notes');
    const draftMessage = await said('Converted to OpenCode: agent g.');
    assert.ok(draftMessage.message.includes('Move to a repository'), draftMessage.message);
    assert.ok(draftMessage.message.includes('model: fast-1'), draftMessage.message);
    assert.deepEqual(draftMessage.buttons, []);
    assert.ok(fs.existsSync(path.join(draft, 'opencode', 'agents', 'g.md')));
    assert.deepEqual(t.messages('showErrorMessage'), []);
    t.noSpinner();
  },
};
