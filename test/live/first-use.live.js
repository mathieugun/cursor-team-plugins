'use strict';

// End-to-end first-use journey (request 97, check 1): empty profile -> sample catalog -> My setup empty state and
// Browse catalog… -> invite link skipping its preset -> pick a single skill -> reopen, inspect source, reveal in
// Catalog, untick and undo -> save setup from preset row -> deliberately empty stays empty -> customizations and
// paused items remain accessible when nothing is active.

const fs = require('fs');
const path = require('path');
const { buildInviteLink } = require('../../lib/invite');
const { SAMPLE_PRESETS } = require('../../scripts/make-test-repo');
const { git } = require('../helpers');
const { startOpenGitServer } = require('./open-git-server');

const COLLAPSE_CATALOG = 'workbench.actions.treeView.teamPlugins.plugins.collapseAll';
const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];
const REVIEW = 'team-test:review';
const SKILL = `${REVIEW}/skills/code-review`;
const LINT = `${REVIEW}/mcp/lint`;

module.exports = {
  timeoutSec: 240,

  setup(ctx) {
    const bare = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'), { presets: SAMPLE_PRESETS });
    return {
      settings: {},
      data: { reposRoot: ctx.repos, bare, work: path.join(ctx.repos, 'author') },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const setupFile = path.join(hook.storage, 'setup.json');
    const stored = () => JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    const canonical = (p) => {
      const resolved = fs.existsSync(p) ? fs.realpathSync(p) : p;
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    const server = await startOpenGitServer(data.reposRoot);

    try {
      t.step('fresh profile starts unconfigured, and Try the sample opens the empty My setup state');
      await t.idle();
      assert.equal(hook.status().text, '$(plug) Team plugins: not configured');
      assert.equal(hook.emptySetup(), false, 'emptySetup stays false while unconfigured');
      hook.clearCalls();
      hook.respond(() => undefined);
      await vscode.commands.executeCommand('teamPlugins.trySample');
      await t.waitFor(() => t.find('plugin:sample:review') && t.find('plugin:sample:writing'), 'sample catalog loaded', 30000);
      await t.idle();
      assert.deepEqual(hook.setup().preset, { name: 'Default', enabled: [], excluded: [] });
      assert.deepEqual(hook.setupTree(), [], 'My setup shows the empty welcome state when nothing is selected');
      assert.equal(hook.emptySetup(), true, 'emptySetup context key turns on once the empty default setup is known');
      assert.deepEqual(hook.registrations(), {});

      // Even in the empty welcome state, the status bar picker still lets the user choose a preset or add temporarily.
      let statusRows;
      hook.clearCalls();
      hook.respond((r, args) => {
        if (r.kind === 'showQuickPick') {
          statusRows = args[0];
        }
        return undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.currentSetup');
      assert.ok(statusRows.some((row) => row.action === 'switch'), JSON.stringify(statusRows));
      assert.ok(statusRows.some((row) => row.action === 'add'), JSON.stringify(statusRows));

      t.step('Browse catalog… opens and selects the first repository');
      await vscode.commands.executeCommand(COLLAPSE_CATALOG);
      hook.clearCalls();
      await vscode.commands.executeCommand('teamPlugins.browseCatalog');
      await t.waitFor(() => hook.selection().some((id) => id.startsWith('repo:')), `first repo selected (${hook.selection()})`);
      await t.idle();

      t.step('add a repository by invitation, skip its preset, and pick a single skill');
      const link = buildInviteLink({ url: server.url('team.git'), preset: 'writer' });
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showInformationMessage' ? 'Add repository' : undefined));
      await hook.handleUri(link);
      await t.waitFor(() => t.find(`item:${SKILL}`), 'invited repository loaded', 60000);
      await t.waitFor(
        () => t.messages('showQuickPick').some((c) => c.placeHolder?.startsWith('Team presets from team-test')),
        'team preset picker shown after invite',
      );
      await t.idle();
      assert.deepEqual(hook.setupTree(), [], 'skipping the team preset keeps My setup in its empty state');
      assert.deepEqual(hook.registrations(), {});

      await hook.check(`item:${SKILL}`, true);
      await t.waitFor(() => hook.registrations()[REVIEW], 'review copy registered', 30000);
      await t.idle();
      const presetRow = t.find('active-preset');
      assert.ok(presetRow, JSON.stringify(hook.setupTree()));
      assert.equal(hook.emptySetup(), false, 'emptySetup clears once an item is ticked');
      assert.equal(presetRow.label, 'Default');
      assert.equal(presetRow.contextValue, 'preset.customized');
      assert.match(presetRow.tooltip, /save/i);
      assert.deepEqual(fs.readdirSync(path.join(hook.registrations()[REVIEW], 'skills')), ['code-review']);
      assert.ok(t.find(`active:${SKILL}`));

      t.step('reopen, inspect the source file, reveal in Catalog, untick and undo');
      await hook.newWindow();
      await t.waitFor(() => hook.registrations()[REVIEW] && t.find(`active:${SKILL}`), 'selection restored after reopen', 60000);
      await t.idle();
      await vscode.commands.executeCommand('teamPlugins.openView');
      await t.waitFor(() => hook.viewVisible() && hook.setupVisible(), 'My setup and Catalog visible');

      const repoKey = hook.states().find((s) => t.find(`repo:${s.key}`)?.label === 'team-test').key;
      const expectedSource = path.join(t.cloneDir(repoKey), 'review', 'skills', 'code-review', 'SKILL.md');
      await hook.open(`active:${SKILL}`);
      await t.waitFor(
        () => vscode.window.activeTextEditor && canonical(vscode.window.activeTextEditor.document.uri.fsPath) === canonical(expectedSource),
        `source file opened (${vscode.window.activeTextEditor?.document.uri.fsPath})`,
      );

      await vscode.commands.executeCommand(COLLAPSE_CATALOG);
      await hook.invoke('teamPlugins.revealInCatalog', `active:${SKILL}`);
      await t.waitFor(() => hook.selection()[0] === `item:${SKILL}`, `revealed in Catalog (${hook.selection()})`);

      await hook.check(`active:${SKILL}`, false);
      await t.idle();
      assert.equal(hook.registrations()[REVIEW], undefined);
      assert.ok(t.find('active-undo'), 'Undo row stays visible in My setup even with 0 active items');
      assert.equal(t.find('active-items').description, '0');
      await hook.open('active-undo');
      await t.idle();
      assert.ok(hook.registrations()[REVIEW]);
      assert.ok(t.find(`active:${SKILL}`));

      t.step('save a reusable setup, then clear to a deliberately empty selection that stays empty');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showInputBox' ? 'Solo' : undefined));
      await vscode.commands.executeCommand('teamPlugins.savePersonalPreset');
      await t.idle();
      const solo = stored().presets.find((p) => p.name === 'Solo');
      assert.deepEqual(solo.enabled, [SKILL]);
      assert.equal(t.find('active-preset').label, 'Default');

      // Switch to Solo and reset customizations: preset row switches to uncustomized `preset` contextValue.
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' ? ['Solo', 'Use in this project'].find((label) => r.items.includes(label)) : undefined));
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
      await vscode.commands.executeCommand('teamPlugins.resetProjectCustomizations');
      await t.idle();
      assert.equal(t.find('active-preset').label, 'Solo');
      assert.equal(t.find('active-preset').contextValue, 'preset');

      // Switch back to Default (empty) to confirm a deliberately empty selection stays empty across reopen.
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' ? 'Use default' : undefined));
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
      await t.idle();
      assert.deepEqual(hook.registrations(), {});
      assert.deepEqual(hook.setupTree(), []);
      assert.equal(hook.emptySetup(), true);

      // Explicitly choosing an empty personal preset keeps its preset row visible instead of the first-use welcome.
      hook.clearCalls();
      hook.respond((r) => {
        if (r.kind === 'showQuickPick') {
          return r.canPickMany ? [] : 'New preset…';
        }
        return r.kind === 'showInputBox' ? 'Clean' : undefined;
      });
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' ? ['Clean', 'Use in this project'].find((label) => r.items.includes(label)) : undefined));
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
      await t.idle();
      assert.equal(hook.emptySetup(), false, 'explicitly chosen empty preset does not trigger first-use welcome');
      assert.equal(t.find('active-preset')?.label, 'Clean');
      assert.equal(t.find('active-preset')?.description, 'Personal preset');
      assert.equal(t.find('active-items')?.description, '0');
      hook.clearCalls();
      hook.respond((r) => (r.kind === 'showQuickPick' ? 'Use default' : undefined));
      await vscode.commands.executeCommand('teamPlugins.usePersonalPreset');
      await t.idle();
      assert.deepEqual(hook.setupTree(), []);
      assert.equal(hook.emptySetup(), true);

      // Re-tick then untick from Catalog: explicit exclusion keeps Project customizations visible at 0 active items.
      await hook.check(`item:${SKILL}`, true);
      await t.idle();
      await hook.check(`item:${SKILL}`, false);
      await t.idle();
      assert.deepEqual(hook.registrations(), {});
      assert.ok(t.find('project-customizations'), 'project exclusion keeps My setup tree visible when 0 items are active');
      assert.equal(t.find('active-items').description, '0');
      await vscode.commands.executeCommand('teamPlugins.resetProjectCustomizations');
      await t.idle();
      assert.deepEqual(hook.setupTree(), []);
      await hook.newWindow();
      await t.idle();
      assert.deepEqual(hook.registrations(), {}, 'deliberately empty selection stays empty after reopen');
      assert.deepEqual(hook.setupTree(), []);

      t.step('paused items stay accessible in Needs attention even when nothing is active');
      // Enable only an MCP server, then push a teammate change so the only selected item is paused (0 active items).
      await hook.check(`item:${LINT}`, true);
      await t.waitFor(() => hook.registrations()[REVIEW], 'lint server registered', 30000);
      await t.idle();
      assert.equal((await t.git(['clone', data.bare, data.work])).code, 0);
      const mcp = path.join(data.work, 'review', 'mcp.json');
      fs.writeFileSync(mcp, fs.readFileSync(mcp, 'utf8').replace('9/lint', '9/lint-2'));
      git([...ALICE, 'commit', '-q', '-a', '-m', 'Update lint server'], data.work);
      git(['push', '-q', 'origin', 'HEAD'], data.work);
      await vscode.commands.executeCommand('teamPlugins.syncNow');
      await t.idle();
      assert.ok(t.find(`problem:paused:${LINT}`), 'paused server stays visible in Needs attention when 0 items are active');
      assert.equal(t.find('active-items').description, '0');
      t.noSpinner();
    } finally {
      await server.close();
    }
  },
};
