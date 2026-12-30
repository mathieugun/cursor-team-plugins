'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createZip, readZip } = require('../scripts/zip');
const { buildVsix } = require('../scripts/package');
const { tmpDir, rmDir } = require('./helpers');

test('zip round trip', () => {
  const big = Buffer.from('repeated text line\n'.repeat(5500)); // ~100 KB
  const zip = createZip([
    { name: 'empty.txt', data: Buffer.alloc(0) },
    { name: 'dir/big.txt', data: big },
  ]);
  const entries = readZip(zip);
  assert.deepEqual(entries.map((e) => e.name), ['empty.txt', 'dir/big.txt']);
  assert.equal(entries[0].data.length, 0);
  assert.ok(entries[1].data.equals(big));
});

test('buildVsix', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const out = buildVsix(path.join(dir, 'x.vsix'));
  const entries = readZip(fs.readFileSync(out));
  const names = entries.map((e) => e.name);
  for (const n of [
    '[Content_Types].xml',
    'extension.vsixmanifest',
    'extension/package.json',
    'extension/extension.js',
    'extension/README.md',
    'extension/LICENSE.txt',
    'extension/lib/catalog.js',
    'extension/lib/setup.js',
    'extension/resources/activity.svg',
    'extension/resources/icon.png',
    'extension/resources/walkthrough-git.md',
    'extension/resources/walkthrough-create.md',
    'extension/resources/walkthrough-repository.md',
    'extension/resources/walkthrough-plugins.md',
    'extension/resources/walkthrough-chat.md',
    'extension/resources/sample/catalog/.cursor-plugin/marketplace.json',
    'extension/resources/sample/catalog/review/skills/code-review/SKILL.md',
    'extension/resources/sample/catalog/writing/skills/commit-message/SKILL.md',
    'extension/resources/sample/project/README.md',
    'extension/resources/sample/project/cart.js',
  ]) {
    assert.ok(names.includes(n), n);
  }
  assert.ok(!names.some((n) => n.startsWith('extension/test/') || n.startsWith('extension/scripts/')));
  const manifest = entries.find((e) => e.name === 'extension.vsixmanifest').data.toString('utf8');
  assert.ok(manifest.includes('Id="cursor-team-plugins"'));
  assert.ok(manifest.includes('Publisher="mathieugun"'));
  assert.ok(manifest.includes(`Version="${require('../package.json').version}"`));
  assert.ok(manifest.includes('<Icon>extension/resources/icon.png</Icon>'));
  assert.ok(manifest.includes('Path="extension/LICENSE.txt"'));
});

// The README is the extension's details page, which opens only http, https and mailto links (Cursor 3.31): a relative
// link to a file (or any other scheme) does nothing when clicked.
test('the README links only to web pages', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  const links = [...readme.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  for (const l of links) {
    assert.match(l, /^(https?|mailto):/i, `${l} can't be opened from the extension's details page`);
  }
});

test("the walkthrough's files and commands exist", () => {
  const root = path.join(__dirname, '..');
  const pkg = require('../package.json');
  const commands = new Set(pkg.contributes.commands.map((c) => c.command));
  const commandLinks = (text) => [...text.matchAll(/\(command:([\w.]+)\)/g)].map((m) => m[1]);
  assert.ok(pkg.contributes.walkthroughs.length > 0);
  for (const w of pkg.contributes.walkthroughs) {
    for (const s of w.steps) {
      for (const file of [s.media.markdown, s.media.image].filter(Boolean)) {
        assert.ok(fs.existsSync(path.join(root, file)), `${w.id}/${s.id}: ${file} is missing`);
      }
      if (s.media.markdown) {
        const md = fs.readFileSync(path.join(root, s.media.markdown), 'utf8');
        for (const l of [...md.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1])) {
          assert.match(l, /^https:/i, `${s.media.markdown}: ${l}`);
        }
      }
      for (const id of commandLinks(s.description)) {
        assert.ok(commands.has(id), `${w.id}/${s.id}: unknown command ${id}`);
      }
    }
  }
  for (const v of pkg.contributes.viewsWelcome) {
    for (const id of commandLinks(v.contents)) {
      assert.ok(commands.has(id), `viewsWelcome: unknown command ${id}`);
    }
  }
});

