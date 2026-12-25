'use strict';

// Partly ticked plugins of a local clone and of a draft: one registered copy whatever is ticked, edits both ways, an edit
// held in the copy (the watcher has not sent it yet) when its item is unticked or the last item ticked, a conflict of a
// plugin that then runs in place, Compare from an old notification, a sync record that can't be written, a branch switched
// by hand, and a folder nobody can open.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const IDENTITY = ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false'];
const NORMAL = { applyMs: 200, copyMs: 100 };
const HELD = { applyMs: 200, copyMs: 60000 };
const HOOKS = JSON.stringify({ version: 1, hooks: { sessionEnd: [{ command: 'echo end' }] } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const write = (dir, rel, text) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

module.exports = {
  timeoutSec: 300,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'local.git'), { name: 'local-team' });
    const local = path.join(ctx.repos, 'local-team');
    const git = (...args) => execFileSync('git', [...IDENTITY, ...args], { cwd: local });
    execFileSync('git', ['clone', '-q', bare, local]);
    write(local, 'review/hooks/hooks.json', HOOKS);
    git('add', '-A');
    git('commit', '-q', '-m', 'add hooks');
    git('checkout', '-q', '-b', 'other');
    fs.appendFileSync(path.join(local, 'review', 'rules', 'style.mdc'), '\nOn the other branch.\n');
    fs.rmSync(path.join(local, 'review', 'commands', 'review-pr.md'));
    write(local, 'review/skills/code-review/other.md', 'Only on the other branch.\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'other branch');
    git('checkout', '-q', 'main');
    return {
      settings: {
        'teamPlugins.localRepositories': [local],
        'teamPlugins.enabled': ['local-team:review', 'drafts:notes'],
        'teamPlugins.excluded': ['local-team:review/skills/security-check', 'drafts:notes/skills/b'],
      },
      data: { local },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const { local } = t.data;
    const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    const registered = (name) => hook.registrations()[name];
    const copyOf = (name) =>
      t.waitFor(
        () => (registered(name)?.includes(`${path.sep}filtered${path.sep}`) ? registered(name) : null),
        `${name} registered from a copy`,
        60000,
      );
    const real = (p) => fs.realpathSync(p);
    const tick = async (id, checked, done, what) => {
      await hook.check(`item:${id}`, checked);
      await t.waitFor(done, what, 30000);
    };
    const check = async (...args) => {
      await tick(...args);
      await t.idle();
    };
    const clean = async () => (await t.git(['status', '--porcelain'], local)).stdout === '';
    const conflictNode = (rel) =>
      hook
        .tree()
        .flatMap((n) => [n, ...n.children])
        .flatMap((n) => (n.id.startsWith('conflicts:') ? n.children : []))
        .find((n) => n.id.endsWith(`|${rel}`));
    const resolve = async (node, plugin, button) => {
      const [, holder, rel] = /^conflict:(.+)\|(.+)$/.exec(node.id);
      hook.respond((c) => (c.modal && c.buttons.includes(button) ? button : undefined));
      const command = button === 'Keep copy version' ? 'teamPlugins.keepCopyVersion' : 'teamPlugins.keepRepositoryVersion';
      await vscode.commands.executeCommand(command, { kind: 'conflict', rel, holder, plugin });
      hook.respond(() => undefined);
      await t.idle();
    };
    // a held edit: the watcher's event only starts a timer of a minute, so the apply of a tick is what meets it
    const hold = async (file, text) => {
      hook.debounce(HELD);
      fs.writeFileSync(file, text);
      await sleep(500);
    };
    // ends the held timer, which `idle` waits for: an event in a copy that stays active replaces it with a short one
    const release = async (copy) => {
      hook.debounce(NORMAL);
      const manifest = path.join(copy, '.cursor-plugin', 'plugin.json');
      fs.writeFileSync(manifest, fs.readFileSync(manifest));
      await t.idle();
    };

    t.step('a partly ticked plugin of a local clone and of a draft run from copies');
    const drafts = path.join(hook.storage, '.cursor', 'plugins', 'drafts');
    const draft = path.join(drafts, 'notes');
    write(draft, '.cursor-plugin/plugin.json', JSON.stringify({ name: 'notes' }));
    for (const name of ['a', 'b']) {
      write(draft, `skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Skill ${name}.\n---\nbody\n`);
    }
    write(draft, 'rules/r.mdc', '---\ndescription: A rule.\n---\nrule\n');
    write(draft, 'commands/c.md', 'command\n');
    write(draft, 'agents/g.md', '---\nname: g\ndescription: An agent.\n---\nagent\n');
    write(draft, 'mcp.json', JSON.stringify({ mcpServers: { one: { command: 'echo' }, two: { command: 'echo' } } }));
    write(draft, 'hooks/hooks.json', HOOKS);
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    const review = await copyOf('local-team:review');
    const notes = await copyOf('drafts:notes');
    await t.idle();
    const source = path.join(local, 'review');
    const plugins = [
      {
        name: 'local-team:review',
        copy: review,
        source,
        server: 'lint',
        items: {
          'skills/code-review': 'skills/code-review/SKILL.md',
          'rules/style.mdc': 'rules/style.mdc',
          'commands/review-pr.md': 'commands/review-pr.md',
          'agents/reviewer.md': 'agents/reviewer.md',
          hooks: 'hooks/hooks.json',
        },
      },
      {
        name: 'drafts:notes',
        copy: notes,
        source: draft,
        server: 'one',
        items: {
          'skills/a': 'skills/a/SKILL.md',
          'rules/r.mdc': 'rules/r.mdc',
          'commands/c.md': 'commands/c.md',
          'agents/g.md': 'agents/g.md',
          hooks: 'hooks/hooks.json',
        },
      },
    ];

    t.step('each kind of item unticked and ticked keeps the registered folder');
    for (const p of plugins) {
      for (const [id, rel] of Object.entries(p.items)) {
        const file = path.join(p.copy, rel);
        assert.ok(fs.existsSync(file), rel);
        await check(`${p.name}/${id}`, false, () => !fs.existsSync(file), `${p.name}/${rel} out of the copy`);
        assert.equal(registered(p.name), p.copy);
        assert.ok(fs.existsSync(path.join(p.source, rel)), `${rel} stays in the source`);
        await check(`${p.name}/${id}`, true, () => fs.existsSync(file), `${p.name}/${rel} back in the copy`);
        assert.equal(registered(p.name), p.copy);
      }
      const mcp = path.join(p.copy, 'mcp.json');
      const servers = () => Object.keys(JSON.parse(read(mcp)).mcpServers);
      const all = servers();
      await check(`${p.name}/mcp/${p.server}`, false, () => !servers().includes(p.server), `${p.server} out of mcp.json`);
      assert.equal(registered(p.name), p.copy);
      await check(`${p.name}/mcp/${p.server}`, true, () => servers().length === all.length, `${p.server} back in mcp.json`);
      assert.equal(registered(p.name), p.copy);
    }
    assert.ok(await clean(), 'ticks leave the clone as it was');

    t.step('an edit in the copy reaches the clone and the draft');
    for (const p of plugins) {
      const rel = Object.values(p.items)[0];
      const original = read(path.join(p.source, rel));
      fs.writeFileSync(path.join(p.copy, rel), `${original}\nEdited in the copy.\n`);
      await t.waitFor(() => read(path.join(p.source, rel)) === `${original}\nEdited in the copy.\n`, 'the edit in the source', 30000);
      fs.writeFileSync(path.join(p.copy, rel), original);
      await t.waitFor(() => read(path.join(p.source, rel)) === original, 'the source back', 30000);
      await t.idle();
    }

    t.step('an edit held in the copy, its item unticked, is under Conflicts');
    for (const p of plugins) {
      const [id, rel] = Object.entries(p.items)[0];
      const file = path.join(p.copy, rel);
      const original = read(path.join(p.source, rel));
      await hold(file, `${original}\nHeld.\n`);
      await tick(`${p.name}/${id}`, false, () => !fs.existsSync(file) && !!conflictNode(rel), `the conflict on ${rel}`);
      await release(plugins.find((other) => other !== p).copy);
      assert.equal(read(path.join(p.source, rel)), original);
      assert.equal(registered(p.name), p.copy);
      await resolve(conflictNode(rel), p.name, 'Keep repository version');
      assert.equal(conflictNode(rel), undefined);
      await check(`${p.name}/${id}`, true, () => read(file) === original, `${rel} back in the copy`);
    }

    t.step('the last item ticked with an edit held: the edit is sent and the plugin runs in place');
    const skill = 'skills/code-review/SKILL.md';
    const copyFile = path.join(review, skill);
    const sourceFile = path.join(source, skill);
    const original = read(sourceFile);
    const held = `${original}\nHeld, then sent.\n`;
    await hold(copyFile, held);
    await tick(
      'local-team:review/skills/security-check',
      true,
      () => registered('local-team:review') && real(registered('local-team:review')) === real(source) && read(sourceFile) === held,
      'the edit in the clone and review registered from it',
    );
    await release(notes);
    assert.equal(read(sourceFile), held);

    t.step('unticked again: the same copy, up to date');
    fs.writeFileSync(sourceFile, original);
    await t.idle();
    await check(
      'local-team:review/skills/security-check',
      false,
      () => registered('local-team:review') === review && read(copyFile) === original,
      'review back on its copy, up to date',
    );
    assert.equal(conflictNode(skill), undefined);
    assert.ok(await clean());

    t.step('a conflict stays listed when the last item is ticked, and is resolved from there');
    fs.writeFileSync(sourceFile, `clone edit\n${original}`);
    fs.writeFileSync(copyFile, `copy edit\n${original}`);
    await t.waitFor(() => conflictNode(skill), 'the conflict', 30000);
    await t.idle();
    // Compare from a notification shown before its item was unticked: the edit is in a saved file by then
    const notified = { kind: 'conflict', rel: skill, holder: path.dirname(review), plugin: 'local-team:review', source: sourceFile, copy: copyFile };
    await check('local-team:review/skills/code-review', false, () => !fs.existsSync(copyFile), 'the skill out of the copy');
    await vscode.commands.executeCommand('teamPlugins.openConflict', notified);
    const diff = await t.waitFor(
      () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((tab) => tab.label === 'SKILL.md (repository ↔ plugin copy)'),
      'the diff tab',
    );
    assert.equal(diff.input.modified.scheme, 'file');
    assert.equal(read(diff.input.modified.fsPath), `copy edit\n${original}`);
    assert.equal(read(diff.input.original.fsPath), `clone edit\n${original}`);
    await vscode.window.tabGroups.close(diff);
    await check('local-team:review/skills/code-review', true, () => read(copyFile) === `copy edit\n${original}`, 'the edit back in the copy');
    assert.ok(conflictNode(skill));
    await check(
      'local-team:review/skills/security-check',
      true,
      () => registered('local-team:review') && real(registered('local-team:review')) === real(source),
      'review registered from the clone',
    );
    assert.ok(conflictNode(skill), 'the conflict is still listed');
    const linked = path.join(source, 'linked');
    fs.symlinkSync(path.join(local, 'nowhere'), linked, 'junction');
    await resolve(conflictNode(skill), 'local-team:review', 'Keep copy version');
    assert.ok(t.messages('showErrorMessage').some((c) => c.message.includes('symbolic link')), 'refused while there is a link');
    assert.equal(read(sourceFile), `clone edit\n${original}`);
    fs.unlinkSync(linked);
    await t.idle();
    hook.clearCalls();
    await resolve(conflictNode(skill), 'local-team:review', 'Keep copy version');
    assert.deepEqual(t.messages('showErrorMessage'), []);
    assert.equal(conflictNode(skill), undefined);
    assert.equal(read(sourceFile), `copy edit\n${original}`);
    fs.writeFileSync(sourceFile, original);
    await t.idle();
    await check(
      'local-team:review/skills/security-check',
      false,
      () => registered('local-team:review') === review && read(copyFile) === original,
      'review back on its copy',
    );

    t.step('hooks ticked then unticked while the sync record is locked: they never get in the copy');
    const hooksFile = path.join(review, 'hooks', 'hooks.json');
    await check('local-team:review/hooks', false, () => !fs.existsSync(hooksFile), 'hooks out of the copy');
    const { renameSync } = fs;
    let refused = 0;
    fs.renameSync = (from, to) => {
      if (path.basename(String(to)) === '.team-plugins-sync.json' && String(to).startsWith(path.dirname(review))) {
        refused++;
        throw Object.assign(new Error('EBUSY: locked by the test'), { code: 'EBUSY' });
      }
      return renameSync(from, to);
    };
    try {
      await tick('local-team:review/hooks', true, () => refused > 0, 'a sync stopped by the locked record');
      assert.ok(!fs.existsSync(hooksFile));
      await check('local-team:review/hooks', false, () => true, 'hooks unticked');
      assert.ok(!fs.existsSync(hooksFile));
      assert.equal(registered('local-team:review'), review);
    } finally {
      fs.renameSync = renameSync;
    }
    await check('local-team:review/hooks', true, () => fs.existsSync(hooksFile), 'hooks back');

    t.step('a folder of the copy that opens again a moment later: the edit is sent without another change');
    const { readdirSync } = fs;
    let closed = 0;
    fs.readdirSync = (dir, ...args) => {
      if (String(dir) === path.join(review, 'rules')) {
        closed++;
        throw Object.assign(new Error('EACCES: closed by the test'), { code: 'EACCES' });
      }
      return readdirSync(dir, ...args);
    };
    try {
      fs.writeFileSync(copyFile, `${original}\nSent by the retry.\n`);
      await t.waitFor(() => closed > 0, 'a sync stopped by the folder', 30000);
      await sleep(500); // the watcher has nothing more to report
      assert.equal(read(sourceFile), original);
    } finally {
      fs.readdirSync = readdirSync;
    }
    await t.waitFor(() => read(sourceFile) === `${original}\nSent by the retry.\n`, 'the edit in the clone', 15000);
    fs.writeFileSync(sourceFile, original);
    await t.waitFor(() => read(copyFile) === original, 'the copy back', 30000);
    await t.idle();

    t.step('a branch switched by hand: the copy follows and nothing goes to the clone');
    const rule = path.join(review, 'rules', 'style.mdc');
    const command = path.join(review, 'commands', 'review-pr.md');
    const added = path.join(review, 'skills', 'code-review', 'other.md');
    for (const [branch, other] of [['other', true], ['main', false]]) {
      const r = await t.git(['checkout', '-q', branch], local);
      assert.equal(r.code, 0, r.stderr);
      await t.waitFor(
        () => fs.existsSync(added) === other && fs.existsSync(command) === !other && read(rule).includes('other branch') === other,
        `the copy on ${branch}`,
        30000,
      );
      await t.idle();
      assert.ok(await clean(), `the clone is clean on ${branch}`);
      assert.equal(registered('local-team:review'), review);
    }

    if (process.platform !== 'win32') {
      t.step('a folder nobody can open leaves the partly ticked plugin loaded, also in a new window');
      const locked = path.join(source, 'locked');
      fs.mkdirSync(locked);
      fs.chmodSync(locked, 0o000);
      try {
        await vscode.commands.executeCommand('teamPlugins.syncNow');
        await t.idle();
        assert.equal(registered('local-team:review'), review);
        fs.writeFileSync(copyFile, `${original}\nWith a locked folder.\n`);
        await t.waitFor(() => read(sourceFile) === `${original}\nWith a locked folder.\n`, 'the edit in the clone', 30000);
        await t.idle();
        await hook.newWindow();
        assert.equal(registered('local-team:review'), review, 'and in a new window');
      } finally {
        fs.chmodSync(locked, 0o755);
      }
      await t.idle();
    }
    t.noSpinner();
  },
};
