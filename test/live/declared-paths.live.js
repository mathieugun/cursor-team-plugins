'use strict';

// A plugin whose plugin.json declares custom skills and rules paths: the view lists only what Cursor reads, flags an
// outside path, registers a partial copy with the selected items, estimates context cost, and syncs copy edits back.

const fs = require('fs');
const path = require('path');
const { commitAll, git, makePlugin, writeFile } = require('../helpers');

const PLUGIN = 'team-test:layout';
const ALPHA = `${PLUGIN}/skills/custom-skills/alpha`;
const BETA = `${PLUGIN}/skills/custom-skills/beta`;
const STYLE = `${PLUGIN}/rules/custom-rules/style.mdc`;

module.exports = {
  timeoutSec: 120,

  setup(ctx) {
    const seed = path.join(ctx.repos, 'seed');
    const bare = path.join(ctx.repos, 'team.git');
    writeFile(
      seed,
      '.cursor-plugin/marketplace.json',
      JSON.stringify({ name: 'team-test', plugins: [{ name: 'layout', source: './layout' }] }),
    );
    makePlugin(seed, 'layout', {
      skills: ['ignored'],
      rules: ['ignored.mdc'],
      extra: {
        '.cursor-plugin/plugin.json': JSON.stringify({
          name: 'layout',
          skills: './custom-skills',
          rules: ['./custom-rules/style.mdc', '../outside.mdc'],
        }),
        'custom-skills/alpha/SKILL.md': '---\ndescription: Alpha skill for declared paths.\n---\n# Alpha\n',
        'custom-skills/beta/SKILL.md': '---\ndescription: Beta skill for declared paths.\n---\n# Beta\n',
        'custom-rules/style.mdc': '---\ndescription: Style rule for declared paths.\n---\nUse clear names.\n',
      },
    });
    git(['init', '-q', '-b', 'main'], seed);
    commitAll(seed, 'Plugin with declared skills and rules paths');
    git(['clone', '-q', '--bare', seed, bare], ctx.repos);
    return {
      settings: {
        'teamPlugins.repositories': [{ url: ctx.url(bare), branch: 'main' }],
        'teamPlugins.enabled': [ALPHA, STYLE],
      },
      data: { bare },
    };
  },

  async run(t) {
    const { hook, assert } = t;

    t.step('wait for layout to be registered as a partial copy');
    const registered = await t.waitFor(() => hook.registrations()[PLUGIN], 'layout registered', 60000);
    await t.idle();

    t.step('the plugin row lists only declared items and shows the outside-path problem');
    const pluginNode = t.find(`plugin:${PLUGIN}`);
    assert.ok(pluginNode, 'plugin row present');
    assert.deepEqual(
      pluginNode.children.map((c) => c.id),
      [`item:${ALPHA}`, `item:${BETA}`, `item:${STYLE}`],
    );
    assert.ok(pluginNode.tooltip.includes('rules path "../outside.mdc" is outside the plugin folder'), pluginNode.tooltip);

    t.step('the partial copy holds only the selected declared items');
    assert.ok(registered.includes(`${path.sep}filtered${path.sep}`), registered);
    assert.ok(fs.existsSync(path.join(registered, 'custom-skills', 'alpha', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(registered, 'custom-rules', 'style.mdc')));
    assert.ok(!fs.existsSync(path.join(registered, 'custom-skills', 'beta')));

    t.step('the view description shows a positive token total');
    await t.waitFor(() => /~\d+ tokens per chat/.test(hook.viewDescription()), 'view description shows token total');
    const match = hook.viewDescription().match(/~(\d+) tokens per chat/);
    assert.ok(match && Number(match[1]) > 0, hook.viewDescription());

    t.step('an edit of the partial copy reaches the clone and appears in Local changes');
    const copyFile = path.join(registered, 'custom-skills', 'alpha', 'SKILL.md');
    const edited = '---\ndescription: Alpha skill edited.\n---\n# Alpha edited\n';
    fs.writeFileSync(copyFile, edited);
    const repoKey = hook.tree().find((n) => n.id.startsWith('repo:')).id.slice('repo:'.length);
    const changes = await t.waitFor(() => t.find(`changes:${repoKey}`), 'the Local changes node');
    assert.ok(
      changes.children.some((c) => c.label.includes('SKILL.md') && `${c.description || ''}`.includes('custom-skills/alpha')),
      JSON.stringify(changes.children.map((c) => ({ label: c.label, description: c.description }))),
    );
    const cloneDir = path.join(path.dirname(path.dirname(path.dirname(registered))), 'repos', repoKey);
    assert.equal(fs.readFileSync(path.join(cloneDir, 'layout', 'custom-skills', 'alpha', 'SKILL.md'), 'utf8'), edited);
    t.noSpinner();
  },
};
