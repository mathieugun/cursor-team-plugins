'use strict';

// End-to-end upgrade from 1.1.0/1.2.0 settings (request 97, check 6):
// imports global teamPlugins.enabled and teamPlugins.excluded into Default once, preserves repository branch settings
// and projectRepositories branch pins, ignores retired projectEnabled/projectDisabled without editing workspace files,
// applies Default to a second project, and never re-imports after Default is changed or cleared across a restart.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { projectKey, setupOf } = require('../../lib/setup');
const { writeFile } = require('../helpers');

const REVIEW = 'team-test:review';
const DOCS = 'team-test:docs';
const TWO_DOCS = 'team-two:docs';
const SECURITY = `${REVIEW}/skills/security-check`;
const CODE_REVIEW = `${REVIEW}/skills/code-review`;

module.exports = {
  // Needs a fresh globalStorage with no setup.json so the one-time 1.x import runs on startup.
  launch: 'own',
  timeoutSec: 180,

  setup(ctx) {
    const team = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'));
    const work = path.join(ctx.repos, 'stable-branch');
    execFileSync('git', ['clone', '-q', team, work]);
    execFileSync('git', ['checkout', '-q', '-b', 'stable'], { cwd: work });
    writeFile(
      work,
      'review/skills/stable-only/SKILL.md',
      '---\nname: stable-only\ndescription: Skill only on the stable branch.\n---\nStable branch skill.\n',
    );
    execFileSync('git', ['add', '-A'], { cwd: work });
    execFileSync(
      'git',
      ['-c', 'user.name=Live', '-c', 'user.email=live@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Add stable skill'],
      { cwd: work },
    );
    execFileSync('git', ['push', '-q', 'origin', 'stable'], { cwd: work });
    const two = ctx.makeTestRepo(path.join(ctx.repos, 'team-two.git'), { name: 'team-two' });
    return {
      settings: {
        'teamPlugins.repositories': [{ url: ctx.url(team), branch: 'main' }, ctx.url(two)],
        'teamPlugins.enabled': [REVIEW, TWO_DOCS],
        'teamPlugins.excluded': [SECURITY],
      },
      workspaceSettings: {
        'teamPlugins.projectEnabled': [DOCS],
        'teamPlugins.projectDisabled': [CODE_REVIEW],
        'teamPlugins.projectRepositories': [{ name: 'team-test', url: ctx.url(team), branch: 'stable' }],
      },
      data: {},
    };
  },

  async run(t) {
    const { hook, assert, vscode } = t;
    const setupFile = path.join(hook.storage, 'setup.json');
    const wsSettings = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.vscode', 'settings.json');
    const beforeWs = fs.readFileSync(wsSettings, 'utf8');
    const stored = () => JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    const config = () => vscode.workspace.getConfiguration('teamPlugins');

    t.step('1.x global selection is imported into Default with exclusions and branch pin preserved');
    await t.waitFor(() => hook.registrations()[REVIEW] && hook.registrations()[TWO_DOCS], 'imported plugins registered', 60000);
    await t.idle();

    const data = stored();
    assert.equal(data.defaultId, 'default');
    assert.deepEqual(data.presets, [
      { id: 'default', name: 'Default', enabled: [REVIEW, TWO_DOCS], excluded: [SECURITY] },
    ]);

    const reviewCopy = hook.registrations()[REVIEW];
    const skills = fs.readdirSync(path.join(reviewCopy, 'skills')).sort();
    assert.deepEqual(skills, ['code-review', 'stable-only'], 'stable branch pin active and security-check excluded');
    assert.equal(hook.registrations()[DOCS], undefined, 'retired projectEnabled ignored');
    assert.ok(hook.registrations()[TWO_DOCS], 'second repository plugin imported');
    assert.equal(t.find(`item:${CODE_REVIEW}`).checked, true, 'retired projectDisabled ignored');
    assert.equal(t.find(`item:${SECURITY}`).checked, false, 'global exclusion imported');

    // A second project following the default receives the exact same imported Default preset.
    const secondProject = projectKey({ workspaceFolders: [{ uri: vscode.Uri.file(path.join(hook.storage, 'second-project')) }] });
    assert.deepEqual(setupOf(data, secondProject), {
      preset: data.presets[0],
      project: { enabled: [], excluded: [] },
    });
    assert.equal(fs.readFileSync(wsSettings, 'utf8'), beforeWs, 'workspace settings and branch pin left untouched');

    t.step('clearing Default and restarting never re-imports the old global settings');
    hook.clearCalls();
    hook.respond((r) => {
      if (r.kind === 'showQuickPick') {
        if (r.canPickMany) {
          return [];
        }
        return ['Default', 'Edit…'].find((label) => r.items.includes(label));
      }
      return r.modal ? 'Save' : undefined;
    });
    await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
    await t.idle();

    assert.deepEqual(stored().presets[0], { id: 'default', name: 'Default', enabled: [], excluded: [] });
    assert.deepEqual(hook.registrations(), {});
    assert.deepEqual(hook.setupTree(), []);

    await hook.newWindow();
    await t.idle();
    assert.deepEqual(stored().presets[0], { id: 'default', name: 'Default', enabled: [], excluded: [] });
    assert.deepEqual(hook.registrations(), {}, 'empty Default stays empty after restart');
    assert.deepEqual(hook.setupTree(), []);
    // Legacy user settings stay untouched on disk.
    assert.deepEqual(config().get('enabled'), [REVIEW, TWO_DOCS]);
    assert.deepEqual(config().get('excluded'), [SECURITY]);
    assert.equal(fs.readFileSync(wsSettings, 'utf8'), beforeWs);
    t.noSpinner();
  },
};
