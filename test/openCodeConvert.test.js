'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readCatalog } = require('../lib/catalog');
const oc = require('../lib/openCode');
const { planConversion, applyConversion, markUpToDate, resultText } = require('../lib/openCodeConvert');
const { tmpDir, rmDir, writeFile, git, commitAll } = require('./helpers');

const AGENT = '---\nname: reviewer\ndescription: Reviews a diff.\n---\nReview the diff.\n';
const SERVERS = JSON.stringify({ mcpServers: { lint: { url: 'http://127.0.0.1:9/lint' }, tickets: { url: 'http://127.0.0.1:9/tickets' } } }, null, 2);

// A repository with the plugin `review`: an agent and two servers.
function fixture(t, { agent = AGENT, servers = SERVERS } = {}) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  writeFile(root, 'review/.cursor-plugin/plugin.json', JSON.stringify({ name: 'review' }));
  writeFile(root, 'review/agents/reviewer.md', agent);
  writeFile(root, 'review/mcp.json', servers);
  return repo(root);
}

function repo(root) {
  const full = (rel) => path.join(root, rel);
  const api = {
    root,
    full,
    plugin: (name = 'review') => ({ dir: full(name) }),
    write: (rel, text) => writeFile(root, rel, text),
    read: (rel) => fs.readFileSync(full(rel), 'utf8'),
    has: (rel) => fs.existsSync(full(rel)),
    record: () => JSON.parse(api.read('review/opencode/converted.json')),
    plan: (ids = null, extra = {}) => planConversion({ plugin: api.plugin(), ids, repoDir: root, ...extra }),
    convert: (answers, ids = null) => {
      const plan = api.plan(ids);
      assert.equal(plan.error, undefined);
      return applyConversion(plan, answers);
    },
    mark: (ids) => markUpToDate({ plugin: api.plugin(), ids, repoDir: root }),
    states: () => Object.fromEntries(
      readCatalog(root).plugins[0].children.filter((c) => c.openCode).map((c) => [c.id, c.openCode.state]),
    ),
    // every file of the repository with its content and time
    snapshot: () => {
      const out = {};
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, e.name);
          if (e.name === '.git') {
            continue;
          }
          if (e.isDirectory()) {
            walk(file);
          } else {
            const stat = fs.statSync(file, { bigint: true });
            out[path.relative(root, file)] = `${stat.mtimeNs} ${fs.readFileSync(file, 'utf8')}`;
          }
        }
      };
      walk(root);
      return out;
    },
  };
  return api;
}

const AGENT_ID = 'review/agents/reviewer.md';
const VERSION = 'review/opencode/agents/reviewer.md';
const RECORD = 'review/opencode/converted.json';
const MCP = 'review/opencode/mcp.json';
const names = (list) => list.map((i) => i.name);

test('converting a plugin writes its agent, its servers and the record, and they are Converted', (t) => {
  const r = fixture(t);
  const plan = r.plan();
  assert.deepEqual(plan.items.map((i) => [i.name, i.action]), [['reviewer', 'write'], ['lint', 'write'], ['tickets', 'write']]);
  assert.ok(!r.has('review/opencode'), 'a plan writes nothing');
  const result = applyConversion(plan);
  assert.deepEqual(names(result.written), ['reviewer', 'lint', 'tickets']);
  assert.deepEqual(result.failed, []);
  assert.equal(result.files.length, 3);
  assert.equal(r.read(VERSION), '---\nname: reviewer\ndescription: Reviews a diff.\nmode: subagent\n---\nReview the diff.\n');
  assert.deepEqual(JSON.parse(r.read(MCP)), {
    servers: {
      lint: { type: 'remote', url: 'http://127.0.0.1:9/lint' },
      tickets: { type: 'remote', url: 'http://127.0.0.1:9/tickets' },
    },
  });
  assert.deepEqual(Object.keys(r.record().agents), ['reviewer.md']);
  assert.deepEqual(Object.keys(r.record().servers), ['lint', 'tickets']);
  assert.deepEqual(r.states(), { [AGENT_ID]: 'Converted', 'review/mcp/lint': 'Converted', 'review/mcp/tickets': 'Converted' });
});

test('a second conversion without a change writes nothing', (t) => {
  const r = fixture(t);
  r.convert();
  const before = r.snapshot();
  const result = r.convert();
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.written, []);
  assert.deepEqual(names(result.upToDate), ['reviewer', 'lint', 'tickets']);
  assert.deepEqual(r.snapshot(), before);
  assert.equal(resultText(result, 'managed'), 'Nothing to convert. Left alone: agent reviewer, server lint, server tickets (up to date).');
});

