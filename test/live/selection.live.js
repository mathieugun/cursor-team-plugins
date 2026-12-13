'use strict';

// Ticking and unticking items changes the files of the registered copy. A repository lock defers the first build and
// later projection changes (a registered copy keeps running meanwhile), with the latest selection applied on retry.
// A copy that fails doesn't block the repository's other plugins, an unsent edit of a plugin that is unticked becomes a
// conflict, and a plugin folder deleted from a holder comes back.

const fs = require('fs');
const path = require('path');

module.exports = {
  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: { 'teamPlugins.repositories': [url], 'teamPlugins.enabled': ['team-test:review'] },
      data: { bare: url },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    t.step('wait for review to be registered');
    const registration = () => hook.registrations()['team-test:review'];
    const copy = await t.waitFor(registration, 'review registered', 60000);
    await t.idle();
    const key = hook.states()[0].key;
    const source = path.join(t.cloneDir(key), 'review');
    const holder = path.dirname(copy);
    const filteredRoot = path.dirname(holder);
    const lockFile = path.join(hook.storage, 'locks', `${key}.lock`);
    const lock = () => fs.writeFileSync(lockFile, 'held-by-live-test');
    const unlock = () => fs.rmSync(lockFile, { force: true });
    const contents = () => fs.readdirSync(filteredRoot).sort();
    const exists = (rel) => fs.existsSync(path.join(copy, rel));
    const unticked = (rel) => t.find(`item:team-test:review/${rel}`)?.checked === false;
    const readMcp = (dir) => fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8');
    const securityCheck = 'skills/security-check/SKILL.md';
    const rule = 'rules/style.mdc';
    const command = 'commands/review-pr.md';
    const agent = 'agents/reviewer.md';
    assert.ok(copy.includes(`${path.sep}filtered${path.sep}`), copy);
    assert.ok(exists(securityCheck));
    assert.equal(readMcp(copy), readMcp(source));

    t.step('defer the first copy of docs while the repository lock is held, then retry');
    const beforeDocs = contents();
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    lock();
    try {
      await hook.check('plugin:team-test:docs', true);
      assert.equal(hook.registrations()['team-test:docs'], undefined);
      assert.deepEqual(contents(), beforeDocs);
    } finally {
      unlock();
    }
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered');
    await t.waitFor(() => /Registered extension plugin: docs from /.test(t.pluginsLog()), 'Cursor registered docs');

    t.step('untick the security-check skill');
    await hook.check('item:team-test:review/skills/security-check', false);
    await t.idle();
    assert.equal(registration(), copy);
    t.step('check the copy');
    assert.ok(exists('skills/code-review/SKILL.md'));
    assert.ok(!exists(securityCheck));
    assert.ok(fs.existsSync(path.join(source, securityCheck)));
    const record = JSON.parse(fs.readFileSync(path.join(holder, '.team-plugins-sync.json'), 'utf8'));
    assert.equal(record.source, source);
    assert.equal(record.note, 'README.md');
    const note = fs.readFileSync(path.join(holder, record.note), 'utf8');
    assert.match(note, /^# Editing this plugin copy/m);
    assert.ok(note.includes('review') && note.includes('team-test') && note.includes(source), note);

    t.step('check the tree and the settings');
    assert.ok(!exists(record.note));
    assert.ok(!fs.existsSync(path.join(source, record.note)));
    const review = t.find('plugin:team-test:review');
    assert.equal(review.checked, false);
    assert.equal(review.icon, 'pie-chart');
    const excluded = vscode.workspace.getConfiguration('teamPlugins').get('excluded');
    assert.ok(excluded.includes('team-test:review/skills/security-check'), JSON.stringify(excluded));

    t.step('check what Cursor registered');
    const want = `Registered extension plugin: review from ${copy}`;
    const lower = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    await t.waitFor(() => lower(t.pluginsLog()).includes(lower(want)), 'Cursor registered the copy of review');

    t.step('untick and re-enable one MCP server at the same path');
    await hook.check('item:team-test:review/mcp/tickets', false);
    await t.idle();
    assert.equal(registration(), copy);
    assert.deepEqual(Object.keys(JSON.parse(readMcp(copy)).mcpServers), ['lint']);
    await hook.check('item:team-test:review/mcp/tickets', true);
    await t.idle();
    assert.equal(registration(), copy);
    assert.equal(readMcp(copy), readMcp(source));

    t.step('defer a projection change while the repository lock is held, then retry');
    const before = contents();
    lock();
    try {
      await hook.check('item:team-test:review/rules/style.mdc', false);
      await t.waitFor(() => unticked(rule), 'the tree shows the rule unticked');
      // longer than one retry (2 s): the copy keeps its files and stays registered while the lock is held
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal(registration(), copy);
      assert.ok(exists(rule));
      assert.deepEqual(contents(), before);
    } finally {
      unlock();
    }
    await t.waitFor(() => registration() === copy && !exists(rule), 'review registered with the rule excluded');

    t.step('while the lock is held, the latest selection wins');
    lock();
    try {
      await hook.check('item:team-test:review/agents/reviewer.md', false);
      await t.waitFor(() => unticked(agent), 'the tree shows the agent unticked');
      await hook.check('item:team-test:review/commands/review-pr.md', false);
      await hook.check('item:team-test:review/agents/reviewer.md', true);
      await t.waitFor(() => unticked(command), 'the tree shows the command unticked');
      // longer than one retry (2 s): still nothing is built while the lock is held, and review stays registered
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal(registration(), copy);
      assert.ok(exists(command) && exists(agent));
      assert.deepEqual(contents(), before);
    } finally {
      unlock();
    }
    await t.waitFor(() => registration() === copy && !exists(command), 'review registered with the latest selection');
    await t.idle();
    assert.ok(exists(agent));
    assert.ok(!exists(rule));
    assert.deepEqual(contents(), before);

    t.step('ticking the whole plugin replaces a deferred projection');
    lock();
    try {
      await hook.check('item:team-test:review/agents/reviewer.md', false);
      await t.waitFor(() => unticked(agent), 'the tree shows the agent unticked');
      await hook.check('plugin:team-test:review', true);
      await t.waitFor(() => !unticked(agent), 'the tree shows the whole plugin ticked');
      assert.equal(registration(), copy);
      assert.ok(exists(agent) && !exists(rule));
      assert.deepEqual(contents(), before);
    } finally {
      unlock();
    }
    await t.waitFor(() => registration() === copy && exists(rule), 'review registered with the whole selection');
    await t.idle();
    assert.ok([securityCheck, rule, command, agent].every(exists));
    assert.deepEqual(contents(), before);

    const docs = hook.registrations()['team-test:docs'];
    const docsRel = 'skills/write-readme/SKILL.md';
    const docsSkill = path.join(docs, docsRel);
    const docsSource = path.join(t.cloneDir(key), 'docs', docsRel);
    assert.ok(fs.existsSync(docsSkill));

    t.step('a copy that fails blocks no other plugin of the repository');
    await hook.check('item:team-test:review/skills/security-check', false);
    await hook.check('item:team-test:review/rules/style.mdc', false);
    await t.idle();
    const link = path.join(copy, 'skills', 'security-check');
    fs.symlinkSync(path.join(copy, 'rules'), link, process.platform === 'win32' ? 'junction' : 'dir');
    await hook.check('item:team-test:review/rules/style.mdc', true); // an apply that turns nothing off
    await t.waitFor(() => /Plugin copies not updated: team-test:review /.test(hook.status().tooltip), 'the status bar names review');
    assert.equal(registration(), copy);
    const edited = `${fs.readFileSync(docsSkill, 'utf8')}\nEdited in the copy.\n`;
    fs.writeFileSync(docsSkill, edited);
    await t.waitFor(() => fs.readFileSync(docsSource, 'utf8') === edited, 'the edit of docs in the clone');
    fs.unlinkSync(link);
    await t.waitFor(() => !/Plugin copies not updated/.test(hook.status().tooltip), 'the warning gone', 60000);
    await t.idle();

    t.step('unticking a whole plugin keeps an edit that was not sent yet');
    const unsent = `${edited}Not sent.\n`;
    lock();
    try {
      fs.writeFileSync(docsSkill, unsent);
      await hook.check('plugin:team-test:docs', false);
      await t.waitFor(() => !hook.registrations()['team-test:docs'], 'docs unregistered');
    } finally {
      unlock();
    }
    const conflictId = `conflict:${path.dirname(docs)}|${docsRel}`;
    await t.waitFor(() => t.find(conflictId), 'the unsent edit among the conflicts', 60000);
    assert.equal(fs.readFileSync(docsSource, 'utf8'), edited);
    hook.respond((c) => (c.modal && c.buttons.includes('Keep copy version') ? 'Keep copy version' : undefined));
    const node = { kind: 'conflict', rel: docsRel, holder: path.dirname(docs), plugin: 'docs' };
    await vscode.commands.executeCommand('teamPlugins.keepCopyVersion', node);
    await t.idle();
    assert.equal(fs.readFileSync(docsSource, 'utf8'), unsent);
    assert.equal(t.find(conflictId), undefined);
    await hook.check('plugin:team-test:docs', true);
    await t.waitFor(() => hook.registrations()['team-test:docs'] === docs, 'docs registered again');
    await t.idle();
    assert.equal(fs.readFileSync(docsSkill, 'utf8'), unsent);

    t.step('a plugin folder deleted from a holder comes back');
    await hook.check('plugin:team-test:docs', false);
    await t.waitFor(() => !hook.registrations()['team-test:docs'], 'docs unregistered');
    await t.idle();
    await t.waitFor(() => {
      try {
        fs.rmSync(docs, { recursive: true, force: true });
        return true;
      } catch (err) {
        if (err.code === 'EPERM') {
          return false;
        }
        throw err;
      }
    }, 'the plugin folder of docs deleted');
    assert.ok(!fs.existsSync(docs));
    await hook.check('plugin:team-test:docs', true);
    await t.waitFor(() => hook.registrations()['team-test:docs'] === docs && fs.existsSync(docsSkill), 'docs back in its holder');
  },
};
