'use strict';

// A partial-copy conflict through the registered commands: Compare, a choice made stale by an edit while its
// confirmation is open (nothing replaced, warned, synced), then the choice confirmed again.

const fs = require('fs');
const path = require('path');

const KEEP = 'Keep repository version';
const REL = 'skills/code-review/SKILL.md';

module.exports = {
  timeoutSec: 120,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: {
        'teamPlugins.repositories': [bare],
        'teamPlugins.enabled': ['team-test:review'],
        'teamPlugins.excluded': ['team-test:review/skills/security-check'],
      },
      data: { bare },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const read = (file) => fs.readFileSync(file, 'utf8');

    t.step('review is registered from a partial copy');
    const registration = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p.includes(`${path.sep}filtered${path.sep}`) ? p : null;
      },
      'review registered from a partial copy',
      60000,
    );
    await t.idle();
    const key = hook.states()[0].key;
    const clone = t.cloneDir(key);
    assert.ok(fs.existsSync(clone), `no clone at ${clone}`);
    const cloneFile = path.join(clone, 'review', 'skills', 'code-review', 'SKILL.md');
    const copyFile = path.join(registration, 'skills', 'code-review', 'SKILL.md');
    assert.ok(fs.existsSync(cloneFile) && fs.existsSync(copyFile));
    const original = read(cloneFile);
    assert.equal(read(copyFile), original);

    t.step('the same file edited in the clone and in the copy is a conflict');
    const cloneEdit = `clone edit\n${original}`;
    const copyEdit = `copy edit\n${original}`;
    fs.writeFileSync(cloneFile, cloneEdit);
    fs.writeFileSync(copyFile, copyEdit);
    const conflicts = await t.waitFor(
      () => {
        const n = t.find(`conflicts:${key}`);
        return n && n.children.length === 1 ? n : null;
      },
      'the Conflicts node with one file',
      30000,
    );
    const childId = conflicts.children[0].id;
    const parsed = /^conflict:(.+)\|(.+)$/.exec(childId);
    assert.ok(parsed, childId);
    const [, holder, rel] = parsed;
    assert.equal(rel, REL);
    assert.equal(holder, path.dirname(registration));
    assert.equal(hook.rowColor(`conflicts:${key}`), 'teamPlugins.conflictForeground');
    assert.equal(hook.rowColor(childId), 'teamPlugins.conflictForeground');
    assert.equal(hook.rowColor('plugin:team-test:review'), null);
    assert.equal(read(cloneFile), cloneEdit);
    assert.equal(read(copyFile), copyEdit);
    const node = { kind: 'conflict', rel, holder, plugin: 'review' };

    t.step('Compare opens the diff');
    hook.clearCalls();
    await hook.open(childId);
    await t.waitFor(
      () =>
        vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label === 'SKILL.md (repository ↔ plugin copy)')),
      'the diff tab',
    );
    assert.equal(t.messages('showErrorMessage').length, 0, JSON.stringify(t.messages('showErrorMessage')));

    t.step('a side edited while the choice is open: nothing is replaced');
    const MODAL = `Keep the repository version of review/${REL}?`;
    const responderEdit = `responder edit\n${original}`;
    hook.clearCalls();
    hook.respond((c) => {
      if (c.kind === 'showWarningMessage' && c.message === MODAL) {
        fs.writeFileSync(copyFile, responderEdit);
        return KEEP;
      }
      return undefined;
    });
    await vscode.commands.executeCommand('teamPlugins.keepRepositoryVersion', node);
    await t.idle();
    const modals = t.messages('showWarningMessage').filter((c) => c.message === MODAL);
    assert.equal(modals.length, 1, JSON.stringify(t.messages('showWarningMessage')));
    assert.equal(modals[0].modal, true);
    assert.equal(modals[0].detail, "The plugin copy's version is replaced.");
    assert.deepEqual(modals[0].buttons, [KEEP]);
    assert.ok(
      t
        .messages('showWarningMessage')
        .some(
          (c) =>
            c.message ===
            `Team plugins: review/${REL} changed since you chose (another window resolved it, or a side was edited again): nothing was replaced.`,
        ),
      JSON.stringify(t.messages('showWarningMessage')),
    );
    assert.equal(read(cloneFile), cloneEdit);
    assert.equal(read(copyFile), responderEdit);
    assert.ok(t.find(childId), 'the conflict is still listed');

    t.step('confirmed again, the repository version replaces the copy');
    hook.clearCalls();
    hook.respond((c) => (c.kind === 'showWarningMessage' && c.message === MODAL ? KEEP : undefined));
    await vscode.commands.executeCommand('teamPlugins.keepRepositoryVersion', node);
    await t.idle();
    assert.equal(read(copyFile), read(cloneFile));
    assert.equal(read(cloneFile), cloneEdit);
    assert.equal(t.find(`conflicts:${key}`), undefined);
    const changes = t.find(`changes:${key}`);
    assert.ok(changes, 'the Local changes node');
    assert.ok(
      changes.children.some((c) => c.id === `change:${key}|review/${REL}`),
      JSON.stringify(changes.children.map((c) => c.id)),
    );
    assert.ok(
      !t.messages('showWarningMessage').some((c) => c.message.includes('changed since you chose')),
      JSON.stringify(t.messages('showWarningMessage')),
    );
    assert.ok(
      !t.messages('showInformationMessage').some((c) => c.message.includes('no longer in conflict')),
      JSON.stringify(t.messages('showInformationMessage')),
    );
    t.step('untick a conflicted skill and keep its pending edit without turning it back on');
    hook.respond(() => undefined);
    const pending = `pending edit\n${original}`;
    fs.writeFileSync(cloneFile, original);
    fs.writeFileSync(copyFile, pending);
    await t.waitFor(() => t.find(childId), 'a second conflict');
    // a link where an unticked skill would be: the copy can't be updated, and the plugin stops since a skill went off
    const link = path.join(registration, 'skills', 'security-check');
    fs.symlinkSync(path.join(registration, 'rules'), link, process.platform === 'win32' ? 'junction' : 'dir');
    hook.clearCalls();
    await hook.check('item:team-test:review/skills/code-review', false);
    await t.waitFor(() => !hook.registrations()['team-test:review'], 'review unregistered');
    await t.waitFor(() => /Plugin copies not updated: team-test:review /.test(hook.status().tooltip), 'the status bar names review');
    assert.ok(t.find(childId), 'the conflict stays listed while the copy fails');
    fs.unlinkSync(link);
    await t.waitFor(() => hook.registrations()['team-test:review'] === registration, 'review back', 60000);
    await t.idle();
    assert.deepEqual(t.messages('showWarningMessage').map((c) => c.message), []);
    assert.equal(hook.registrations()['team-test:review'], registration);
    assert.ok(!fs.existsSync(copyFile));
    assert.ok(t.find(childId));
    assert.equal(read(cloneFile), original);
    t.step('ticked again, the saved edit is back in the copy and still in conflict');
    await hook.check('item:team-test:review/skills/code-review', true);
    await t.waitFor(() => fs.existsSync(copyFile) && read(copyFile) === pending, 'the pending edit back in the copy', 60000);
    await t.idle();
    assert.equal(read(cloneFile), original);
    assert.ok(t.find(childId), 'the conflict is still listed');
    assert.equal(hook.registrations()['team-test:review'], registration);
    t.step('unticked again, the file leaves the copy and the conflict stays listed');
    await hook.check('item:team-test:review/skills/code-review', false);
    await t.waitFor(() => !fs.existsSync(copyFile), 'the file out of the copy', 60000);
    await t.idle();
    assert.equal(read(cloneFile), original);
    assert.ok(t.find(childId), 'the conflict is still listed');
    hook.respond((c) => (c.modal && c.buttons.includes('Keep copy version') ? 'Keep copy version' : undefined));
    await vscode.commands.executeCommand('teamPlugins.keepCopyVersion', node);
    await t.idle();
    assert.equal(read(cloneFile), pending);
    assert.ok(!fs.existsSync(copyFile));
    assert.equal(t.find(childId), undefined);
    t.noSpinner();
  },
};
