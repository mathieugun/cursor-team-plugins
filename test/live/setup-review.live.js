'use strict';

// End-to-end live scenario for request 98:
// 1. Slash-named plugin saved exclusions (@org, @org/review, @org/review-extra)
// 2. Undo after recorded renames (inherited skill, project addition plugin rename, renamed MCP server with pending change, cancel)
// 3. One active count (repository & plugin counts and token costs match delivered/registered files across failure and recovery)

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { writeFileAtomic } = require('../../lib/fsUtil');
const { projectKey } = require('../../lib/setup');
const { writeFile } = require('../helpers');

const ALICE = ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false'];

const ORG = 'team:@org';
const ORG_CORE = `${ORG}/skills/core`;
const SCOPED = 'team:@org/review';
const SCOPED_SKILL = `${SCOPED}/skills/code-review`;
const SCOPED_LINT = `${SCOPED}/mcp/lint`;
const SIBLING = 'team:@org/review-extra';
const SIBLING_SKILL = `${SIBLING}/skills/extra`;

const REVIEW = 'team:review';
const REVIEW_A = `${REVIEW}/skills/a`;
const REVIEW_A2 = `${REVIEW}/skills/a2`;
const REVIEW_B = `${REVIEW}/skills/b`;
const REVIEW_LINT = `${REVIEW}/mcp/lint`;
const REVIEW_LINT2 = `${REVIEW}/mcp/lint2`;

const DOCS = 'team:docs';
const DOCS_SKILL = `${DOCS}/skills/write-readme`;
const GUIDES = 'team:guides';
const GUIDES_SKILL = `${GUIDES}/skills/write-readme`;

const PAIR = 'count:pair';
const PAIR_ONE = `${PAIR}/skills/one`;
const PAIR_TWO = `${PAIR}/skills/two`;

function initBare(reposDir, name, build) {
  const work = path.join(reposDir, `${name}-init`);
  const bare = path.join(reposDir, `${name}.git`);
  fs.mkdirSync(work, { recursive: true });
  build(work);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work });
  execFileSync('git', ['add', '-A'], { cwd: work });
  execFileSync('git', [...ALICE, 'commit', '-q', '-m', `Initial ${name}`], { cwd: work });
  execFileSync('git', ['clone', '-q', '--bare', work, bare]);
  return bare;
}

function writeSkill(root, pluginDir, skillName, description) {
  writeFile(root, `${pluginDir}/skills/${skillName}/SKILL.md`, `---\nname: ${skillName}\ndescription: ${description}\n---\nBody for ${skillName}.\n`);
}

function writePluginManifest(root, pluginDir, name) {
  writeFile(root, `${pluginDir}/.cursor-plugin/plugin.json`, `${JSON.stringify({ name }, null, 2)}\n`);
}

function buildTeamRepo(root) {
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    `${JSON.stringify({
      name: 'team',
      plugins: [
        { name: '@org', source: './org' },
        { name: '@org/review', source: './org-review' },
        { name: '@org/review-extra', source: './org-review-extra' },
        { name: 'review', source: './review' },
        { name: 'docs', source: './docs' },
      ],
    }, null, 2)}\n`,
  );
  writePluginManifest(root, 'org', '@org');
  writeSkill(root, 'org', 'core', 'Core skill for @org.');

  writePluginManifest(root, 'org-review', '@org/review');
  writeSkill(root, 'org-review', 'code-review', 'Review code for @org/review.');
  writeFile(root, 'org-review/mcp.json', `${JSON.stringify({ mcpServers: { lint: { url: 'http://127.0.0.1:9/org-lint' } } }, null, 2)}\n`);

  writePluginManifest(root, 'org-review-extra', '@org/review-extra');
  writeSkill(root, 'org-review-extra', 'extra', 'Extra skill for @org/review-extra.');

  writePluginManifest(root, 'review', 'review');
  writeSkill(root, 'review', 'a', 'Skill a for review.');
  writeSkill(root, 'review', 'b', 'Skill b for review.');
  writeFile(root, 'review/mcp.json', `${JSON.stringify({ mcpServers: { lint: { url: 'http://127.0.0.1:9/lint' } } }, null, 2)}\n`);

  writePluginManifest(root, 'docs', 'docs');
  writeSkill(root, 'docs', 'write-readme', 'Write a README for docs.');
}