test('legacy selection settings are available for import and project customizations have inline actions', () => {
  const { configuration, menus } = require('../package.json').contributes;
  const settings = configuration.properties;
  for (const key of ['enabled', 'excluded']) {
    assert.equal(settings[`teamPlugins.${key}`].scope, 'application');
    assert.match(settings[`teamPlugins.${key}`].deprecationMessage, /1\.x/);
  }
  assert.equal(settings['teamPlugins.projectEnabled'], undefined);
  assert.equal(settings['teamPlugins.projectDisabled'], undefined);
  for (const command of ['teamPlugins.removeCustomization', 'teamPlugins.resetProjectCustomizations']) {
    assert.ok(menus['view/item/context'].some((entry) => entry.command === command && entry.group === 'inline'), command);
  }
  assert.equal(menus.commandPalette.some((entry) => entry.command === 'teamPlugins.resetProjectCustomizations' && entry.when === 'false'), false);
});

// The context values of a paused row end with `.paused` (request 60): the menus that match a plugin, an item or a hook group
// by an end anchor still match it.
test('the item menus match the paused context values', () => {
  const menus = require('../package.json').contributes.menus['view/item/context'];
  const matches = (command, value) => {
    const entries = menus.filter((m) => m.command === command);
    assert.ok(entries.length > 0, command);
    return entries.some((m) => {
      const found = /viewItem =~ \/(.*)\/$/.exec(m.when);
      return !!found && new RegExp(found[1]).test(value);
    });
  };
  for (const kind of ['plugin', 'child', 'hooks']) {
    assert.equal(matches('teamPlugins.showChanges', `${kind}.paused`), true, kind);
  }
  assert.equal(matches('teamPlugins.showChanges', 'script.paused'), true);
  // Show changes stays off the rows that have nothing to show
  assert.equal(matches('teamPlugins.showChanges', 'plugin'), false);
  assert.equal(matches('teamPlugins.showChanges', 'hooks'), false);
  assert.equal(matches('teamPlugins.showChanges', 'child'), true);
  assert.equal(matches('teamPlugins.showChanges', 'skillFile.updated'), true);
});

// Each row's menu before accounting for its OpenCode actions (command ids without `teamPlugins.`).
const MENU_BEFORE = {
  'plugin': 'setWholePluginOn setWholePluginOff rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.paused': 'setWholePluginOn setWholePluginOff showChanges rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.draft': 'setWholePluginOn setWholePluginOff moveDraft rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.draft.paused': 'setWholePluginOn setWholePluginOff rename newSkill newRule newCommand newAgent newMcpServer',
  'child': 'showChanges rename',
  'child.paused': 'showChanges rename',
  'child.draft': 'rename',
  'child.draft.paused': 'rename',
  'hooks': '',
  'hooks.paused': 'showChanges',
  'hooks.draft': '',
  'hooks.draft.paused': '',
  'script.paused': 'showChanges',
  'skillFile': 'showChanges',
  'skillFile.new': 'showChanges',
  'skillFile.updated': 'showChanges',
  'changes': 'commitAndPush pushToBranch discardLocalChanges',
  'changes.error': '',
  'change': '',
  'conflicts': '',
  'preset': 'savePersonalPreset usePersonalPreset',
  'preset.customized': 'saveCustomizations savePersonalPreset usePersonalPreset',
  'customizations': 'saveCustomizations resetProjectCustomizations',
  'customization': 'removeCustomization',
  'activeItem': 'revealInCatalog',
  'activeItems': '',
  'activeGroup': '',
  'activeUndo': '',
  'attention': '',
  'problem': '',
  'conflict': 'openConflict keepRepositoryVersion keepCopyVersion',
  'repo.managed': 'whatChanged switchBranch openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.otherBranch': 'whatChanged switchBranch mergeDefault openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.otherBranch.pullRequest': 'whatChanged switchBranch mergeDefault openPullRequest openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.projectBranch': 'whatChanged switchBranch useGlobalBranch openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.projectBranch.otherBranch': 'whatChanged switchBranch useGlobalBranch mergeDefault openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.projectBranch.otherBranch.pullRequest': 'whatChanged switchBranch useGlobalBranch mergeDefault openPullRequest openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.local': 'whatChanged openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.drafts': 'openRepo newPlugin',
  'error': '',
  'outsideShareable': 'shareWithTeam',
  'outsideFile': '',
};

