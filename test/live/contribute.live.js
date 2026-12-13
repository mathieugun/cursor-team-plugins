'use strict';

// An edit in a registered copy reaches the managed clone; Commit and push sends it to the team repository.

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
    const registered = await t.waitFor(() => hook.registrations()['team-test:review'], 'review registered', 60000);
    await t.idle();
    const states = hook.states();
    assert.equal(states.length, 1);
    const key = states[0].key;
    const clone = t.cloneDir(key);
    const rel = path.join('skills', 'code-review', 'SKILL.md');
    const skill = path.join(clone, 'review', rel);
    const copySkill = path.join(registered, rel);

    t.step('edit a skill in the registered copy of the fully ticked plugin');
    assert.equal(t.find('plugin:team-test:review').checked, true);
    fs.appendFileSync(copySkill, '\nEdited by the live test.\n');
    const changes = await t.waitFor(() => t.find(`changes:${key}`), 'the Local changes node');
    assert.ok(
      changes.children.some((c) => c.label.includes('SKILL.md')),
      JSON.stringify(changes.children.map((c) => c.label)),
    );
    assert.equal(fs.readFileSync(skill, 'utf8'), fs.readFileSync(copySkill, 'utf8'));

    t.step('commit and push');
    hook.respond((c) =>
      c.kind === 'showInputBox' && /^Commit message for your changes to/.test(c.prompt) ? 'Live test commit' : undefined,
    );
    await vscode.commands.executeCommand('teamPlugins.commitAndPush', { repo: key });
    await t.waitFor(
      () => t.messages('showInformationMessage').some((c) => /^Pushed [0-9a-f]{7} to main: /.test(c.message)),
      'the Pushed message',
    );

    t.step('check the team repository');
    const log = await t.git(['--git-dir', t.data.bare, 'log', '-1', '--format=%s', 'main']);
    assert.equal(log.stdout, 'Live test commit');
    await t.waitFor(() => !t.find(`changes:${key}`), 'the Local changes node to go');

    t.step('keep local changes if the upstream moves during Discard confirmation');
    fs.appendFileSync(skill, '\nKeep this pending edit.\n');
    const extra = path.join(clone, 'local.txt');
    fs.writeFileSync(extra, 'Keep this untracked file.\n');
    await t.waitFor(() => t.find(`changes:${key}`), 'local changes to discard');
    const head = (await t.git(['rev-parse', 'HEAD'], clone)).stdout;
    hook.respond(async (c) => {
      if (c.kind === 'showWarningMessage' && c.modal && c.buttons.includes('Discard')) {
        const next = await t.git(['commit-tree', 'HEAD^{tree}', '-p', head, '-m', 'Incoming commit'], clone);
        assert.equal(next.code, 0, next.stderr);
        const moved = await t.git(['update-ref', 'refs/remotes/origin/main', next.stdout], clone);
        assert.equal(moved.code, 0, moved.stderr);
        return 'Discard';
      }
      return undefined;
    });
    await vscode.commands.executeCommand('teamPlugins.discardLocalChanges', { repo: key });
    await t.waitFor(
      () => t.messages('showErrorMessage').some((c) => /checkout or its incoming revision changed/.test(c.message)),
      'the Discard refusal',
    );
    assert.equal((await t.git(['rev-parse', 'HEAD'], clone)).stdout, head);
    assert.match(fs.readFileSync(skill, 'utf8'), /Keep this pending edit/);
    assert.equal(fs.readFileSync(extra, 'utf8'), 'Keep this untracked file.\n');
    t.noSpinner();
  },
};