function buildCountRepo(root) {
  writeFile(
    root,
    '.cursor-plugin/marketplace.json',
    `${JSON.stringify({
      name: 'count',
      plugins: [{ name: 'pair', source: './pair' }],
    }, null, 2)}\n`,
  );
  writePluginManifest(root, 'pair', 'pair');
  writeSkill(root, 'pair', 'one', 'First skill in pair.');
  writeSkill(root, 'pair', 'two', 'Second skill in pair.');
}

module.exports = {
  timeoutSec: 300,

  setup(ctx) {
    const teamBare = initBare(ctx.repos, 'team', buildTeamRepo);
    const countBare = initBare(ctx.repos, 'count', buildCountRepo);
    return {
      settings: {
        'teamPlugins.repositories': [ctx.url(teamBare), ctx.url(countBare)],
        'teamPlugins.enabled': [ORG, SCOPED, SIBLING, REVIEW],
      },
      data: {
        teamBare,
        teamWork: path.join(ctx.repos, 'team-author'),
      },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const setupFile = path.join(hook.storage, 'setup.json');
    const readSetup = () => JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    const setupText = () => fs.readFileSync(setupFile, 'utf8');
    const presetByName = (name) => readSetup().presets.find((p) => p.name === name);
    const thisProjectKey = projectKey(vscode.workspace);
    const otherProjectKey = projectKey({
      workspaceFolders: [{ uri: vscode.Uri.file(path.join(hook.storage, 'other-project')) }],
    });
    const registered = (name) => hook.registrations()[name];
    const skillsOf = (name) => {
      const dir = registered(name);
      if (!dir) {
        return [];
      }
      const skillsDir = path.join(dir, 'skills');
      return fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()
        ? fs.readdirSync(skillsDir).filter((s) => fs.existsSync(path.join(skillsDir, s, 'SKILL.md'))).sort()
        : [];
    };
    const serversOf = (name) => {
      const dir = registered(name);
      if (!dir) {
        return [];
      }
      const mcpFile = path.join(dir, 'mcp.json');
      if (!fs.existsSync(mcpFile)) {
        return [];
      }
      return Object.keys(JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers || {}).sort();
    };
    const repoOf = (name) => hook.tree().find((n) => n.id.startsWith('repo:') && n.label === name);
    const problem = (id) => (t.find('needs-attention')?.children || []).find((r) => r.id === id);
    const selectedInSetup = (id) => t.waitFor(() => hook.setupSelection()[0] === id, `${id} selected in My setup (${hook.setupSelection()})`);
    const command = async (name, arg, respond) => {
      hook.clearCalls();
      hook.respond(respond);
      await vscode.commands.executeCommand(`teamPlugins.${name}`, arg);
      await t.idle();
    };
    const git = async (args, cwd) => {
      const res = await t.git(args, cwd);
      assert.equal(res.code, 0, `git ${args.join(' ')}: ${res.stderr}`);
      return res.stdout;
    };
    const commitAndPush = async (message) => {
      await git(['add', '-A'], data.teamWork);
      await git([...ALICE, 'commit', '-q', '-m', message], data.teamWork);
      await git(['push', '-q', 'origin', 'HEAD'], data.teamWork);
      await vscode.commands.executeCommand('teamPlugins.syncNow');
      await t.idle();
    };

    // Wait for initial registration of all enabled plugins and open My setup.
    await t.waitFor(
      () => registered(ORG) && registered(SCOPED) && registered(SIBLING) && registered(REVIEW) && repoOf('count'),
      'all initial plugins registered and count repo loaded',
      60000,
    );
    await t.idle();
    await vscode.commands.executeCommand('teamPlugins.openView');
    await t.waitFor(() => hook.viewVisible() && hook.setupVisible(), 'My setup and Catalog visible');

    // Seed a second project in setup.json with its own customization.
    const defaultPreset = presetByName('Default');
    const otherChoices = { presetId: defaultPreset.id, enabled: [], excluded: [SCOPED_SKILL] };
    const seeded = readSetup();
    seeded.projects[otherProjectKey] = otherChoices;
    writeFileAtomic(setupFile, JSON.stringify(seeded));
    await t.idle();

    // ---- Part 1: Slash-named plugin saved exclusions (@org, @org/review, @org/review-extra) ----
    t.step('1a. slash-named plugins start active, including lint in @org/review');
    assert.deepEqual(skillsOf(ORG), ['core']);
    assert.deepEqual(skillsOf(SCOPED), ['code-review']);
    assert.deepEqual(serversOf(SCOPED), ['lint']);
    assert.deepEqual(skillsOf(SIBLING), ['extra']);

    t.step('1b. untick only @org/review/mcp/lint without affecting @org or @org/review-extra');
    await hook.check(`item:${SCOPED_LINT}`, false);
    await t.idle();
    assert.deepEqual(serversOf(SCOPED), []);
    assert.deepEqual(skillsOf(SCOPED), ['code-review']);
    assert.deepEqual(skillsOf(ORG), ['core']);
    assert.deepEqual(skillsOf(SIBLING), ['extra']);
    assert.deepEqual(hook.setup().project.disabled, [SCOPED_LINT]);

    t.step('1c. Save current setup as... with Follow whole plugins');
    let followDetail = '';
    await command('savePersonalPreset', undefined, (r, args) => {
      if (r.kind === 'showInputBox') {
        return 'Follow Test';
      }
      if (r.kind === 'showQuickPick') {
        const option = args[0].find((item) => item.label === 'Follow whole plugins');
        followDetail = option?.detail || '';
        return option;
      }
      return undefined;
    });
    assert.ok(followDetail.includes(ORG) && followDetail.includes(SCOPED) && followDetail.includes(SIBLING), followDetail);
    const followPreset = presetByName('Follow Test');
    assert.ok(followPreset, setupText());
    assert.ok(followPreset.enabled.includes(ORG), JSON.stringify(followPreset));
    assert.ok(followPreset.enabled.includes(SCOPED), JSON.stringify(followPreset));
    assert.ok(followPreset.enabled.includes(SIBLING), JSON.stringify(followPreset));
    assert.deepEqual(followPreset.excluded, [SCOPED_LINT]);

    t.step('1d. Save current setup as... with Only current items');
    await command('savePersonalPreset', undefined, (r) => {
      if (r.kind === 'showInputBox') {
        return 'Current Test';
      }
      if (r.kind === 'showQuickPick') {
        return 'Only current items';
      }
      return undefined;
    });
    const currentPreset = presetByName('Current Test');
    assert.ok(currentPreset, setupText());
    assert.ok(currentPreset.enabled.includes(ORG_CORE), JSON.stringify(currentPreset));
    assert.ok(currentPreset.enabled.includes(SCOPED_SKILL), JSON.stringify(currentPreset));
    assert.ok(currentPreset.enabled.includes(SIBLING_SKILL), JSON.stringify(currentPreset));
    assert.ok(!currentPreset.enabled.includes(SCOPED_LINT), JSON.stringify(currentPreset));
    assert.ok(!currentPreset.enabled.includes(ORG) && !currentPreset.enabled.includes(SCOPED) && !currentPreset.enabled.includes(SIBLING));

    t.step('1e. Save customizations to preset...: cancel leaves everything unchanged');
    const beforeCancel = setupText();
    await command('saveCustomizations', undefined, () => undefined);
    assert.equal(setupText(), beforeCancel);
    assert.deepEqual(hook.setup().project.disabled, [SCOPED_LINT]);
    assert.deepEqual(presetByName('Default').excluded, []);

    t.step('1f. Save customizations to preset...: confirm saves exclusion into Default and leaves other project alone');
    let modalDetail = '';
    await command('saveCustomizations', undefined, (r) => {
      if (r.modal) {
        modalDetail = r.detail || '';
        return 'Save';
      }
      return undefined;
    });
    assert.match(modalDetail, /Removes · .*team:@org\/review\/mcp\/lint/, modalDetail);
    assert.doesNotMatch(modalDetail, /No change/i, modalDetail);
    assert.deepEqual(presetByName('Default').excluded, [SCOPED_LINT]);
    assert.deepEqual(hook.setup().project, { enabled: [], disabled: [] });
    assert.deepEqual(readSetup().projects[otherProjectKey], otherChoices);
    assert.deepEqual(serversOf(SCOPED), []);
    assert.deepEqual(skillsOf(ORG), ['core']);
    assert.deepEqual(skillsOf(SCOPED), ['code-review']);
    assert.deepEqual(skillsOf(SIBLING), ['extra']);

    t.step('1g. after reloading the extension, lint stays off in registered files');
    await hook.newWindow();
    await t.idle();
    assert.deepEqual(serversOf(SCOPED), []);
    assert.deepEqual(skillsOf(ORG), ['core']);
    assert.deepEqual(skillsOf(SCOPED), ['code-review']);
    assert.deepEqual(skillsOf(SIBLING), ['extra']);

    t.step('1h. whole-plugin off/on on @org does not affect @org/review or @org/review-extra, and removeCustomization removes only that row');
    await hook.check(`item:${SCOPED_SKILL}`, false);
    await t.idle();
    assert.deepEqual(skillsOf(SCOPED), []);
    await command('setWholePluginOff', { kind: 'plugin', key: ORG });
    assert.equal(registered(ORG), undefined);
    assert.equal(registered(SCOPED), undefined);
    assert.ok(registered(SIBLING));
    assert.deepEqual(skillsOf(SIBLING), ['extra']);
    assert.deepEqual([...hook.setup().project.disabled].sort(), [ORG, SCOPED_SKILL].sort());

    await command('setWholePluginOn', { kind: 'plugin', key: ORG });
    assert.deepEqual(skillsOf(ORG), ['core']);
    assert.deepEqual(skillsOf(SIBLING), ['extra']);
    assert.deepEqual(hook.setup().project.enabled, [ORG]);
    assert.deepEqual(hook.setup().project.disabled, [SCOPED_SKILL]);

    await command('removeCustomization', { key: ORG });
    assert.deepEqual(hook.setup().project.enabled, []);
    assert.deepEqual(hook.setup().project.disabled, [SCOPED_SKILL]);
    assert.deepEqual(skillsOf(ORG), ['core']);

    await command('resetProjectCustomizations');
    assert.deepEqual(hook.setup().project, { enabled: [], disabled: [] });
    assert.deepEqual(skillsOf(SCOPED), ['code-review']);
    assert.deepEqual(serversOf(SCOPED), []);

    // ---- Part 2: Undo after a recorded rename ----
    await git(['clone', '-q', data.teamBare, data.teamWork]);
    const marketFile = path.join(data.teamWork, '.cursor-plugin', 'marketplace.json');
    const readMarket = () => JSON.parse(fs.readFileSync(marketFile, 'utf8'));
    const writeMarket = (obj) => fs.writeFileSync(marketFile, `${JSON.stringify(obj, null, 2)}\n`);

    t.step('2a. Undo an inherited skill after a recorded item rename restores the new ID');
    assert.ok(t.find(`active:${REVIEW_A}`));
    await hook.check(`active:${REVIEW_A}`, false);
    await t.idle();
    assert.ok(t.find('active-undo'));
    assert.ok(!skillsOf(REVIEW).includes('a'));

    fs.renameSync(path.join(data.teamWork, 'review', 'skills', 'a'), path.join(data.teamWork, 'review', 'skills', 'a2'));
    writeSkill(data.teamWork, 'review', 'a2', 'Renamed skill a2 for review.');
    const m1 = readMarket();
    m1.renamed = { ...(m1.renamed || {}), 'review/skills/a': 'review/skills/a2' };
    writeMarket(m1);
    await commitAndPush('Rename review/skills/a to a2');
    await t.waitFor(() => t.find(`item:${REVIEW_A2}`), 'renamed skill a2 in catalog');
    assert.ok(t.find('active-undo'), 'Undo row stays after rename');

    await vscode.commands.executeCommand('teamPlugins.undoUntick');
    await t.idle();
    assert.ok(t.find(`active:${REVIEW_A2}`), 'a2 restored in Active items');
    assert.ok(skillsOf(REVIEW).includes('a2'), 'a2 present in registered files');
    assert.equal(t.find('active-undo'), undefined);
    await selectedInSetup(`active:${REVIEW_A2}`);

    t.step('2b. Undo a project addition after a plugin rename restores under guides and keeps pre-rename spelling in setup.json');
    await hook.check(`item:${DOCS_SKILL}`, true);
    await t.idle();
    assert.ok(t.find(`active:${DOCS_SKILL}`));
    assert.deepEqual(readSetup().projects[thisProjectKey]?.enabled, [DOCS_SKILL]);

    await hook.check(`active:${DOCS_SKILL}`, false);
    await t.idle();
    assert.ok(t.find('active-undo'));
    assert.equal(registered(DOCS), undefined);

    fs.renameSync(path.join(data.teamWork, 'docs'), path.join(data.teamWork, 'guides'));
    writePluginManifest(data.teamWork, 'guides', 'guides');
    const m2 = readMarket();
    m2.plugins = m2.plugins.map((p) => (p.name === 'docs' ? { name: 'guides', source: './guides' } : p));
    m2.renamed = { ...(m2.renamed || {}), docs: 'guides' };
    writeMarket(m2);
    await commitAndPush('Rename plugin docs to guides');
    await t.waitFor(() => t.find(`item:${GUIDES_SKILL}`), 'renamed plugin guides in catalog');
    assert.ok(t.find('active-undo'));

    await vscode.commands.executeCommand('teamPlugins.undoUntick');
    await t.idle();
    assert.ok(t.find(`active:${GUIDES_SKILL}`), 'write-readme restored under guides');
    assert.deepEqual(skillsOf(GUIDES), ['write-readme']);
    assert.deepEqual(readSetup().projects[thisProjectKey]?.enabled, [DOCS_SKILL], 'raw setup.json keeps pre-rename spelling');

    t.step('2c. Undo a renamed MCP server with a pending code change brings it back paused');
    assert.deepEqual(serversOf(REVIEW), ['lint']);
    await hook.check(`active:${REVIEW_LINT}`, false);
    await t.idle();
    assert.ok(t.find('active-undo'));
    assert.deepEqual(serversOf(REVIEW), []);

    const reviewMcp = path.join(data.teamWork, 'review', 'mcp.json');
    fs.writeFileSync(
      reviewMcp,
      `${JSON.stringify({ mcpServers: { lint2: { url: 'http://127.0.0.1:9/lint-2' } } }, null, 2)}\n`,
    );
    const m3 = readMarket();
    m3.renamed = { ...(m3.renamed || {}), 'review/mcp/lint': 'review/mcp/lint2' };
    writeMarket(m3);
    await commitAndPush('Rename lint to lint2 and change URL');
    await t.waitFor(() => t.find(`item:${REVIEW_LINT2}`), 'renamed server lint2 in catalog');
    assert.equal(problem(`problem:paused:${REVIEW_LINT2}`), undefined, 'unticked server is not paused yet');
    assert.ok(t.find('active-undo'));

    await vscode.commands.executeCommand('teamPlugins.undoUntick');
    await t.idle();
    const paused = problem(`problem:paused:${REVIEW_LINT2}`);
    assert.ok(paused, JSON.stringify(t.find('needs-attention')));
    assert.equal(paused.description, 'Paused · Show in Catalog');
    assert.match(paused.tooltip, /An update (added this item|changed code this item runs)/);
    assert.equal(t.find(`active:${REVIEW_LINT2}`), undefined, 'paused server must not appear in Active items');
    assert.deepEqual(serversOf(REVIEW), [], 'paused server must not be in registered mcp.json');

    t.step('2d. a different project choice cancels Undo and undoUntick does nothing');
    await hook.check(`active:${REVIEW_B}`, false);
    await t.idle();
    assert.ok(t.find('active-undo'));
    await hook.check(`item:${ORG_CORE}`, false);
    await t.idle();
    assert.equal(t.find('active-undo'), undefined);
    const beforeNoop = hook.setup().project;
    await vscode.commands.executeCommand('teamPlugins.undoUntick');
    await t.idle();
    assert.deepEqual(hook.setup().project, beforeNoop);
    assert.equal(t.find(`active:${REVIEW_B}`), undefined);

    // ---- Part 3: One active count (repository & plugin counts and token cost match delivered files) ----
    t.step('3a. normal delivery: repository and plugin rows agree on 1/2 and token cost');
    await hook.check(`item:${PAIR_ONE}`, true);
    await t.waitFor(() => registered(PAIR), 'count:pair registered');
    await t.idle();
    const pairCopy = registered(PAIR);
    assert.deepEqual(skillsOf(PAIR), ['one']);
    assert.ok(repoOf('count').description.startsWith('1/2'), repoOf('count').description);
    assert.ok(t.find(`plugin:${PAIR}`).description.startsWith('1/2'), t.find(`plugin:${PAIR}`).description);
    assert.match(t.find(`plugin:${PAIR}`).description, /~\d+ tokens/, t.find(`plugin:${PAIR}`).description);
    assert.equal(t.find(`plugin:${PAIR}`).checked, false);
    assert.equal(t.find(`plugin:${PAIR}`).icon, 'pie-chart');
    assert.ok(t.find(`active:${PAIR_ONE}`));

    t.step('3b. stale copy serving previous subset: repository and plugin rows both stay at 1/2 with only skill one tokens');
    const blockTwo = path.join(pairCopy, 'skills', 'two');
    fs.writeFileSync(blockTwo, 'block-two');
    try {
      await hook.check(`item:${PAIR_TWO}`, true);
      await t.waitFor(() => problem(`problem:plugin:${PAIR}`), 'count:pair stale-copy failure in Needs attention');
      assert.equal(registered(PAIR), pairCopy);
      assert.deepEqual(skillsOf(PAIR), ['one']);
      assert.ok(t.find(`active:${PAIR_ONE}`));
      assert.equal(t.find(`active:${PAIR_TWO}`), undefined);
      const countRepo = repoOf('count');
      const pairPlugin = t.find(`plugin:${PAIR}`);
      assert.ok(countRepo.description.startsWith('1/2'), countRepo.description);
      assert.ok(pairPlugin.description.startsWith('1/2'), pairPlugin.description);
      assert.match(pairPlugin.description, /~\d+ tokens/, pairPlugin.description);
      assert.equal(pairPlugin.checked, true, 'checkbox reflects full selection independently of stale copy');
      assert.equal(problem(`problem:plugin:${PAIR}`).description, 'Not up to date · Show log');
      assert.equal(problem(`problem:plugin:${PAIR}`).command, 'Show log');
    } finally {
      fs.rmSync(blockTwo, { force: true });
    }

    t.step('3c. failed load: both repository and plugin rows show 0/2 without active tokens while checkbox stays partial');
    await hook.check(`plugin:${PAIR}`, false);
    await t.waitFor(() => !registered(PAIR), 'count:pair unregistered');
    await t.idle();
    const skillsDir = path.join(pairCopy, 'skills');
    fs.rmSync(skillsDir, { recursive: true, force: true });
    fs.writeFileSync(skillsDir, 'block-skills');
    try {
      await hook.check(`item:${PAIR_ONE}`, true);
      await t.waitFor(() => problem(`problem:plugin:${PAIR}`), 'count:pair failed-load in Needs attention');
      assert.equal(registered(PAIR), undefined);
      assert.equal(t.find(`active:${PAIR_ONE}`), undefined);
      const countRepo = repoOf('count');
      const pairPlugin = t.find(`plugin:${PAIR}`);
      assert.ok(countRepo.description.startsWith('0/2'), countRepo.description);
      assert.doesNotMatch(countRepo.description, /~\d+ tokens/, countRepo.description);
      assert.ok(pairPlugin.description.startsWith('0/2'), pairPlugin.description);
      assert.doesNotMatch(pairPlugin.description, /~\d+ tokens/, pairPlugin.description);
      assert.match(pairPlugin.tooltip, /If loaded, in every chat/, pairPlugin.tooltip);
      assert.doesNotMatch(pairPlugin.tooltip, /In every chat:/, pairPlugin.tooltip);
      assert.equal(pairPlugin.checked, false);
      assert.equal(pairPlugin.icon, 'pie-chart');
      assert.equal(problem(`problem:plugin:${PAIR}`).description, 'Not loaded · Show log');
    } finally {
      fs.rmSync(skillsDir, { force: true });
    }

    t.step('3d. recovery: repository row, plugin row, Active items, and registered files all match again');
    await vscode.commands.executeCommand('teamPlugins.syncNow');
    await t.waitFor(() => registered(PAIR), 'count:pair registered again', 60000);
    await t.idle();
    assert.equal(problem(`problem:plugin:${PAIR}`), undefined);
    assert.deepEqual(skillsOf(PAIR), ['one']);
    assert.ok(t.find(`active:${PAIR_ONE}`));
    assert.ok(repoOf('count').description.startsWith('1/2'), repoOf('count').description);
    assert.ok(t.find(`plugin:${PAIR}`).description.startsWith('1/2'), t.find(`plugin:${PAIR}`).description);
    assert.match(t.find(`plugin:${PAIR}`).description, /~\d+ tokens/, t.find(`plugin:${PAIR}`).description);
    t.noSpinner();
  },
};