test('only the items asked for are converted', (t) => {
  const r = fixture(t);
  assert.deepEqual(names(r.convert({}, ['review/mcp/tickets']).written), ['tickets']);
  assert.ok(!r.has(VERSION));
  assert.deepEqual(Object.keys(JSON.parse(r.read(MCP)).servers), ['tickets']);
});

test('line endings don\'t make a version outdated or edited', (t) => {
  const r = fixture(t);
  r.convert();
  r.write('review/agents/reviewer.md', AGENT.replace(/\n/g, '\r\n'));
  r.write(VERSION, r.read(VERSION).replace(/\n/g, '\r\n'));
  assert.deepEqual(r.convert().files, []);
  // an unedited version with CRLF of a changed source is replaced without a question
  r.write('review/agents/reviewer.md', AGENT.replace('the diff', 'it'));
  assert.equal(r.plan().items[0].action, 'write');
});

test('a source that changed replaces an unedited version', (t) => {
  const r = fixture(t);
  r.convert();
  r.write('review/agents/reviewer.md', AGENT.replace('Review the diff.', 'Review it all.'));
  r.write('review/mcp.json', SERVERS.replace('9/lint', '9/other'));
  assert.equal(r.states()[AGENT_ID], 'Outdated');
  assert.deepEqual(names(r.convert().written), ['reviewer', 'lint']);
  assert.match(r.read(VERSION), /Review it all\./);
  assert.equal(JSON.parse(r.read(MCP)).servers.lint.url, 'http://127.0.0.1:9/other');
});

test('a hand edit is kept or replaced only on an answer', (t) => {
  const r = fixture(t);
  r.convert();
  const edited = r.read(VERSION).replace('mode: subagent', 'mode: subagent\nsteps: 3');
  r.write(VERSION, edited);
  r.write(MCP, r.read(MCP).replace('9/lint', '9/mine'));
  // nothing to convert: the source is what it was
  assert.deepEqual(r.convert().files, []);

  r.write('review/agents/reviewer.md', AGENT.replace('the diff', 'it'));
  r.write('review/mcp.json', SERVERS.replace('9/lint', '9/new'));
  const plan = r.plan();
  assert.deepEqual(plan.items.map((i) => [i.name, i.action]), [['reviewer', 'handEdit'], ['lint', 'handEdit'], ['tickets', 'upToDate']]);
  const [agent, lint] = plan.items;
  assert.equal(agent.current, edited);
  assert.match(agent.proposed, /Review it\./);
  assert.match(lint.current, /9\/mine/);
  assert.match(lint.proposed, /9\/new/);

  const before = r.snapshot();
  const unanswered = applyConversion(plan);
  assert.deepEqual(names(unanswered.unanswered), ['reviewer', 'lint']);
  assert.deepEqual(r.snapshot(), before, 'an unanswered hand edit changes nothing');

  const kept = r.convert({ keep: [AGENT_ID, 'review/mcp/lint'] });
  assert.deepEqual(names(kept.kept), ['reviewer', 'lint']);
  assert.equal(r.read(VERSION), edited);
  assert.match(r.read(MCP), /9\/mine/);
  assert.equal(r.states()[AGENT_ID], 'Converted');

  // still a hand edit for the next change of the source
  r.write('review/agents/reviewer.md', AGENT.replace('the diff', 'everything'));
  assert.equal(r.plan().items[0].action, 'handEdit');
  const replaced = r.convert({ replace: [AGENT_ID] });
  assert.deepEqual(names(replaced.written), ['reviewer']);
  assert.match(r.read(VERSION), /Review everything\./);
  assert.doesNotMatch(r.read(VERSION), /steps/);
});

