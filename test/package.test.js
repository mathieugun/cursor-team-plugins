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
  const states = ['', '.projectEnabled', '.projectDisabled', '.projectPartial'];
  for (const kind of ['plugin', 'child', 'hooks']) {
    for (const state of states) {
      const plain = kind + state;
      const paused = `${plain}.paused`;
      assert.equal(matches('teamPlugins.enableInProject', paused), matches('teamPlugins.enableInProject', plain), paused);
      assert.equal(matches('teamPlugins.disableInProject', paused), matches('teamPlugins.disableInProject', plain), paused);
      assert.equal(matches('teamPlugins.useProjectDefault', paused), matches('teamPlugins.useProjectDefault', plain), paused);
      assert.equal(matches('teamPlugins.showChanges', paused), true, paused);
    }
  }
  assert.equal(matches('teamPlugins.enableInProject', 'child.paused'), true);
  assert.equal(matches('teamPlugins.useProjectDefault', 'child.projectEnabled.paused'), true);
  // the row of a paused script only has Show changes
  assert.equal(matches('teamPlugins.showChanges', 'script.paused'), true);
  for (const command of ['teamPlugins.enableInProject', 'teamPlugins.disableInProject', 'teamPlugins.useProjectDefault']) {
    assert.equal(matches(command, 'script.paused'), false, command);
  }
  // Show changes stays off the rows that have nothing to show
  assert.equal(matches('teamPlugins.showChanges', 'plugin'), false);
  assert.equal(matches('teamPlugins.showChanges', 'hooks'), false);
  assert.equal(matches('teamPlugins.showChanges', 'child'), true);
  assert.equal(matches('teamPlugins.showChanges', 'skillFile.updated'), true);
});

// What each row's right-click menu offered before Convert to OpenCode (command ids without `teamPlugins.`). A marker added to
// a contextValue must leave every other command where it was.
const MENU_BEFORE = {
  'plugin': 'enableInProject disableInProject rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.paused': 'enableInProject disableInProject showChanges rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.draft': 'moveDraft rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.draft.paused': 'rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.projectEnabled': 'disableInProject useProjectDefault rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.projectEnabled.paused': 'disableInProject useProjectDefault showChanges rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.projectDisabled': 'enableInProject useProjectDefault rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.projectDisabled.paused': 'enableInProject useProjectDefault showChanges rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.projectPartial': 'enableInProject disableInProject useProjectDefault rename newSkill newRule newCommand newAgent newMcpServer',
  'plugin.projectPartial.paused': 'enableInProject disableInProject useProjectDefault showChanges rename newSkill newRule newCommand newAgent newMcpServer',
  'child': 'enableInProject disableInProject showChanges rename',
  'child.paused': 'enableInProject disableInProject showChanges rename',
  'child.draft': 'rename',
  'child.draft.paused': 'rename',
  'child.projectEnabled': 'disableInProject useProjectDefault showChanges rename',
  'child.projectEnabled.paused': 'disableInProject useProjectDefault showChanges rename',
  'child.projectDisabled': 'enableInProject useProjectDefault showChanges rename',
  'child.projectDisabled.paused': 'enableInProject useProjectDefault showChanges rename',
  'hooks': 'enableInProject disableInProject',
  'hooks.paused': 'enableInProject disableInProject showChanges',
  'hooks.draft': '',
  'hooks.draft.paused': '',
  'hooks.projectEnabled': 'disableInProject useProjectDefault',
  'hooks.projectEnabled.paused': 'disableInProject useProjectDefault showChanges',
  'hooks.projectDisabled': 'enableInProject useProjectDefault',
  'hooks.projectDisabled.paused': 'enableInProject useProjectDefault showChanges',
  'script.paused': 'showChanges',
  'skillFile': 'showChanges',
  'skillFile.new': 'showChanges',
  'skillFile.updated': 'showChanges',
  'changes': 'commitAndPush pushToBranch discardLocalChanges',
  'changes.error': '',
  'change': '',
  'conflicts': '',
  'conflict': 'openConflict keepRepositoryVersion keepCopyVersion',
  'repo.managed': 'whatChanged switchBranch openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.otherBranch': 'whatChanged switchBranch mergeDefault openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.otherBranch.pullRequest': 'whatChanged switchBranch mergeDefault openPullRequest openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.projectBranch': 'whatChanged switchBranch useGlobalBranch openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.projectBranch.otherBranch': 'whatChanged switchBranch useGlobalBranch mergeDefault openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.managed.projectBranch.otherBranch.pullRequest': 'whatChanged switchBranch useGlobalBranch mergeDefault openPullRequest openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.local': 'whatChanged openRepo copyInviteLink applyPreset savePreset removePreset removeRepository newPlugin',
  'repo.drafts': 'openRepo newPlugin',
  'missing': 'addProjectRepository',
  'missing.unknown': '',
  'error': '',
  'outsideShareable': 'shareWithTeam',
  'outsideFile': '',
};

function menuOf(contextValue) {
  const menu = require('../package.json').contributes.menus['view/item/context'];
  const offered = menu.filter(({ when }) => {
    const m = /^view == teamPlugins\.(?:plugins|outside) && viewItem (?:=~ \/(.*)\/|== (\S+))$/.exec(when);
    assert.ok(m, `a when expression this test can't read: ${when}`);
    return m[1] !== undefined ? new RegExp(m[1]).test(contextValue) : m[2] === contextValue;
  });
  return [...new Set(offered.map((e) => e.command.replace('teamPlugins.', '')))].sort();
}

test('the right-click menu: Convert to OpenCode on plugins, agents and servers, the rest as before', () => {
  const sorted = (text) => text.split(' ').filter(Boolean).sort();
  for (const [contextValue, commands] of Object.entries(MENU_BEFORE)) {
    const added = contextValue.startsWith('plugin') ? ['convertToOpenCode'] : [];
    assert.deepEqual(menuOf(contextValue), [...sorted(commands), ...added].sort(), contextValue);
    // an agent or a server: the same commands as another item, and the two new ones
    if (/^child(\.|$)/.test(contextValue)) {
      const suffix = contextValue.slice('child'.length);
      assert.deepEqual(menuOf(`child.convertible${suffix}`), [...sorted(commands), 'convertToOpenCode'].sort(), contextValue);
      assert.deepEqual(menuOf(`child.convertible.outdated${suffix}`),
        [...sorted(commands), 'convertToOpenCode', 'markOpenCodeUpToDate'].sort(), contextValue);
    }
  }
});
