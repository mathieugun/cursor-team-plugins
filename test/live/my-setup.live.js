'use strict';

// My setup and Catalog (request 94), with two repositories that both have a skill code-review: Active items against what
// is registered, Untick and Undo, Reveal in Catalog, a conflict and a pause listed in Needs attention and followed, an
// Undo of a server that an update changed meanwhile, and a repository that opens once for its first local change.

const fs = require('fs');
const path = require('path');
const { git, writeFile } = require('../helpers');

const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];
const COLLAPSE_CATALOG = 'workbench.actions.treeView.teamPlugins.plugins.collapseAll';
const REVIEW = 'team-test:review';
const OTHER = 'team-two:review';
const SKILL = `active:${REVIEW}/skills/code-review`;
const OTHER_SKILL = `active:${OTHER}/skills/code-review`;
const LINT = `${REVIEW}/mcp/lint`;
const EDIT = '---\nname: code-review\ndescription: Edited by the live test.\n---\n';

module.exports = {
  timeoutSec: 240,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    const other = ctx.makeTestRepo(path.join(ctx.repos, 'two.git'), { name: 'team-two' });
    return {
      settings: {
        'teamPlugins.repositories': [ctx.url(bare), ctx.url(other)],
        'teamPlugins.enabled': [REVIEW, `${OTHER}/skills/code-review`],
        // on in this project only (ticked below): a server some other project has on is never accepted again
        'teamPlugins.excluded': [LINT],
      },
      data: { bare, work: path.join(ctx.repos, 'work') },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const items = () => t.find('active-items');
    const rows = () => items().children.flatMap((g) => (g.id === 'active-undo' ? [] : g.children));
    const rowIds = () => rows().map((r) => r.id);
    const problem = (prefix) => (t.find('needs-attention')?.children || []).find((r) => r.id.startsWith(prefix));
    const repoRows = () => hook.tree().filter((n) => n.id.startsWith('repo:'));
    const repoOf = (name) => repoRows().find((n) => n.label === name);
    const selectedInSetup = (id) => t.waitFor(() => hook.setupSelection()[0] === id, `${id} selected in My setup (${hook.setupSelection()})`);
    const selectedInCatalog = (id) => t.waitFor(() => hook.selection()[0] === id, `${id} selected in Catalog (${hook.selection()})`);
    const registered = (name) => hook.registrations()[name];
    // the skills of the registered folder of a plugin
    const skillsOf = (name) => fs.readdirSync(path.join(registered(name), 'skills')).sort();
    const opened = (id) => hook.toggles().filter((x) => x === `+${id}`).length;

    t.step('both repositories are registered');
    await t.waitFor(() => registered(REVIEW) && registered(OTHER), 'both plugins registered', 60000);
    await t.idle();
    await vscode.commands.executeCommand('teamPlugins.openView');
    await t.waitFor(() => hook.viewVisible() && hook.setupVisible(), 'My setup and Catalog on screen');
    await hook.check(`item:${LINT}`, true);
    await t.idle();
    await vscode.commands.executeCommand(COLLAPSE_CATALOG);
    await t.idle();
    hook.clearCalls();

    t.step('My setup names the folder beside its title');
    assert.equal(vscode.workspace.workspaceFile, undefined);
    assert.equal(hook.setupDescription(), vscode.workspace.workspaceFolders[0].name);

    t.step('Active items and the counts are what Cursor received');
    assert.deepEqual(skillsOf(REVIEW), ['code-review', 'security-check']);
    assert.deepEqual(skillsOf(OTHER), ['code-review']);
    assert.ok(items().description.startsWith('8 · ~'), items().description);
    assert.equal(rows().length, 8);
    assert.deepEqual(rows().filter((r) => r.label === 'code-review').map((r) => [r.id, r.description]), [
      [SKILL, 'team-test'], [OTHER_SKILL, 'team-two'],
    ]);
    assert.ok(repoOf('team-test').description.startsWith('7/8'), repoOf('team-test').description);
    assert.ok(repoOf('team-two').description.startsWith('1/8'), repoOf('team-two').description);
    const cost = /~\d+ tokens/.exec(items().description)[0];
    assert.ok(hook.status().tooltip.includes(`In every chat: ${cost} (`), hook.status().tooltip);
    assert.ok(hook.tree().some((n) => n.id === 'add-repository'));
    assert.equal(t.find('needs-attention'), undefined);
    assert.deepEqual(hook.toggles(), [], 'repositories start collapsed');

    t.step('untick one of the two in My setup');
    const before = hook.setup().project;
    const testCopy = registered(REVIEW);
    await hook.check(OTHER_SKILL, false);
    await t.idle();
    assert.equal(registered(OTHER), undefined);
    assert.equal(registered(REVIEW), testCopy, 'the other stays');
    assert.equal(t.find(`item:${OTHER}/skills/code-review`).checked, false);
    assert.equal(items().children[0].id, 'active-undo');
    assert.equal(items().children[0].label, 'Undo: code-review removed');
    assert.ok(!rowIds().includes(OTHER_SKILL));
    assert.ok(!repoOf('team-two').description.startsWith('1/'), repoOf('team-two').description);
    // the next row of its group
    await selectedInSetup(`active:${REVIEW}/skills/security-check`);

    t.step('Undo');
    await hook.open('active-undo');
    await t.idle();
    assert.ok(registered(OTHER));
    assert.deepEqual(hook.setup().project, before);
    assert.equal(t.find('active-undo'), undefined);
    assert.ok(rowIds().includes(OTHER_SKILL));
    await selectedInSetup(OTHER_SKILL);

    t.step('another change of the selection takes the undo away, and Catalog offers none');
    await hook.check(OTHER_SKILL, false);
    await t.idle();
    assert.ok(t.find('active-undo'));
    await hook.check('item:team-test:docs/skills/write-readme', true);
    await t.idle();
    assert.equal(t.find('active-undo'), undefined);
    await hook.check('item:team-test:docs/skills/write-readme', false);
    await hook.check(`item:${OTHER}/skills/code-review`, true);
    await t.idle();
    assert.equal(t.find('active-undo'), undefined);

    t.step('Reveal in Catalog with everything collapsed');
    await vscode.commands.executeCommand(COLLAPSE_CATALOG);
    await hook.invoke('teamPlugins.revealInCatalog', OTHER_SKILL);
    await selectedInCatalog(`item:${OTHER}/skills/code-review`);

    t.step('a first local change opens its repository, once');
    const one = repoOf('team-test').id;
    const clone = t.cloneDir(one.slice('repo:'.length));
    const local = path.join(clone, 'review', 'rules', 'local.mdc');
    // the clicks above opened rows: only a closed row can open
    await vscode.commands.executeCommand(COLLAPSE_CATALOG);
    await t.idle();
    hook.clearCalls();
    writeFile(clone, 'review/rules/local.mdc', '---\ndescription: Local\n---\nlocal\n');
    await t.waitFor(() => opened(one) === 1, 'the repository to open', 30000);
    await t.idle();
    assert.ok(repoOf('team-test').description.includes('1 local change'), repoOf('team-test').description);
    await vscode.commands.executeCommand(COLLAPSE_CATALOG);
    await t.idle();
    // the changes are never taken for gone while git reads them again
    let reading = true;
    const synced = Promise.resolve(vscode.commands.executeCommand('teamPlugins.syncNow')).finally(() => {
      reading = false;
    });
    let unknown = 0;
    while (reading) {
      if (hook.states().find((s) => `repo:${s.key}` === one).changes === null) {
        unknown++;
      }
      hook.tree();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await synced;
    await t.idle();
    assert.equal(unknown, 0, 'the local changes read as none while git ran');
    assert.equal(opened(one), 1, 'it stays closed');
    fs.rmSync(local);
    await t.waitFor(() => !repoOf('team-test').description.includes('local change'), 'no local change', 30000);
    await t.idle();
    writeFile(clone, 'review/rules/local.mdc', '---\ndescription: Local\n---\nlocal\n');
    await t.waitFor(() => opened(one) === 2, 'the repository to open for the change that came back', 30000);
    fs.rmSync(local);
    await t.idle();

    t.step('a conflict is listed and followed');
    const file = 'skills/code-review/SKILL.md';
    const two = repoOf('team-two').id.slice('repo:'.length);
    fs.writeFileSync(path.join(t.cloneDir(two), 'review', file), `${EDIT}clone\n`);
    fs.writeFileSync(path.join(registered(OTHER), file), `${EDIT}copy\n`);
    const conflict = await t.waitFor(() => problem('problem:conflict:'), 'the conflict in Needs attention', 30000);
    assert.equal(conflict.label, 'SKILL.md');
    assert.equal(conflict.description, 'Conflict · Review (test) · Show in Catalog');
    assert.equal(conflict.command, 'Show in Catalog');
    await t.idle();
    await vscode.commands.executeCommand(COLLAPSE_CATALOG);
    await hook.open(conflict.id);
    await selectedInCatalog(conflict.id.replace('problem:', ''));

    t.step('untick a server, and an update changes it meanwhile');
    await hook.check(`active:${LINT}`, false);
    await t.idle();
    assert.ok(t.find('active-undo'));
    assert.equal((await t.git(['clone', data.bare, data.work])).code, 0);
    const mcp = path.join(data.work, 'review', 'mcp.json');
    fs.writeFileSync(mcp, fs.readFileSync(mcp, 'utf8').replace('9/lint', '9/lint-2'));
    // a teammate's commit: the user's own never pause
    git([...ALICE, 'commit', '-q', '-a', '-m', 'Change lint'], data.work);
    git(['push', 'origin', 'HEAD'], data.work);
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.idle();
    assert.equal(t.find('needs-attention')?.children.some((r) => r.id === `problem:paused:${LINT}`), false, 'off: nothing to review');
    assert.ok(t.find('active-undo'), 'an update changes no choice');

    t.step('Undo: the changed server comes back paused');
    await hook.open('active-undo');
    await t.idle();
    const copied = () => fs.readFileSync(path.join(registered(REVIEW), 'mcp.json'), 'utf8');
    assert.ok(!copied().includes('lint-2'), copied());
    assert.ok(!rowIds().includes(`active:${LINT}`));
    const paused = problem(`problem:paused:${LINT}`);
    assert.ok(paused, JSON.stringify(t.find('needs-attention')));
    assert.equal(paused.description, 'Paused · Show in Catalog');
    assert.equal(paused.command, 'Show in Catalog');
    assert.ok(paused.tooltip.includes('An update changed code'), paused.tooltip);
    const order = hook.setupTree().map((n) => n.id);
    assert.ok(order.indexOf('needs-attention') < order.indexOf('project-customizations'), order.join());
    // the server is ticked and paused: neither row counts it
    assert.match(t.find(`plugin:${REVIEW}`).description, /(^| )6\/7 .*1 paused/);
    assert.ok(repoOf('team-test').description.startsWith('6/8'), repoOf('team-test').description);

    t.step('the paused row is followed to Catalog');
    await vscode.commands.executeCommand(COLLAPSE_CATALOG);
    await hook.open(paused.id);
    await selectedInCatalog(`item:${LINT}`);

    t.step('a new window while another one syncs: loading, not 0');
    const known = items().description;
    const locks = [one, `repo:${two}`].map((id) => path.join(hook.storage, 'locks', `${id.slice('repo:'.length)}.lock`));
    locks.forEach((file) => {
      fs.writeFileSync(file, 'held-by-live-test');
    });
    try {
      await hook.newWindow();
      assert.deepEqual(hook.registrations(), {});
      assert.equal(items().description, 'loading…');
      assert.ok(!/^\d+\//.test(repoOf('team-test').description), repoOf('team-test').description);
    } finally {
      locks.forEach((file) => {
        fs.rmSync(file, { force: true });
      });
    }
    await t.waitFor(() => items().description === known, `Active items to say ${known} again`, 60000);
    await t.idle();
    t.noSpinner();
  },
};