test('whole-plugin conversion skips native files, even when identical, and only explicit replacement records them', (t) => {
  const r = fixture(t);
  r.convert();
  fs.rmSync(r.full(RECORD));
  const before = r.snapshot();
  const ids = [AGENT_ID, 'review/mcp/lint'];
  assert.deepEqual(r.plan().items, []);
  assert.deepEqual(r.convert({ replace: ids, removeOrphans: true }).files, []);
  assert.deepEqual(r.mark(ids).files, []);
  assert.deepEqual(r.snapshot(), before);

  const mine = '---\nmode: all\n---\nMine.\n';
  r.write(VERSION, mine);
  assert.deepEqual(r.plan(ids).items.map((i) => [i.action, i.native]), [['handEdit', true], ['handEdit', true]]);
  assert.deepEqual(r.convert({ keep: ids }, ids).files, []);
  assert.equal(r.read(VERSION), mine);
  assert.ok(!r.has(RECORD));
  assert.deepEqual(names(r.convert({ replace: ids }, ids).written), ['reviewer', 'lint']);
  assert.equal(r.states()[AGENT_ID], 'Converted');
  assert.deepEqual(Object.keys(r.record().servers), ['lint']);
  r.write('review/agents/reviewer.md', AGENT.replace('the diff', 'it'));
  r.write(VERSION, 'no frontmatter\n');
  assert.equal(r.plan().items[0].action, 'handEdit');
});

test('a deleted .mdc still owns the .md output when another Cursor file reuses its stem', (t) => {
  const r = fixture(t);
  fs.renameSync(r.full(AGENT_ID), r.full('review/agents/reviewer.mdc'));
  r.convert();
  fs.rmSync(r.full('review/agents/reviewer.mdc'));
  r.write(AGENT_ID, AGENT);
  const before = r.snapshot();
  assert.match(r.plan([AGENT_ID]).failed[0].error, /reviewer\.mdc/);
  assert.deepEqual(names(r.plan().orphans), ['reviewer']);
  r.convert({ replace: [AGENT_ID] });
  assert.deepEqual(r.snapshot(), before);
  r.convert({ removeOrphans: true });
  assert.deepEqual(r.record().agents, {});
  assert.ok(!r.has(VERSION));
});

test('nothing is written when a file changed since the plan', (t) => {
  const r = fixture(t);
  r.convert();
  r.write('review/agents/reviewer.md', AGENT.replace('the diff', 'it'));
  r.write(VERSION, `${r.read(VERSION)}more\n`);
  const changes = {
    source: () => r.write('review/agents/reviewer.md', AGENT),
    version: () => r.write(VERSION, `${r.read(VERSION)}again\n`),
    record: () => r.write(RECORD, r.read(RECORD).replace('"written": "', '"written": "x')),
    servers: () => r.write(MCP, `// note\n${r.read(MCP)}`),
    'a new server': () => r.write('review/mcp.json', SERVERS.replace('"lint"', '"other": { "command": "x" }, "lint"')),
  };
  for (const [what, change] of Object.entries(changes)) {
    const plan = r.plan();
    change();
    const before = r.snapshot();
    const result = applyConversion(plan, { replace: [AGENT_ID] });
    assert.match(result.error || '', /changed in the meantime/, what);
    assert.deepEqual(r.snapshot(), before, what);
  }
});

test('a write that fails puts every file back', (t) => {
  const r = fixture(t);
  r.write(MCP, '// mine\n{ "servers": {} }\n');
  const before = r.snapshot();
  const { renameSync } = fs;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(String(to)) === 'converted.json') {
      throw Object.assign(new Error('EIO: no'), { code: 'EIO' });
    }
    return renameSync(from, to);
  });
  const result = r.convert();
  assert.match(result.error, /nothing was written: EIO/);
  const after = r.snapshot();
  assert.deepEqual(Object.keys(after), Object.keys(before));
  assert.equal(r.read(MCP), '// mine\n{ "servers": {} }\n');
  assert.ok(!r.has('review/opencode/agents'), 'a folder made for a file is removed');
});

test('two agents that give the same file: an error naming both, neither written', (t) => {
  const r = fixture(t);
  r.write('review/agents/a.md', AGENT);
  r.write('review/agents/a.mdc', AGENT);
  const result = r.convert();
  assert.deepEqual(names(result.written), ['reviewer', 'lint', 'tickets']);
  assert.deepEqual(result.failed.map((f) => f.error), [
    'agents/a.md and agents/a.mdc would have the same OpenCode version',
    'agents/a.md and agents/a.mdc would have the same OpenCode version',
  ]);
  assert.ok(!r.has('review/opencode/agents/a.md'));
  assert.match(r.convert({}, ['review/agents/a.mdc']).failed[0].error, /agents\/a\.md and agents\/a\.mdc/);
});

