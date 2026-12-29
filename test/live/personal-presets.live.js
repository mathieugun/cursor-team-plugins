'use strict';

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../../lib/fsUtil');
const { projectKey, setupOf } = require('../../lib/setup');
const { writeFile } = require('../helpers');

module.exports = {
  timeoutSec: 180,

  setup(ctx) {
    const team = ctx.makeTestRepo(path.join(ctx.repos, 'team.git'), {
      presets: { backend: { description: 'Backend review and documentation', enable: ['review', 'docs'] } },
    });
    const two = ctx.makeTestRepo(path.join(ctx.repos, 'team-two.git'), { name: 'team-two' });
    return {
      settings: { 'teamPlugins.repositories': [ctx.url(team), ctx.url(two)] },
      data: { team, work: path.join(ctx.repos, 'team-author') },
    };
  },

  async run(t) {
    const { hook, assert, vscode, data } = t;
    const review = 'team-test:review';
    const code = `${review}/skills/code-review`;
    const security = `${review}/skills/security-check`;
    const secondRule = 'team-two:review/rules/style.mdc';
    const secondDocs = 'team-two:docs';
    const secondDocsItems = (rows) => rows.filter((item) => item.id === secondDocs || item.id === `${secondDocs}/skills/write-readme`);
    const docs = 'team-test:docs';
    const future = `${docs}/skills/next-doc`;
    const setupFile = path.join(hook.storage, 'setup.json');
    const setupText = () => fs.readFileSync(setupFile, 'utf8');
    const stored = () => JSON.parse(setupText());
    const getPreset = (name) => stored().presets.find((p) => p.name === name);
    const active = () => t.find('active-preset')?.label;
    const command = async (name, respond) => {
      hook.clearCalls();
      hook.respond(respond);
      await vscode.commands.executeCommand(`teamPlugins.${name}`);
      await t.idle();
    };
    const choose = (labels, input, button) => command('usePersonalPreset', (r) => {
      if (r.kind === 'showQuickPick') {
        return labels.find((label) => r.items.includes(label));
      }
      return r.kind === 'showInputBox' ? input : r.modal ? button : undefined;
    });
    const personalAction = (name, action, answer) => command('usePersonalPreset', (r, args) => {
      if (r.kind === 'showQuickPick' && r.items.includes('My presets')) {
        return args[0].find((item) => item.label === name && item.preset && !item.source);
      }
      if (r.kind === 'showQuickPick' && r.items.includes(action)) {
        return action;
      }
      return answer?.(r, args);
    });
    const git = async (args, dir) => {
      const { code, stdout, stderr } = await t.git(args, dir);
      assert.equal(code, 0, `git ${args.join(' ')}: ${stderr}`);
      return stdout;
    };
    const repositoriesClean = async () => {
      for (const { key } of hook.states()) {
        assert.equal(await git(['status', '--porcelain'], t.cloneDir(key)), '');
      }
    };

    t.step('copy and use the team backend from the empty setup, then reopen the picker from the preset row');
    await t.waitFor(() => t.find(`item:${secondRule}`) && t.find(`item:${code}`), 'both repositories loaded', 60000);
    await t.idle();
    assert.deepEqual(hook.setupTree(), [], 'an unchosen setup starts in the empty welcome state');
    await choose(['backend', 'Copy and use in this project…', 'Follow whole plugins'], 'From Team', 'Copy and use');
    assert.equal(active(), 'From Team');
    assert.deepEqual([...hook.setup().preset.enabled].sort(), [docs, review]);
    hook.clearCalls();
    hook.respond(() => undefined);
    await hook.open('active-preset');
    assert.ok(t.messages('showQuickPick').some((m) => m.items.includes('My presets')), JSON.stringify(t.messages()));

    t.step('save my backend from the current setup, with my exclusion and the rule from the second repository');
    await hook.check(`item:${security}`, false);
    await hook.check(`item:${secondRule}`, true);
    const customizations = hook.setup().project;
    await choose(['Save current setup as…', 'Only current items'], 'backend');
    assert.equal(active(), 'From Team');
    assert.deepEqual(hook.setup().project, customizations);
    const backend = getPreset('backend');
    assert.ok(backend, setupText());
    assert.ok(backend.enabled.includes(code));
    assert.ok(backend.enabled.includes(secondRule));
    assert.ok(backend.enabled.includes(`${docs}/skills/write-readme`));
    assert.ok(!backend.enabled.includes(docs) && !backend.enabled.includes(review));
    await repositoriesClean();

    t.step('the picker distinguishes my backend from the team backend');
    let rows;
    await command('usePersonalPreset', (r, args) => {
      if (r.kind === 'showQuickPick') {
        rows = args[0];
      }
    });
    assert.ok(rows.findIndex((item) => item.label === 'My presets') < rows.findIndex((item) => item.label === 'Team presets'));
    const sameName = rows.filter((item) => item.label === 'backend');
    assert.equal(sameName.length, 2);
    assert.ok(sameName.some((row) => row.source && /team-test/.test(row.description)));
    for (const row of sameName) {
      assert.match(row.detail, /items?/);
      assert.match(row.detail, /tokens/);
    }
    await personalAction('backend', 'Use in this project');
    assert.equal(active(), 'backend');
    assert.deepEqual(hook.setup().project, customizations);

    t.step('a team preset update and a new skill leave my personal selection as saved');
    await git(['clone', data.team, data.work]);
    const market = path.join(data.work, '.cursor-plugin', 'marketplace.json');
    const marketplace = JSON.parse(fs.readFileSync(market, 'utf8'));
    marketplace.teamPresets.backend.enable = ['docs'];
    fs.writeFileSync(market, JSON.stringify(marketplace));
    writeFile(data.work, 'docs/skills/next-doc/SKILL.md', '---\nname: next-doc\ndescription: Additional docs skill\n---\nWrite another page.\n');
    await git(['add', '-A'], data.work);
    await git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Update team backend'], data.work);
    await git(['push', 'origin', 'HEAD'], data.work);
    await command('syncNow');
    await t.waitFor(() => t.find(`item:${future}`), 'new team skill appears');
    assert.deepEqual(getPreset('backend'), backend);
    assert.equal(t.find(`item:${future}`).checked, false);
    assert.equal(t.find(`item:${code}`).checked, true);
    assert.equal(t.find(`item:${security}`).checked, false);
    assert.equal(t.find(`item:${secondRule}`).checked, true);
    assert.ok(hook.registrations()[review]);
    await repositoriesClean();

    t.step('create and duplicate presets, and seed a second project using backend with its own exception');
    await command('usePersonalPreset', (r, args) => {
      if (r.kind === 'showQuickPick') {
        return r.canPickMany ? secondDocsItems(args[0]) : 'New preset…';
      }
      return r.kind === 'showInputBox' ? 'Frontend' : undefined;
    });
    const frontend = getPreset('Frontend');
    assert.deepEqual(frontend.enabled, [secondDocs]);
    await personalAction('backend', 'Duplicate', (r) => r.kind === 'showInputBox' ? 'Backend Backup' : undefined);
    const backup = getPreset('Backend Backup');
    assert.notEqual(backup.id, backend.id);
    assert.deepEqual(backup.enabled, backend.enabled);
    const secondProject = projectKey({ workspaceFolders: [{ uri: vscode.Uri.file(path.join(hook.storage, 'second-project')) }] });
    const follower = projectKey({ workspaceFolders: [{ uri: vscode.Uri.file(path.join(hook.storage, 'default-project')) }] });
    const secondChoices = { presetId: backend.id, enabled: [], excluded: [secondRule] };
    const beforeEdit = stored();
    beforeEdit.projects[secondProject] = secondChoices;
    writeFileAtomic(setupFile, JSON.stringify(beforeEdit));
    await t.idle();

    t.step('edit and rename the shared personal preset, preserving both projects’ choices');
    const edit = (confirm) => personalAction('backend', 'Edit…', (r, args) => {
      if (r.kind === 'showQuickPick' && r.canPickMany) {
        assert.ok(r.picked.includes('code-review'), JSON.stringify(r));
        return [...args[0].filter((item) => item.picked && item.id !== code), ...secondDocsItems(args[0])];
      }
      return r.modal ? confirm : undefined;
    });
    const original = setupText();
    await edit();
    assert.equal(setupText(), original);
    assert.ok(t.messages().some((m) => m.modal && m.buttons.includes('Save') && /project/i.test(`${m.message} ${m.detail}`)));
    await edit('Save');
    assert.equal(t.find(`item:${code}`).checked, false);
    assert.equal(t.find(`plugin:${secondDocs}`).checked, true);
    await personalAction('backend', 'Rename', (r) => r.kind === 'showInputBox' ? 'Engineering' : undefined);
    assert.equal(active(), 'Engineering');
    const renamed = getPreset('Engineering');
    assert.equal(renamed.id, backend.id);
    assert.deepEqual(hook.setup().project, customizations);
    assert.deepEqual(setupOf(stored(), secondProject), { preset: renamed, project: secondChoices });

    t.step('save this project’s customizations to its preset, leaving the second project’s exception');
    await hook.check(`item:${future}`, true);
    const beforeSave = setupText();
    await command('saveCustomizations');
    assert.equal(setupText(), beforeSave);
    assert.ok(t.messages().some((m) => m.modal && m.buttons.includes('Save') && /project/i.test(`${m.message} ${m.detail}`)));
    await command('saveCustomizations', (r) => r.modal ? 'Save' : undefined);
    assert.deepEqual(hook.setup().project, { enabled: [], disabled: [] });
    assert.ok(getPreset('Engineering').enabled.includes(future));
    assert.deepEqual(setupOf(stored(), secondProject).project, secondChoices);

    t.step('change the default, then explicitly follow it in this project');
    assert.equal(setupOf(stored(), follower).preset.name, 'Default');
    await personalAction('Frontend', 'Make default', (r) => r.modal ? 'Make default' : undefined);
    assert.equal(active(), 'Engineering');
    assert.equal(setupOf(stored(), secondProject).preset.name, 'Engineering');
    assert.equal(setupOf(stored(), follower).preset.name, 'Frontend');
    await choose(['Use default']);
    assert.equal(active(), 'Frontend');
    assert.equal(hook.registrations()[review], undefined);
    assert.equal(hook.registrations()[docs], undefined);

    t.step('delete a preset still in use, with a named replacement for the second project');
    const remove = (confirm) => personalAction('Engineering', 'Delete', (r) => {
      if (r.kind === 'showQuickPick') {
        return 'Frontend';
      }
      return r.modal ? confirm : undefined;
    });
    const beforeDelete = setupText();
    await remove();
    assert.equal(setupText(), beforeDelete);
    assert.ok(t.messages().some((m) => m.modal && m.buttons.includes('Delete')));
    await remove('Delete');
    assert.equal(getPreset('Engineering'), undefined);
    assert.deepEqual(setupOf(stored(), secondProject), {
      preset: frontend,
      project: { ...secondChoices, presetId: frontend.id },
    });
    assert.equal(active(), 'Frontend');
    await repositoriesClean();

    t.step('a team preset lists a plugin that can only be copied whole, alone and alongside individual items');
    const manifest = 'tools/.cursor-plugin/plugin.json';
    writeFile(data.work, manifest, JSON.stringify({ name: 'tools', commands: './tools' }));
    marketplace.plugins.push({ name: 'tools', source: './tools' });
    marketplace.teamPresets.tools = { enable: ['tools'] };
    marketplace.teamPresets.mixed = { enable: ['tools', 'docs/skills/write-readme'] };
    fs.writeFileSync(market, JSON.stringify(marketplace));
    await git(['add', '-A'], data.work);
    await git(['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Declare tools'], data.work);
    await git(['push', 'origin', 'HEAD'], data.work);
    await command('syncNow');
    for (const name of ['tools', 'mixed']) {
      let preview;
      await command('usePersonalPreset', (r, args) => {
        if (r.kind === 'showQuickPick' && r.items.includes('My presets')) {
          return name;
        }
        if (r.kind === 'showQuickPick' && r.items.includes('Make a personal copy…')) {
          preview = { rows: args[0], title: args[1].title };
          return 'Make a personal copy…';
        }
        return r.kind === 'showInputBox' ? name : undefined;
      });
      assert.match(preview.title, name === 'tools' ? /tools · 1 whole plugin/ : /1 item · 1 whole plugin/);
      const tools = preview.rows.find((row) => row.label === 'team-test:tools');
      assert.match(tools.description, /including future items/);
      assert.ok(tools.file.endsWith(path.normalize(manifest)) && fs.existsSync(tools.file));
      assert.deepEqual(getPreset(name).enabled, name === 'tools' ? ['team-test:tools'] : [`${docs}/skills/write-readme`, 'team-test:tools']);
    }
  },
};