// The view that has the rows of a contextValue: a menu entry for another view would never show.
function viewOf(contextValue) {
  if (/^(preset(\.customized)?|customizations?|active.*|temporary.*|attention|problem)$/.test(contextValue)) {
    return 'setup';
  }
  return contextValue.startsWith('outside') ? 'outside' : 'plugins';
}

function menuEntries(contextValue) {
  const menu = require('../package.json').contributes.menus['view/item/context'];
  return menu.filter(({ when }) => {
    const m = /^view == teamPlugins\.(setup|plugins|outside) && viewItem (?:=~ \/(.*)\/|== (\S+))$/.exec(when);
    assert.ok(m, `a when expression this test can't read: ${when}`);
    return m[1] === viewOf(contextValue) && (m[2] !== undefined ? new RegExp(m[2]).test(contextValue) : m[3] === contextValue);
  });
}

function menuOf(contextValue) {
  return [...new Set(menuEntries(contextValue).map((e) => e.command.replace('teamPlugins.', '')))].sort();
}

test('Catalog menus preserve prior actions and offer Add temporarily on plugins and items', () => {
  const sorted = (text) => text.split(' ').filter(Boolean).sort();
  for (const [contextValue, commands] of Object.entries(MENU_BEFORE)) {
    const selectable = /^(plugin|child|hooks)(\.|$)/.test(contextValue);
    const additions = selectable ? ['addTemporarily'] : [];
    if (contextValue.startsWith('plugin')) {
      additions.push('convertToOpenCode');
    }
    const expected = [...sorted(commands), ...additions];
    assert.deepEqual(menuOf(contextValue), expected.sort(), contextValue);
    if (selectable) {
      assert.deepEqual(menuOf(`${contextValue}.temporary`), [...expected, 'removeTemporary'].sort(), contextValue);
      const keep = contextValue.startsWith('plugin') ? [] : ['keepInProject'];
      assert.deepEqual(menuOf(`${contextValue}.temporaryOnly`), [...expected, 'removeTemporary', ...keep].sort(), contextValue);
    }
    // an agent or a server: the same commands as another item, and the two new ones
    if (/^child(\.|$)/.test(contextValue)) {
      const suffix = contextValue.slice('child'.length);
      const convertible = [...expected, 'convertToOpenCode'];
      const outdated = [...convertible, 'markOpenCodeUpToDate'];
      assert.deepEqual(menuOf(`child.convertible${suffix}`), convertible.sort(), contextValue);
      assert.deepEqual(menuOf(`child.convertible.outdated${suffix}`), outdated.sort(), contextValue);
      assert.deepEqual(menuOf(`child.convertible.outdated${suffix}.temporaryOnly`),
        [...outdated, 'removeTemporary', 'keepInProject'].sort(), contextValue);
    }
  }
});

test('Temporary menu actions work with the mouse and keyboard', () => {
  const { commands, menus } = require('../package.json').contributes;
  assert.equal(commands.find((c) => c.command === 'teamPlugins.addTemporarily').icon, '$(clock)');
  assert.ok(!menus.commandPalette.some((m) => m.command === 'teamPlugins.addTemporarily' && m.when === 'false'));
  const groups = (contextValue, command) => menuEntries(contextValue)
    .filter((m) => m.command === `teamPlugins.${command}`).map((m) => m.group);
  for (const row of ['plugin', 'child', 'hooks.paused', 'child.convertible.paused.temporaryOnly']) {
    assert.deepEqual(groups(row, 'addTemporarily'), ['inline', '0_temporary@1'], row);
  }
  assert.deepEqual(groups('temporary', 'clearTemporary'), ['inline', '0_temporary@2']);
  assert.deepEqual(groups('temporaryEntry', 'removeTemporary'), ['inline', '0_temporary@2']);
  assert.deepEqual(menuOf('temporaryEntry.temporaryOnly'), ['keepInProject', 'removeTemporary']);
  assert.deepEqual(menuOf('temporaryMember.temporaryOnly'), ['keepInProject']);
  assert.deepEqual(menuOf('activeItem.temporaryOnly'), ['keepInProject', 'removeTemporary', 'revealInCatalog']);
  assert.deepEqual(menuOf('activeItem.temporary'), ['removeTemporary', 'revealInCatalog']);
});