test('a readonly agent gets permissions, its model is named, one that can\'t be read fails', (t) => {
  const r = fixture(t, { agent: '---\nname: reviewer\nmodel: fast-1\nreadonly: true\n---\nLook.\n' });
  r.write('review/agents/sub/bad.md', '---\nreadonly: yes\n---\nLook.\n');
  const result = r.convert();
  assert.deepEqual(oc.parseAgent(r.read(VERSION)).agent.permissions, oc.READONLY.map((p) => ({ ...p })));
  assert.deepEqual(result.lost.map((l) => [l.name, l.lost]), [['reviewer', ['model: fast-1']]]);
  assert.deepEqual(result.failed.map((f) => [f.name, f.error]), [['sub/bad', '"readonly" must be true or false, on the same line']]);
  const text = resultText(result, 'local');
  assert.match(text, /Not converted: agent sub\/bad: "readonly" must be true or false, on the same line\./);
  assert.match(text, /No equivalent in OpenCode: agent reviewer: model: fast-1\./);
  assert.match(text, /your own git tools\.$/);
});

test('an agent in a folder keeps its path, with .md, and takes the name of its file', (t) => {
  const r = fixture(t);
  r.write('review/agents/sub/deep.mdc', 'Dig.\n');
  r.convert();
  assert.match(r.read('review/opencode/agents/sub/deep.md'), /^---\nname: deep\nmode: subagent\n---\nDig\.\n$/);
  assert.ok(r.record().agents['sub/deep.mdc']);
});

test('variables stay variables, and no message shows a value of a server', (t) => {
  const r = fixture(t, {
    servers: JSON.stringify({
      mcpServers: {
        db: { command: 'db', env: { TOKEN: '${env:TOKEN}', PASSWORD: 'hunter2' }, envFile: '.env-hunter2' },
        bad: { command: 'x', args: 'hunter2' },
      },
    }),
  });
  const result = r.convert();
  assert.deepEqual(JSON.parse(r.read(MCP)).servers.db.environment, { TOKEN: '${env:TOKEN}', PASSWORD: 'hunter2' });
  assert.deepEqual(result.lost.map((l) => l.lost), [['envFile']]);
  assert.deepEqual(names(result.failed), ['bad']);
  assert.doesNotMatch(resultText(result, 'managed') + JSON.stringify([result.lost, result.failed]), /hunter2/);
});

test('.mcp.json wins over mcp.json', (t) => {
  const r = fixture(t);
  r.write('review/.mcp.json', JSON.stringify({ mcpServers: { lint: { command: 'first' } } }));
  r.convert();
  assert.deepEqual(JSON.parse(r.read(MCP)).servers.lint, { type: 'local', command: ['first'] });
  assert.equal(r.states()['review/mcp/lint'], 'Converted');
});

test('opencode/mcp.json keeps its comments and layout', (t) => {
  const r = fixture(t);
  r.write(MCP, '// ours\r\n{\r\n  "servers": {\r\n    // kept\r\n    "tickets": { "type": "remote", "url": "http://127.0.0.1:9/tickets" }\r\n  }\r\n}\r\n');
  r.convert();
  assert.equal(r.read(MCP), '// ours\r\n{\r\n  "servers": {\r\n    // kept\r\n    "tickets": { "type": "remote", "url": "http://127.0.0.1:9/tickets" },\r\n'
    + '    "lint": {\r\n      "type": "remote",\r\n      "url": "http://127.0.0.1:9/lint"\r\n    }\r\n  }\r\n}\r\n');
});

