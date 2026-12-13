'use strict';

// Per-project enable/disable overrides: legacy projectPlugins, projectDisabled, context commands, and checkbox clearing.

const fs = require('fs');
const path = require('path');

module.exports = {
  setup(ctx) {
    const url = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    return {
      settings: { 'teamPlugins.repositories': [url], 'teamPlugins.enabled': ['team-test:review'] },
      workspaceSettings: {
        'teamPlugins.projectPlugins': ['team-test:docs'],
        'teamPlugins.projectDisabled': ['team-test:review/skills/security-check'],
      },
      data: { bare: url },
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const readWsSettings = () => {
      const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
      return JSON.parse(fs.readFileSync(path.join(folder, '.vscode', 'settings.json'), 'utf8'));
    };

    t.step('wait for initial registrations: docs from legacy projectPlugins and filtered review');
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered via legacy projectPlugins', 60000);
    const copy = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p.includes(`${path.sep}filtered${path.sep}`) ? p : null;
      },
      'review registered from filtered copy without security-check',
      60000,
    );
    await t.idle();
    assert.ok(fs.existsSync(path.join(copy, 'skills', 'code-review', 'SKILL.md')));
    assert.ok(!fs.existsSync(path.join(copy, 'skills', 'security-check')));

    t.step('check tree shows security-check disabled in this project');
    const sec = t.find('item:team-test:review/skills/security-check');
    assert.equal(sec.checked, false);
    assert.ok(sec.description.includes('disabled in this project'), sec.description);
    assert.equal(sec.contextValue, 'child.projectDisabled');

    t.step('disableInProject on docs unregisters it and cleans legacy projectPlugins');
    await vscode.commands.executeCommand('teamPlugins.disableInProject', { kind: 'plugin', key: 'team-test:docs' });
    await t.waitFor(() => !hook.registrations()['team-test:docs'], 'docs unregistered');
    await t.idle();
    let ws = readWsSettings();
    assert.ok((ws['teamPlugins.projectDisabled'] || []).includes('team-test:docs'), JSON.stringify(ws));
    assert.equal(ws['teamPlugins.projectPlugins'], undefined, JSON.stringify(ws));
    assert.equal(ws['teamPlugins.projectRepositories'], undefined, JSON.stringify(ws));

    t.step('enableInProject on write-readme while docs is disabled registers docs and writes projectEnabled');
    await vscode.commands.executeCommand('teamPlugins.enableInProject', {
      kind: 'skill',
      key: 'team-test:docs/skills/write-readme',
    });
    await t.waitFor(() => hook.registrations()['team-test:docs'], 'docs registered again');
    await t.idle();
    ws = readWsSettings();
    assert.deepEqual(ws['teamPlugins.projectEnabled'], ['team-test:docs']);
    assert.ok(!(ws['teamPlugins.projectDisabled'] || []).includes('team-test:docs'), JSON.stringify(ws));
    assert.ok(
      Array.isArray(ws['teamPlugins.projectRepositories']) &&
        ws['teamPlugins.projectRepositories'].some((r) => r.name === 'team-test'),
      JSON.stringify(ws),
    );

    t.step('ticking security-check clears projectDisabled and uses a different copy');
    await hook.check('item:team-test:review/skills/security-check', true);
    const full = await t.waitFor(
      () => {
        const p = hook.registrations()['team-test:review'];
        return p && p !== copy && p.includes(`${path.sep}filtered${path.sep}`) ? p : null;
      },
      'review registered from a distinct copy after ticking security-check',
    );
    await t.idle();
    assert.ok(fs.existsSync(path.join(full, 'skills', 'security-check', 'SKILL.md')));
    assert.ok(!fs.existsSync(path.join(copy, 'skills', 'security-check')));
    ws = readWsSettings();
    assert.ok(!(ws['teamPlugins.projectDisabled'] || []).includes('team-test:review/skills/security-check'), JSON.stringify(ws));

    t.step('useProjectDefault on docs clears overrides, unregisters docs, and cleans projectRepositories');
    await vscode.commands.executeCommand('teamPlugins.useProjectDefault', { kind: 'plugin', key: 'team-test:docs' });
    await t.waitFor(() => !hook.registrations()['team-test:docs'], 'docs unregistered after useProjectDefault');
    await t.idle();
    ws = readWsSettings();
    assert.equal(ws['teamPlugins.projectEnabled'], undefined, JSON.stringify(ws));
    assert.equal(ws['teamPlugins.projectDisabled'], undefined, JSON.stringify(ws));
    assert.equal(ws['teamPlugins.projectRepositories'], undefined, JSON.stringify(ws));

    t.step('restore the review override and reuse its previous copy');
    await vscode.commands.executeCommand('teamPlugins.disableInProject', { kind: 'skill', key: 'team-test:review/skills/security-check' });
    await t.waitFor(() => hook.registrations()['team-test:review'] === copy, 'review registered from its first copy');
    assert.ok(!fs.existsSync(path.join(copy, 'skills', 'security-check')));
    assert.ok(fs.existsSync(path.join(full, 'skills', 'security-check', 'SKILL.md')));
  },
};