test('the sidebar: My setup, Catalog, Outside, with My setup and Catalog sharing the height', () => {
  const { views, menus, commands } = require('../package.json').contributes;
  assert.deepEqual(views.teamPlugins.map((v) => [v.id, v.name, v.initialSize, v.when, v.visibility]), [
    ['teamPlugins.setup', 'My setup', 5, '!teamPlugins.nothingToShow', undefined],
    ['teamPlugins.plugins', 'Catalog', 5, undefined, undefined],
    ['teamPlugins.outside', 'Outside team plugins', 1, undefined, 'collapsed'],
  ]);
  const titles = (icons) => menus['view/title']
    .filter((m) => m.when.startsWith('view == teamPlugins.plugins') && m.group.startsWith('navigation') === icons)
    .map((m) => m.command.replace('teamPlugins.', '')).sort();
  assert.deepEqual(titles(true), ['commitAndPush', 'syncNow']);
  assert.ok(titles(false).includes('addRepository') && titles(false).includes('openRepo') && titles(false).includes('showLog'));
  // every command of a menu of an active item exists, and Reveal in Catalog is also an icon on the row
  const known = new Set(commands.map((c) => c.command));
  const active = menuEntries('activeItem');
  assert.ok(active.length > 0 && active.every((m) => known.has(m.command)));
  assert.ok(active.some((m) => m.command === 'teamPlugins.revealInCatalog' && m.group === 'inline'));
  assert.ok(commands.find((c) => c.command === 'teamPlugins.revealInCatalog').icon);
  for (const command of ['teamPlugins.browseCatalog', 'teamPlugins.revealInCatalog', 'teamPlugins.undoUntick', 'teamPlugins.showProblem']) {
    assert.ok(known.has(command), command);
    assert.ok(menus.commandPalette.some((m) => m.command === command && m.when === 'false'), command);
  }
  assert.equal(commands.find((c) => c.command === 'teamPlugins.savePersonalPreset').icon, '$(save-as)');
  for (const row of ['preset', 'preset.customized']) {
    assert.ok(menuEntries(row).some((m) => m.command === 'teamPlugins.savePersonalPreset' && m.group === 'inline'), row);
  }
  const welcome = require('../package.json').contributes.viewsWelcome.find((w) => w.view === 'teamPlugins.setup');
  assert.ok(welcome, 'My setup welcome view');
  assert.equal(welcome.when, 'teamPlugins.emptySetup');
  assert.match(welcome.contents, /Choose a preset, browse the catalog, or add tools for this window\./);
  assert.match(welcome.contents, /\[Choose a preset…\]\(command:teamPlugins\.usePersonalPreset\)/);
  assert.match(welcome.contents, /\[Browse catalog…\]\(command:teamPlugins\.browseCatalog\)/);
  assert.match(welcome.contents, /\[Add temporarily…\]\(command:teamPlugins\.addTemporarily\)/);
  const pickStep = require('../package.json').contributes.walkthroughs[0].steps.find((s) => s.id === 'pickPlugins');
  assert.deepEqual(pickStep.completionEvents, ['onContext:teamPlugins.hasSelection']);
});

test('the status bar picker is a command of the palette', () => {
  const { commands, menus } = require('../package.json').contributes;
  const command = commands.find((c) => c.command === 'teamPlugins.currentSetup');
  assert.deepEqual(command, { command: 'teamPlugins.currentSetup', title: 'Current setup…', category: 'Team Plugins' });
  assert.ok(!menus.commandPalette.some((m) => m.command === 'teamPlugins.currentSetup'));
});
