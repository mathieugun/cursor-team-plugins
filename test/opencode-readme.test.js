'use strict';

// The examples of opencode/README.md against the code, and its links as npm shows them: alone, without the repository.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const { planConversion, applyConversion } = require('../lib/openCodeConvert');
const repos = require('../lib/repos');
const { readConfig } = require('../opencode/config');
const { tmpDir, rmDir, writeFile } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const read = (...rel) => fs.readFileSync(path.join(ROOT, ...rel), 'utf8').replace(/\r\n/g, '\n');
const README = read('opencode', 'README.md');

// The text of the section `## name`, or of `### name`.
function section(name) {
  const [, , rest] = new RegExp(`^(##+) ${name}\\n([\\s\\S]*)`, 'm').exec(README) || assert.fail(`no section ${name}`);
  return rest.split(/^##+ /m)[0];
}
const blocks = (text, language) => [...text.matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'))].map((m) => m[1]);

test('the configuration example is accepted, and both of its repositories are followed', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const [example] = blocks(section('Configuration'), 'json');
  writeFile(dir, 'team-plugins.json', example);
  const { ok, error, config, parsedRepositories } = readConfig(path.join(dir, 'team-plugins.json'));
  assert.ok(ok, error);
  assert.deepEqual(config, { localRepositories: [], ...JSON.parse(example) }, 'nothing is dropped or changed');
  assert.deepEqual(
    [...new Set(parsedRepositories.map((r) => repos.normalizeUrl(r.url)))],
    ['github.com/acme/team-plugins', 'github.com/acme/data-plugins'],
  );
});

test('the example of a local clone is accepted', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const [example] = blocks(section('Local clones'), 'json');
  writeFile(dir, 'team-plugins.json', example);
  const { ok, error, config } = readConfig(path.join(dir, 'team-plugins.json'));
  assert.ok(ok, error);
  assert.deepEqual(config.localRepositories, JSON.parse(example).localRepositories);
});

test('both conversion examples are what the converter writes, and the example IDs are those of the items', (t) => {
  const dir = tmpDir();
  t.after(() => rmDir(dir));
  const text = section('Converting an agent and a server');
  const [agent, convertedAgent] = blocks(text, 'markdown');
  const [servers, convertedServers] = blocks(text, 'json');
  writeFile(dir, '.cursor-plugin/marketplace.json', JSON.stringify({ name: 'acme', plugins: [{ name: 'review', source: './review' }] }));
  writeFile(dir, 'review/agents/security/auditor.mdc', agent);
  writeFile(dir, 'review/mcp.json', servers);
  const [plugin] = readCatalog(dir).plugins;
  for (const { id } of plugin.children) {
    assert.ok(section('Configuration').includes(`acme:${id}`), id);
  }
  const result = applyConversion(planConversion({ plugin, repoDir: dir }));
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.lost.map((l) => l.lost), [['model: claude-4-sonnet']]);
  const written = Object.fromEntries(result.files.map((file) => [path.relative(dir, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]));
  assert.deepEqual(Object.keys(written).sort(), [
    'review/opencode/agents/security/auditor.md', 'review/opencode/converted.json', 'review/opencode/mcp.json',
  ]);
  assert.equal(written['review/opencode/agents/security/auditor.md'], convertedAgent);
  assert.equal(written['review/opencode/mcp.json'], convertedServers);
  for (const file of Object.keys(written)) {
    assert.ok(text.includes(`\`${file}\``), `${file} is named`);
  }
});

test('every link works outside the repository, and every anchor is a heading', () => {
  const prose = README.replace(/^ *```[\s\S]*?^ *```$/gm, '');
  const anchors = new Set([...prose.matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replace(/ /g, '-')));
  const links = [...prose.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length > 10);
  for (const link of links) {
    assert.ok(link.startsWith('#') ? anchors.has(link.slice(1)) : /^https:\/\//.test(link), link);
  }
  const guide = 'https://github.com/mathieugun/cursor-team-plugins/blob/main/opencode/README.md';
  assert.equal(JSON.parse(read('opencode', 'package.json')).homepage, guide);
  const toGuide = [...read('README.md').matchAll(/\]\(([^)]*opencode\/README\.md[^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(toGuide, [guide, guide], 'the packaged Cursor extension shows its README alone too');
});

test('the texts and buttons that the guide names are in the code', () => {
  const code = ['opencode/gui/tree.js', 'opencode/gui/init.js', 'opencode/manager.js', 'lib/treeModel.js'].map((file) => read(...file.split('/'))).join('\n');
  for (const text of [
    'not published yet', 'script to accept', 'name already used', 'refused by OpenCode', 'not loaded in this project', 'waiting to switch',
    'replaced by your local clone', 'updates paused: conflict', 'Update available', 'Update now', 'Sync now',
    'Show changes', 'Accept', 'Add repository', 'Add local clone', 'Open as panel',
  ]) {
    assert.ok(README.includes(text), `the guide names "${text}"`);
    assert.ok(code.includes(text), `"${text}" is in the code`);
  }
  assert.ok(!README.includes('listed twice'), 'OpenCode gives a repository that is listed twice no second row');
});