test('a file of the folder that can\'t be used: said without quoting it, and left as it is', (t) => {
  const r = fixture(t);
  r.write(MCP, '{ "password": hunter2 ');
  const result = r.convert();
  assert.deepEqual(names(result.written), ['reviewer']);
  assert.deepEqual(names(result.failed), ['lint', 'tickets']);
  assert.equal(r.read(MCP), '{ "password": hunter2 ');
  assert.doesNotMatch(resultText(result, 'managed'), /hunter2/);

  r.write(RECORD, '{ hunter2');
  const before = r.snapshot();
  const plan = r.plan();
  assert.match(plan.error, /converted\.json can't be used: it is not valid JSON/);
  assert.doesNotMatch(plan.error, /hunter2/);
  assert.match(r.mark([AGENT_ID]).error, /converted\.json can't be used/);
  assert.deepEqual(r.snapshot(), before);
});

test('orphans are listed for a whole plugin and deleted only when asked', (t) => {
  const r = fixture(t);
  r.write('review/agents/gone.mdc', AGENT);
  r.convert();
  fs.rmSync(r.full('review/agents/gone.mdc'));
  r.write('review/mcp.json', JSON.stringify({ mcpServers: { lint: { url: 'http://127.0.0.1:9/lint' } } }));
  assert.deepEqual(r.plan([AGENT_ID]).orphans, []);
  const plan = r.plan();
  assert.deepEqual(plan.orphans.map((o) => [o.kind, o.name]), [['agent', 'gone'], ['mcp', 'tickets']]);
  const before = r.snapshot();
  const left = applyConversion(plan);
  assert.deepEqual(names(left.orphansLeft), ['gone', 'tickets']);
  assert.deepEqual(r.snapshot(), before);
  const result = r.convert({ removeOrphans: true });
  assert.deepEqual(names(result.removed), ['gone', 'tickets']);
  assert.ok(!r.has('review/opencode/agents/gone.md'));
  assert.deepEqual(Object.keys(JSON.parse(r.read(MCP)).servers), ['lint']);
  assert.deepEqual(Object.keys(r.record().agents), ['reviewer.md']);
  assert.deepEqual(Object.keys(r.record().servers), ['lint']);
});

test('a Cursor mcp.json that can\'t be read makes no orphan of its servers', (t) => {
  const r = fixture(t);
  r.convert();
  r.write('review/mcp.json', '{ broken');
  assert.deepEqual(r.plan().orphans, []);
});

test('mark as up to date records the source and nothing else', (t) => {
  const r = fixture(t);
  r.convert();
  const written = r.record().agents['reviewer.md'].written;
  r.write('review/agents/reviewer.md', AGENT.replace('the diff', 'it'));
  const carried = r.read(VERSION).replace('the diff', 'it, by hand');
  r.write(VERSION, carried);
  const result = r.mark([AGENT_ID, 'review/mcp/lint']);
  assert.deepEqual([names(result.marked), names(result.upToDate), result.files], [['reviewer'], ['lint'], [r.full(RECORD)]]);
  assert.equal(r.read(VERSION), carried);
  assert.equal(r.record().agents['reviewer.md'].written, written);
  assert.equal(r.states()[AGENT_ID], 'Converted');
  assert.deepEqual(r.mark([AGENT_ID]).files, []);
  r.write(VERSION, 'broken');
  assert.match(r.mark([AGENT_ID]).failed[0].error, /invalid/);
  fs.rmSync(r.full(VERSION));
  assert.match(r.mark([AGENT_ID]).failed[0].error, /no OpenCode version/);
});

test('a linked opencode/ or output file stops everything, its target untouched', (t) => {
  if (process.platform === 'win32') {
    t.skip('a file link needs a privilege on Windows');
    return;
  }
  const outside = tmpDir();
  t.after(() => rmDir(outside));
  writeFile(outside, 'target', 'untouched');
  writeFile(outside, 'folder/mcp.json', '{ "servers": {} }');
  for (const [linked, target] of [
    ['review/opencode', 'folder'],
    ['review/opencode/agents', 'folder'],
    [VERSION, 'target'],
    [MCP, 'target'],
    [RECORD, 'target'],
    [VERSION, 'nowhere'], // a link to nothing
  ]) {
    const r = fixture(t);
    const link = () => {
      fs.mkdirSync(path.dirname(r.full(linked)), { recursive: true });
      fs.symlinkSync(path.join(outside, target), r.full(linked));
    };
    const before = repo(outside).snapshot();
    // there at the plan
    link();
    assert.match(r.plan().error || '', /symbolic link/, `plan ${linked}`);
    assert.match(r.mark([AGENT_ID]).error || '', /symbolic link/, `mark ${linked}`);
    // or made after it: applying checks again
    fs.rmSync(r.full(linked));
    fs.rmSync(r.full('review/opencode'), { recursive: true, force: true });
    const plan = r.plan();
    link();
    assert.match(applyConversion(plan).error || '', /symbolic link/, `apply ${linked}`);
    assert.deepEqual(repo(outside).snapshot(), before, linked);
    assert.ok(!r.has(RECORD) || linked === RECORD, `${linked}: nothing else written`);
  }
});

test('a plugin that declares its agents and servers has none to convert', (t) => {
  const r = fixture(t);
  r.write('review/.cursor-plugin/plugin.json', JSON.stringify({ name: 'review', agents: './agents', mcpServers: './mcp.json' }));
  const result = r.convert();
  assert.deepEqual(result.files, []);
  assert.match(resultText(result, 'drafts'), /agents: plugin\.json sets their paths.*mcpServers: plugin\.json sets their paths/);
});

test('a conversion in a clone commits and stages nothing', (t) => {
  const r = fixture(t);
  git(['init', '-q', '-b', 'main'], r.root);
  commitAll(r.root, 'start');
  const head = git(['rev-parse', 'HEAD'], r.root);
  r.convert();
  assert.equal(git(['rev-parse', 'HEAD'], r.root), head);
  assert.equal(git(['diff', '--cached', '--name-only'], r.root), '');
  assert.match(git(['status', '--porcelain', '-uall'], r.root), /\?\? review\/opencode\/agents\/reviewer\.md/);
});

test('a link in another plugin of the repository stops a conversion', (t) => {
  if (process.platform === 'win32') {
    t.skip('needs links');
    return;
  }
  const f = fixture(t);
  f.write('docs/.cursor-plugin/plugin.json', JSON.stringify({ name: 'docs' }));
  const plan = f.plan();
  assert.equal(plan.error, undefined);
  fs.symlinkSync('missing', f.full('docs/link'));
  assert.match(applyConversion(plan).error, /docs\/link is a symbolic link/);
  assert.match(f.plan().error, /docs\/link is a symbolic link/);
  assert.match(f.mark([AGENT_ID]).error, /docs\/link is a symbolic link/);
  assert.equal(f.has('review/opencode'), false);
});

test('a setting without an equivalent is named also when it changes nothing in the version', (t) => {
  const f = fixture(t);
  f.convert();
  f.write('review/agents/reviewer.md', AGENT.replace('---\nReview', 'model: fast\n---\nReview'));
  f.write('review/mcp.json', SERVERS.replace('9/lint"', '9/lint", "auth": { "x": "secret" }'));
  const text = resultText(f.convert(), 'local');
  assert.match(text, /No equivalent in OpenCode: agent reviewer: model: fast; server lint: auth\./);
  assert.doesNotMatch(text, /secret/);
  assert.doesNotMatch(resultText(f.convert(), 'local'), /No equivalent/);
});

test('a setting without an equivalent is named also when the edited version is kept', (t) => {
  const f = fixture(t);
  f.convert();
  f.write(VERSION, `${f.read(VERSION)}Mine.\n`);
  f.write('review/agents/reviewer.md', AGENT.replace('---\nReview', 'model: fast\n---\nReview'));
  const text = resultText(f.convert({ keep: [AGENT_ID] }), 'local');
  assert.match(text, /No equivalent in OpenCode: agent reviewer: model: fast/);
});

test('a version whose name some disk takes for the agent\'s is refused by the state and by a conversion', (t) => {
  const f = fixture(t);
  f.convert();
  const other = VERSION.replace('reviewer.md', 'Reviewer.MD');
  fs.renameSync(f.full(VERSION), f.full(other));
  const before = f.read(other);
  assert.equal(f.states()[AGENT_ID], 'Invalid');
  f.write('review/agents/reviewer.md', AGENT.replace('Review the diff', 'Review it all'));
  assert.match(f.plan().failed[0].reason ?? f.plan().failed[0].error, /must be exactly/);
  f.convert();
  assert.deepEqual([fs.readdirSync(path.dirname(f.full(VERSION))), f.read(other)], [['Reviewer.MD'], before]);
});

test('an agent that can\'t be converted doesn\'t stop the others', (t) => {
  const f = fixture(t);
  f.write('review/agents/odd.md', '---\n"custom[": value\n---\nx\n');
  const plan = f.plan();
  assert.deepEqual([names(plan.failed), names(plan.items)], [['odd'], ['reviewer', 'lint', 'tickets']]);
});

test('an executable version is refused by a conversion and by Mark as up to date', (t) => {
  if (process.platform === 'win32') {
    t.skip('its disk has no executable bit');
    return;
  }
  const f = fixture(t);
  f.convert();
  fs.chmodSync(f.full(VERSION), 0o755);
  const before = [f.read(VERSION), f.record()];
  const refused = /opencode\/agents\/reviewer\.md must not be executable/;
  assert.equal(f.states()[AGENT_ID], 'Invalid');
  for (const source of [AGENT, AGENT.replace('Review the diff', 'Review it all')]) {
    f.write('review/agents/reviewer.md', source);
    const plan = f.plan();
    assert.match(plan.failed[0].error, refused);
    assert.ok(!plan.items.some((i) => i.id === AGENT_ID));
    const marked = markUpToDate({ plugin: { dir: f.full('review') }, repoDir: f.root });
    assert.match(marked.failed[0].error, refused);
    assert.ok(!marked.marked.some((i) => i.id === AGENT_ID));
    f.convert();
  }
  assert.deepEqual([f.read(VERSION), f.record()], before);
});
