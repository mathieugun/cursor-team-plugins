'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const pausing = require('../lib/pausing');
const repos = require('../lib/repos');
const configLib = require('../opencode/config');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const snapshotsLib = require('../opencode/snapshots');
const opencodePlugin = require('../opencode/index');
const { makeTestRepo } = require('../scripts/make-test-repo');
const { tmpDir, rmDir, writeFile, git } = require('./helpers');

function commitAs(dir, name, email, msg) {
  git(['add', '-A'], dir);
  const r = spawnSync('git', ['-c', `user.name=${name}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', 'commit', '-m', msg], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    throw new Error(`git commit failed: ${r.stderr}`);
  }
}

// The folder of a plugin in the current snapshot of its repository.
function pluginDirOf(mgr, key, plugin) {
  const id = resolvedLib.readResolved(mgr.paths.resolvedFile).snapshots[key];
  return path.join(mgr.paths.snapshotsDir, key, id, snapshotsLib.pluginFolder(plugin));
}

// Git for Windows checks text files out with CRLF, and a snapshot has the bytes of the clone.
const readLf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

test('manager end-to-end: add, script-only baseline, selection, pause, diff, accept, invalid config, remove, CLI load', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);
  // Add an initial script to review/scripts/check.sh so baseline captures it.
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v1\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'add initial script');
  git(['push', '-q', 'origin', 'main'], workClone);

  const cfgFile = path.join(root, 'cfg', 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const events = [];
  const mgr = managerLib.createManager({
    configFile: cfgFile,
    dataDir,
    env: { GIT_AUTHOR_NAME: 'Me', GIT_AUTHOR_EMAIL: 'me@example.com' },
    home: path.join(root, 'home'),
    onStateChanged: (gen) => events.push(gen),
  });

  // 1. Add repository (using bare local path) and verify baseline accepts scripts ONLY (never MCP).
  const added = await mgr.addRepository({ url: bareRepo });
  assert.ok(added.key);
  assert.ok(added.generation >= 1);

  const recFile = pausing.recordFile(dataDir, repos.normalizeUrl(bareRepo));
  const rec = pausing.readRecord(recFile);
  assert.ok(rec);
  const acceptedKeys = Object.keys(rec.accepted);
  assert.ok(acceptedKeys.some((k) => k.startsWith('script:')), 'script should be baselined');
  assert.ok(!acceptedKeys.some((k) => k.startsWith('server:')), 'MCP servers must NOT be baselined in Request 70');

  // 2. Ticking individual supported items must NOT auto-promote to whole-plugin <repo>:<plugin>.
  const initialState = await mgr.getState({ projectDir: path.join(root, 'proj') });
  const reviewPlugin = initialState.plugins.find((p) => p.name === 'review');
  assert.ok(reviewPlugin);
  assert.ok(reviewPlugin.unsupported.some((u) => u.kind === 'mcp'), 'MCP should be listed under unsupported');
  const agentRow = reviewPlugin.unsupported.find((u) => u.kind === 'agent');
  assert.equal(agentRow.name, 'reviewer');
  assert.equal(agentRow.state, 'Not converted');
  assert.ok(agentRow.reason);
  assert.ok(!reviewPlugin.items.some((i) => i.kind === 'agent'));

  for (const item of reviewPlugin.items) {
    await mgr.toggleItem({ id: item.id, checked: true });
  }
  const cfgAfterIndividual = configLib.readConfig(cfgFile).config;
  assert.ok(!cfgAfterIndividual.enabled.includes(reviewPlugin.id), 'must not auto-promote to whole plugin');
  for (const item of reviewPlugin.items) {
    assert.ok(cfgAfterIndividual.enabled.includes(item.id));
  }

  // 3. Push a text edit + a script edit + a new script by another author.
  writeFile(workClone, 'review/skills/code-review/SKILL.md', '---\nname: code-review\ndescription: Updated review.\n---\nUPDATED BODY v2\n');
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v2-unaccepted\n');
  writeFile(workClone, 'review/scripts/new-tool.sh', '#!/bin/sh\necho new-unaccepted\n');
  commitAs(workClone, 'Bob', 'bob@example.com', 'text and script changes');
  git(['push', '-q', 'origin', 'main'], workClone);

  await mgr.syncNow();
  const afterSync = await mgr.getState({ projectDir: path.join(root, 'proj') });
  assert.equal(afterSync.pausedScripts.length, 2);

  const changedPaused = afterSync.pausedScripts.find((s) => s.rel === 'scripts/check.sh');
  const addedPaused = afterSync.pausedScripts.find((s) => s.rel === 'scripts/new-tool.sh');
  assert.equal(changedPaused.reason, 'changed');
  assert.equal(addedPaused.reason, 'added');

  // Verify copy updated text live, kept OLD script, and omitted ADDED script.
  const manifest = resolvedLib.readResolved(mgr.paths.resolvedFile);
  const codeReviewEntry = manifest.items.find((i) => i.openCodeName === 'code-review');
  assert.ok(codeReviewEntry);
  const oldDir = path.resolve(path.dirname(codeReviewEntry.file), '..', '..');
  assert.equal(oldDir, pluginDirOf(mgr, added.key, 'review'));
  assert.match(fs.readFileSync(codeReviewEntry.file, 'utf8'), /UPDATED BODY v2/);
  assert.equal(fs.readFileSync(path.join(oldDir, 'scripts/check.sh'), 'utf8'), '#!/bin/sh\necho v1\n');
  assert.equal(fs.existsSync(path.join(oldDir, 'scripts/new-tool.sh')), false);

  // 4. Ticking a parent plugin while scripts are paused must NOT accept paused scripts.
  await mgr.toggleItem({ id: reviewPlugin.id, checked: true });
  const afterPluginTick = await mgr.getState({ projectDir: path.join(root, 'proj') });
  assert.equal(afterPluginTick.pausedScripts.length, 2);

  // 5. Inspect diffs via getDiff.
  const changedDiff = await mgr.getDiff({ id: changedPaused.id });
  assert.equal(changedDiff.before, '#!/bin/sh\necho v1\n');
  assert.equal(changedDiff.after, '#!/bin/sh\necho v2-unaccepted\n');
  assert.equal(changedDiff.status, 'modified');

  const addedDiff = await mgr.getDiff({ id: addedPaused.id });
  assert.equal(addedDiff.before, '');
  assert.equal(addedDiff.after, '#!/bin/sh\necho new-unaccepted\n');
  assert.equal(addedDiff.status, 'added');

  // 6. Accept only changed script; added script stays paused & omitted.
  await mgr.acceptPaused({ ids: [changedPaused.id] });
  const afterAccept = await mgr.getState({ projectDir: path.join(root, 'proj') });
  assert.equal(afterAccept.pausedScripts.length, 1);
  assert.equal(afterAccept.pausedScripts[0].rel, 'scripts/new-tool.sh');
  const newDir = pluginDirOf(mgr, added.key, 'review');
  assert.equal(fs.readFileSync(path.join(oldDir, 'scripts/check.sh'), 'utf8'), '#!/bin/sh\necho v1\n');
  assert.equal(readLf(path.join(newDir, 'scripts/check.sh')), '#!/bin/sh\necho v2-unaccepted\n');
  assert.equal(fs.existsSync(path.join(newDir, 'scripts/new-tool.sh')), false);

  // 7. Verify CLI read-only load path via opencode/index.js setup().
  const addedSkills = [];
  const addedCommands = [];
  let agentTransforms = 0;
  const promptCalls = [];
  const pluginHandle = await opencodePlugin.setup(
    {
      location: { directory: path.join(root, 'proj') },
      command: { list: async () => [], transform: (fn) => fn({ add: (c) => addedCommands.push(c) }), reload: async () => {} },
      skill: { transform: (fn) => fn({ list: () => [], add: (s) => addedSkills.push(s) }), reload: async () => {} },
      agent: {
        transform: () => {
          agentTransforms++;
        },
        reload: async () => {},
      },
      session: {
        prompt: async (args) => promptCalls.push(args),
      },
    },
    { configFile: cfgFile, dataDir, home: path.join(root, 'home') },
  );
  assert.ok(addedSkills.some((s) => s.name === 'code-review' && s.content.includes('UPDATED BODY v2')));
  assert.ok(addedCommands.some((c) => c.name === 'review-pr'));
  assert.equal(agentTransforms, 0, 'no agent is registered, even with its whole plugin on');

  // Command execute submits expanded text via ctx.session.prompt.
  const cmd = addedCommands.find((c) => c.name === 'review-pr');
  await cmd.execute({ sessionID: 's1', prompt: { text: '/review-pr 99' }, delivery: 'user' });
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0].sessionID, 's1');
  assert.ok(promptCalls[0].text.includes('99'));

  assert.equal(typeof pluginHandle.reload, 'function');

  // 8. Invalid team-plugins.json keeps resolved.json active and blocks mutating actions.
  const goodConfig = fs.readFileSync(cfgFile, 'utf8');
  const genBeforeInvalid = resolvedLib.readResolved(mgr.paths.resolvedFile).generation;
  fs.writeFileSync(cfgFile, '{ bad json', 'utf8');

  const invalidState = await mgr.getState();
  assert.ok(invalidState.configError);
  assert.equal(invalidState.generation, genBeforeInvalid);
  await assert.rejects(() => mgr.addRepository({ url: 'https://example.com/other.git' }), (e) => e.code === 'config_invalid');
  await assert.rejects(() => mgr.removeRepository({ key: added.key }), (e) => e.code === 'config_invalid');
  await assert.rejects(() => mgr.toggleItem({ id: reviewPlugin.id, checked: false }), (e) => e.code === 'config_invalid');
  assert.equal(resolvedLib.readResolved(mgr.paths.resolvedFile).generation, genBeforeInvalid);

  // Restore config, then remove repository -> deletes clone & every snapshot, keeps enabled/excluded IDs.
  fs.writeFileSync(cfgFile, goodConfig, 'utf8');
  const removed = await mgr.removeRepository({ key: added.key });
  assert.equal(removed.removed, true);
  assert.equal(fs.existsSync(path.join(mgr.paths.reposDir, added.key)), false);
  assert.deepEqual(fs.readdirSync(mgr.paths.snapshotsDir), []);
  const afterRemoveCfg = configLib.readConfig(cfgFile).config;
  assert.equal(afterRemoveCfg.repositories.length, 0);
  assert.ok(afterRemoveCfg.enabled.length > 0, 'enabled IDs must be preserved on remove');
  assert.ok(events.length > 0);
});

test('addRepository redacts URL credentials and rejects duplicates/invalid URLs', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });

  await assert.rejects(() => mgr.addRepository({ url: 'relative/path' }), (e) => e.code === 'validation');
  await assert.rejects(() => mgr.addRepository({ url: '-bad' }), (e) => e.code === 'validation');

  const added = await mgr.addRepository({ url: 'https://user:SUPER_SECRET_TOKEN@127.0.0.1:1/org/team.git' });
  assert.ok(added.key);
  const state = await mgr.getState();
  const serialized = JSON.stringify(state);
  assert.ok(!serialized.includes('SUPER_SECRET_TOKEN'), 'credentials must be redacted everywhere in state');

  await assert.rejects(
    () => mgr.addRepository({ url: 'https://127.0.0.1:1/org/team.git' }),
    (e) => e.code === 'validation',
  );
});

test('rpc definition exposes Standard Schema input/output/errors/events and throws rpcCtx.error', async () => {
  const rpcLib = require('../opencode/rpc');
  const def = rpcLib.RPC_DEFINITION;
  assert.equal(def.id, 'team-plugins');
  assert.ok(def.events.stateChanged && def.events.stateChanged.schema && '~standard' in def.events.stateChanged.schema);
  for (const [name, method] of Object.entries(def.methods)) {
    assert.ok(method.input && '~standard' in method.input, `${name}.input must be Standard Schema`);
    assert.ok(method.output && '~standard' in method.output, `${name}.output must be Standard Schema`);
    assert.ok(method.errors && !Array.isArray(method.errors), `${name}.errors must be an object map`);
    for (const type of rpcLib.ERROR_TYPES) {
      assert.ok(Object.hasOwn(method.errors, type) && '~standard' in method.errors[type], `${name}.errors.${type}`);
    }
  }
  const handlers = rpcLib.createRpcHandlers({
    getManager: () => ({
      addRepository: async () => {
        const err = new Error('bad https://u:SECRET@host/repo.git');
        err.code = 'validation';
        throw err;
      },
    }),
    reload: async () => ({ reloaded: false, generation: 0 }),
    getContextInfo: () => ({}),
  });
  const fakeErr = (type, message) => Object.assign(new Error(message), { type });
  await assert.rejects(
    () => handlers.addRepository({ url: '' }, { error: fakeErr }),
    (err) => err.type === 'validation' && !err.message.includes('SECRET'),
  );
});

test('opencode/index fans out reload across sibling project instances sharing dataDir', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const remote = makeTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const managedDir = path.join(root, 'managed');
  fs.mkdirSync(home, { recursive: true });

  const makeMockCtx = (dir) => {
    const events = [];
    const reloads = { skill: 0, command: 0 };
    let rpcHandlers = null;
    const ctx = {
      location: { directory: dir },
      skill: { transform: () => {}, reload: async () => { reloads.skill++; } },
      command: { list: async () => [], transform: () => {}, reload: async () => { reloads.command++; } },
      session: { hook: () => {} },
      rpc: {
        register: async (_def, handlers) => { // a Promise, as in OpenCode
          rpcHandlers = handlers;
          return { dispose: () => {}, events: { emit: (name, payload) => events.push({ name, payload }) } };
        },
      },
    };
    return { ctx, reloads, events, getHandlers: () => rpcHandlers };
  };

  const instA = makeMockCtx(path.join(root, 'proj-a'));
  const instB = makeMockCtx(path.join(root, 'proj-b'));
  const handleA = await opencodePlugin.setup(instA.ctx, { configFile: cfgFile, dataDir, home, managedDir });
  const handleB = await opencodePlugin.setup(instB.ctx, { configFile: cfgFile, dataDir, home, managedDir });
  t.after(() => {
    handleA.dispose();
    handleB.dispose();
  });

  // Trigger mutation on instance A -> instance B must also reload its skill/command transforms.
  await instA.getHandlers().addRepository({ url: remote }, {});
  assert.ok(instA.reloads.command >= 1);
  assert.ok(instB.reloads.command >= 1, 'sibling project instance must reload commands without /reload');
  assert.ok(instB.reloads.skill >= 1, 'sibling project instance must reload skills without /reload');

  // A sync that brings nothing reloads nobody; one that changes a skill's text reloads both.
  const [added] = (await instA.getHandlers().getState({}, {})).repositories;
  const review = (await instA.getHandlers().getState({}, {})).plugins.find((p) => p.name === 'review');
  await instA.getHandlers().toggleItem({ id: review.id, checked: true }, {});
  const before = [instA.reloads.skill, instB.reloads.skill];
  const eventsBefore = instA.events.length;
  const { generation } = await instA.getHandlers().syncNow({}, {});
  assert.deepEqual([instA.reloads.skill, instB.reloads.skill], before);
  assert.equal((await instB.getHandlers().reload({}, {})).reloaded, false);
  assert.equal(instA.events.length, eventsBefore + 1, 'the settings page still hears about the sync');

  const work = path.join(root, 'work');
  git(['clone', '-q', remote, work], root);
  writeFile(work, 'review/skills/code-review/reference.md', 'a supporting file\n');
  commitAs(work, 'Alice', 'alice@example.com', 'add a supporting file');
  git(['push', '-q', 'origin', 'main'], work);
  const synced = await instA.getHandlers().syncNow({ repoKeys: [added.key] }, {});
  assert.equal(synced.generation, generation + 1);
  assert.deepEqual([instA.reloads.skill, instB.reloads.skill], before.map((n) => n + 1));
});

test('an invalid team-plugins.json is followed until it is fixed, then synced at once', async (t) => {
  const root = tmpDir();
  const remote = makeTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  fs.writeFileSync(cfgFile, '{ "repositories": [');
  const events = [];
  let handlers = null;
  const ctx = {
    location: { directory: root },
    rpc: {
      register: async (_def, h) => {
        handlers = h;
        return { dispose: () => {}, events: { emit: async (name) => events.push(name) } };
      },
    },
  };
  const handle = await opencodePlugin.setup(ctx, {
    configFile: cfgFile, dataDir: path.join(root, 'data'), home: root, managedDir: path.join(root, 'managed'), configCheckMs: 10,
  });
  t.after(() => {
    handle.dispose();
    rmDir(root);
  });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
  const change = async (text) => {
    fs.writeFileSync(`${cfgFile}.new`, text);
    fs.renameSync(`${cfgFile}.new`, cfgFile); // replaced, as many editors save
    await pause();
  };

  await change('[');
  assert.deepEqual(events, [], 'nobody asked: a CLI session follows nothing');
  assert.ok((await handlers.getState({}, {})).configError);
  await pause();
  assert.deepEqual(events, [], 'still the same error');
  await change('[]');
  assert.deepEqual(events, ['stateChanged'], 'another error, to show');
  await change(JSON.stringify({ repositories: [remote] }));
  for (let i = 0; i < 100 && events.length < 3; i++) {
    await pause();
  }
  assert.equal(events.length, 3, 'the file is valid, then the sync is done');
  const synced = await handlers.getState({}, {});
  assert.deepEqual(synced.repositories.map((r) => r.kind), ['ok']);
  await change('{');
  assert.equal(events.length, 3, 'fixed: no longer followed');
});

test('acceptPaused rejects stale approval when script changes after diff was opened (P1)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v1\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'v1');
  git(['push', '-q', 'origin', 'main'], workClone);

  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });
  const added = await mgr.addRepository({ url: bareRepo });
  const st0 = await mgr.getState();
  const reviewId = st0.plugins.find((p) => p.name === 'review').id;
  await mgr.toggleItem({ id: reviewId, checked: true });

  // Alice pushes v2 -> user opens diff dialog and sees v2.
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v2\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'v2');
  git(['push', '-q', 'origin', 'main'], workClone);
  await mgr.syncNow();

  const st1 = await mgr.getState();
  const scriptRow = st1.pausedScripts.find((s) => s.rel === 'scripts/check.sh');
  const diffV2 = await mgr.getDiff({ id: scriptRow.id });
  assert.ok(diffV2.componentKey.startsWith('script:'));
  assert.ok(diffV2.title.includes(scriptRow.repoName));
  assert.equal(diffV2.after, '#!/bin/sh\necho v2\n');

  // While dialog is open, Alice pushes v3 and an automatic sync runs.
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v3_UNSEEN\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'v3');
  git(['push', '-q', 'origin', 'main'], workClone);
  await mgr.syncNow();

  // Approving with v2's componentKey MUST fail with stale and keep v1 in the snapshot!
  await assert.rejects(
    () => mgr.acceptPaused({ ids: [diffV2.id], expectedKeys: { [diffV2.id]: diffV2.componentKey } }),
    (err) => err.code === 'stale',
  );
  const script = () => readLf(path.join(pluginDirOf(mgr, added.key, 'review'), 'scripts/check.sh'));
  assert.equal(script(), '#!/bin/sh\necho v1\n');

  // Re-opening diff sees v3, and approving with v3's key succeeds.
  const diffV3 = await mgr.getDiff({ id: scriptRow.id });
  assert.notEqual(diffV3.componentKey, diffV2.componentKey);
  await mgr.acceptPaused({ ids: [diffV3.id], expectedKeys: { [diffV3.id]: diffV3.componentKey } });
  assert.equal(script(), '#!/bin/sh\necho v3_UNSEEN\n');
});

test('rebuildAndPublish refuses unverified checkout and preserves prior snapshot (P1)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });

  const added = await mgr.addRepository({ url: bareRepo });
  const st0 = await mgr.getState();
  const reviewId = st0.plugins.find((p) => p.name === 'review').id;
  await mgr.toggleItem({ id: reviewId, checked: true });

  const beforeManifest = resolvedLib.readResolved(mgr.paths.resolvedFile);
  assert.ok(beforeManifest.items.length > 0);
  const copyDir = pluginDirOf(mgr, added.key, 'review');

  // Remove .git and drop an unverified script into the clone folder.
  const cloneDir = path.join(mgr.paths.reposDir, added.key);
  fs.rmSync(path.join(cloneDir, '.git'), { recursive: true, force: true });
  writeFile(cloneDir, 'review/scripts/unverified.sh', '#!/bin/sh\necho BAD\n');

  await mgr.rebuildAndPublish();

  // The unverified script must NOT be copied, and the previous verified snapshot must be preserved!
  assert.equal(fs.existsSync(path.join(copyDir, 'scripts/unverified.sh')), false);
  assert.equal(fs.existsSync(copyDir), true);
  const afterManifest = resolvedLib.readResolved(mgr.paths.resolvedFile);
  assert.equal(afterManifest.items.length, beforeManifest.items.length);
  const stAfter = await mgr.getState();
  assert.equal(stAfter.repositories[0].kind, 'error');
});

test('rebuildAndPublish retries when prepareSnapshot returns stale from checkout lock (P1)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });

  await mgr.addRepository({ url: bareRepo });
  const st0 = await mgr.getState();
  const reviewId = st0.plugins.find((p) => p.name === 'review').id;
  await mgr.toggleItem({ id: reviewId, checked: true });

    const origSync = snapshotsLib.prepareSnapshot;
  let calls = 0;
  snapshotsLib.prepareSnapshot = async (opts) => {
    calls++;
    if (calls === 1) {
      return { ok: false, stale: true };
    }
    return origSync(opts);
  };
  t.after(() => {
    snapshotsLib.prepareSnapshot = origSync;
  });

  const res = await mgr.rebuildAndPublish();
  assert.equal(res.ok, true);
  assert.ok(calls >= 2, 'rebuildAndPublish must detect stale returned directly by withCheckoutLock and retry');
});

test('concurrent managers serialize publication and preserve latest selection and copies (P1)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const mgrA = managerLib.createManager({ configFile: cfgFile, dataDir, home });
  const mgrB = managerLib.createManager({ configFile: cfgFile, dataDir, home });

  await mgrA.addRepository({ url: bareRepo });
  const st = await mgrA.getState();
  const reviewId = st.plugins.find((p) => p.name === 'review').id;
  const docsId = st.plugins.find((p) => p.name === 'docs').id;

  // Run concurrent mutations across two independent manager instances.
  await Promise.all([
    mgrA.toggleItem({ id: reviewId, checked: true }),
    mgrB.toggleItem({ id: docsId, checked: true }),
  ]);

  const finalCfg = configLib.readConfig(cfgFile).config;
  assert.ok(finalCfg.enabled.includes(reviewId));
  assert.ok(finalCfg.enabled.includes(docsId));
  const manifest = resolvedLib.readResolved(mgrA.paths.resolvedFile);
  assert.ok(manifest.items.some((i) => i.pluginId === reviewId), 'review items must be published');
  assert.ok(manifest.items.some((i) => i.pluginId === docsId), 'docs items must be published');
  for (const item of manifest.items) {
    assert.equal(fs.existsSync(item.file), true, `file ${item.file} must not be garbage-collected`);
  }
});

test('repository marketplace rename applies during the very first rebuild (P2)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);

  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });

  await mgr.addRepository({ url: bareRepo });
  const st0 = await mgr.getState();
  const reviewId = st0.plugins.find((p) => p.name === 'review').id;
  await mgr.toggleItem({ id: reviewId, checked: true });
  assert.ok(resolvedLib.readResolved(mgr.paths.resolvedFile).items.length > 0);

  // Rename marketplace in marketplace.json and push.
  const mpPath = path.join(workClone, '.cursor-plugin', 'marketplace.json');
  const mp = JSON.parse(fs.readFileSync(mpPath, 'utf8'));
  mp.name = 'team-renamed';
  fs.writeFileSync(mpPath, `${JSON.stringify(mp, null, 2)}\n`, 'utf8');
  commitAs(workClone, 'Alice', 'alice@example.com', 'rename marketplace');
  git(['push', '-q', 'origin', 'main'], workClone);

  // First syncNow after rename must immediately follow the rename and keep items & copies!
  await mgr.syncNow();
  const manifest = resolvedLib.readResolved(mgr.paths.resolvedFile);
  assert.ok(manifest.items.length > 0, 'first rebuild after rename must not publish an empty manifest');
  assert.ok(manifest.items.every((i) => i.repoName === 'team-renamed'));
  assert.ok(manifest.items.every((i) => fs.existsSync(i.file)));
});

test('ticking the sole supported child of a plugin does not auto-promote to whole-plugin selection (P2)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);

  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });

  await mgr.addRepository({ url: bareRepo });
  const st0 = await mgr.getState();
  const docs = st0.plugins.find((p) => p.name === 'docs');
  assert.equal(docs.items.length, 1);
  const soleSkillId = docs.items[0].id;

  await mgr.toggleItem({ id: soleSkillId, checked: true });
  const cfg = configLib.readConfig(cfgFile).config;
  assert.deepEqual(cfg.enabled, [soleSkillId], 'must keep individual child ID instead of promoting to whole plugin');
  assert.equal(cfg.enabled.includes(docs.id), false);

  // When a new skill is later added to docs, it must remain unchecked!
  writeFile(workClone, 'docs/skills/new-doc/SKILL.md', '---\ndescription: New doc skill\n---\nNew doc body.\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'add second doc skill');
  git(['push', '-q', 'origin', 'main'], workClone);
  await mgr.syncNow();

  const st1 = await mgr.getState();
  const docsAfter = st1.plugins.find((p) => p.name === 'docs');
  assert.equal(docsAfter.items.find((i) => i.name === 'write-readme').selected, true);
  assert.equal(docsAfter.items.find((i) => i.name === 'new-doc').selected, false);
});

test('removeRepository acquires checkout lock before modifying team-plugins.json (P2)', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const bareRepo = makeTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') });

  const added = await mgr.addRepository({ url: bareRepo });
  const lockLib = require('../lib/lock');
  const checkoutLock = path.join(mgr.paths.locksDir, `${added.key}.lock`);

  // Hold the checkout lock to simulate another active sync.
  let blockedErr = null;
  await lockLib.withLock({ lockFile: checkoutLock }, async () => {
    try {
      await mgr.removeRepository({ key: added.key });
    } catch (err) {
      blockedErr = err;
    }
  });
  assert.ok(blockedErr && blockedErr.code === 'busy');
  // Config must still contain the repository so the user can retry cleanly!
  const cfgAfterBusy = configLib.readConfig(cfgFile).config;
  assert.equal(cfgAfterBusy.repositories.length, 1);

  // Retry after lock release succeeds cleanly.
  const removed = await mgr.removeRepository({ key: added.key });
  assert.equal(removed.removed, true);
  assert.equal(configLib.readConfig(cfgFile).config.repositories.length, 0);
});

test('one unreadable clone shows its error and leaves the other repositories working', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const badRemote = makeTestRepo(path.join(root, 'bad.git'), { name: 'bad' });
  const goodRemote = makeTestRepo(path.join(root, 'good.git'), { name: 'good' });
  const mgr = managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  });
  const bad = await mgr.addRepository({ url: badRemote });
  const good = await mgr.addRepository({ url: goodRemote });
  await mgr.toggleItem({ id: 'bad:review', checked: true });
  const itemsOf = (repoKey) => resolvedLib.readResolved(mgr.paths.resolvedFile).items.filter((i) => i.repoKey === repoKey);
  const badItems = itemsOf(bad.key);
  assert.ok(badItems.length > 1);

  // HEAD names a commit the clone doesn't have: every git command on it fails.
  const headFile = path.join(mgr.paths.reposDir, bad.key, '.git', 'HEAD');
  const head = fs.readFileSync(headFile, 'utf8');
  fs.writeFileSync(headFile, `${'1'.repeat(40)}\n`);
  const repoRow = async (key) => (await mgr.getState()).repositories.find((r) => r.key === key);
  assert.equal((await repoRow(bad.key)).kind, 'error');
  assert.match((await repoRow(bad.key)).error, /Cannot read this repository's clone/);
  assert.equal((await repoRow(good.key)).kind, 'ok');

  await mgr.toggleItem({ id: 'good:docs', checked: true });
  assert.ok(itemsOf(good.key).length > 0, 'the other repository publishes');
  assert.deepEqual(itemsOf(bad.key), badItems, 'the broken one keeps what it had');
  assert.ok(badItems.every((i) => fs.existsSync(i.file)));
  assert.equal((await mgr.rebuildAndPublish()).ok, true);
  const { results } = await mgr.syncNow({ repoKeys: [good.key] });
  assert.equal(results.length, 1);

  // Unticking an item of the broken one still takes it away.
  await mgr.toggleItem({ id: badItems[0].id, checked: false });
  assert.deepEqual(itemsOf(bad.key).map((i) => i.id), badItems.slice(1).map((i) => i.id));

  fs.writeFileSync(headFile, head);
  await mgr.syncNow();
  assert.equal((await repoRow(bad.key)).kind, 'ok');
  assert.equal((await repoRow(bad.key)).error, '');

  // Whichever of the two breaks, an error alone reloads nothing.
  const { generation } = await mgr.rebuildAndPublish();
  for (const key of [bad.key, good.key]) {
    const file = path.join(mgr.paths.reposDir, key, '.git', 'HEAD');
    const before = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `${'1'.repeat(40)}\n`);
    assert.equal((await mgr.rebuildAndPublish()).generation, generation);
    fs.writeFileSync(file, before);
    assert.equal((await mgr.rebuildAndPublish()).generation, generation);
  }
});

test('a catalog or a copy that fails for one repository does not stop the others', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const mgr = managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  });
  const bad = await mgr.addRepository({ url: makeTestRepo(path.join(root, 'bad.git'), { name: 'bad' }) });
  await mgr.addRepository({ url: makeTestRepo(path.join(root, 'good.git'), { name: 'good' }) });
  await mgr.toggleItem({ id: 'bad:review', checked: true });
  const manifest = () => resolvedLib.readResolved(mgr.paths.resolvedFile).items;
  const badIds = manifest().map((i) => i.id);
  const badDir = path.join(mgr.paths.reposDir, bad.key);

    const { prepareSnapshot } = snapshotsLib;
  const catalogLib = require('../lib/catalog');
  const { readCatalog } = catalogLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
    catalogLib.readCatalog = readCatalog;
  });

  snapshotsLib.prepareSnapshot = async (opts) => {
    if (opts.repoDir === badDir) {
      throw new Error('EACCES: a file');
    }
    return prepareSnapshot(opts);
  };
  await mgr.toggleItem({ id: 'good:docs', checked: true });
  assert.ok(manifest().some((i) => i.pluginId === 'good:docs'));
  assert.deepEqual(manifest().filter((i) => i.repoKey === bad.key).map((i) => i.id), badIds);
  assert.match((await mgr.getState()).repositories[0].error, /EACCES: a file/);
  snapshotsLib.prepareSnapshot = prepareSnapshot;

  catalogLib.readCatalog = (dir) => {
    if (dir === badDir) {
      throw new Error('EIO: the catalog');
    }
    return readCatalog(dir);
  };
  await mgr.toggleItem({ id: 'good:review', checked: true });
  assert.ok(manifest().some((i) => i.pluginId === 'good:review'));
  assert.deepEqual(manifest().filter((i) => i.repoKey === bad.key).map((i) => i.id), badIds);
  const [row] = (await mgr.getState()).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /EIO: the catalog/);
});

test('an uncommitted script in a clone is the user\'s own work, as in Cursor, but never replaces a paused one', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const remote = makeTestRepo(path.join(root, 'team.git'));
  const work = path.join(root, 'work');
  git(['clone', '-q', remote, work], root);
  writeFile(work, 'review/scripts/mine.sh', 'echo mine 1\n');
  writeFile(work, 'review/scripts/theirs.sh', 'echo theirs 1\n');
  commitAs(work, 'Alice', 'alice@example.com', 'scripts');
  git(['push', '-q', 'origin', 'main'], work);
  const mgr = managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  });
  const { key } = await mgr.addRepository({ url: remote });
  const { plugins } = await mgr.getState();
  await mgr.toggleItem({ id: plugins.find((p) => p.name === 'review').id, checked: true });
  writeFile(work, 'review/scripts/theirs.sh', 'echo theirs 2\n');
  commitAs(work, 'Alice', 'alice@example.com', 'change a script');
  git(['push', '-q', 'origin', 'main'], work);
  await mgr.syncNow();

  const clone = path.join(mgr.paths.reposDir, key);
  writeFile(clone, 'review/scripts/mine.sh', 'echo mine 2\n');
  writeFile(clone, 'review/scripts/new.sh', 'echo new\n');
  writeFile(clone, 'review/scripts/theirs.sh', 'echo theirs 2, edited\n');
  await mgr.rebuildAndPublish();

  const copy = path.join(pluginDirOf(mgr, key, 'review'), 'scripts');
  assert.equal(fs.readFileSync(path.join(copy, 'mine.sh'), 'utf8'), 'echo mine 2\n');
  assert.equal(fs.readFileSync(path.join(copy, 'new.sh'), 'utf8'), 'echo new\n');
  assert.equal(fs.readFileSync(path.join(copy, 'theirs.sh'), 'utf8'), 'echo theirs 1\n');
  assert.deepEqual((await mgr.getState()).pausedScripts.map((s) => s.rel), ['scripts/theirs.sh']);
});

test('sessions reload when a file of a snapshot changed, and only then', async (t) => {
  const { mgr, clone, changes } = await makeManager(t);
  await mgr.rebuildAndPublish();
  assert.equal(changes.at(-1), false);
  writeFile(clone, 'review/skills/code-review/reference.md', 'new\n');
  await mgr.rebuildAndPublish();
  assert.equal(changes.at(-1), true);
  await mgr.rebuildAndPublish();
  assert.equal(changes.at(-1), false);
});

// A manager with one repository whose plugin `review` is ticked and has a script. `push` commits to it as a teammate.
async function makeManager(t, files = {}) {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const remote = makeTestRepo(path.join(root, 'team.git'));
  const work = path.join(root, 'work');
  git(['clone', '-q', remote, work], root);
  const push = (changed) => {
    for (const [rel, text] of Object.entries(changed)) {
      writeFile(work, rel, text);
    }
    commitAs(work, 'Alice', 'alice@example.com', 'change');
    git(['push', '-q', 'origin', 'main'], work);
  };
  push({ 'review/scripts/check.sh': 'echo 1\n', ...files });
  const changes = [];
  const options = { configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home') };
  const mgr = managerLib.createManager({ ...options, onStateChanged: (_generation, { changed }) => changes.push(changed) });
  const { key } = await mgr.addRepository({ url: remote });
  await mgr.toggleItem({ id: 'team-test:review', checked: true });
  const clone = path.join(mgr.paths.reposDir, key);
  const read = (plugin, rel) => readLf(path.join(pluginDirOf(mgr, key, plugin), rel));
  return { root, work, push, changes, options, mgr, key, clone, read };
}

test('a rename that is not committed does not detach a plugin from its paused scripts', async (t) => {
  const { work, push, mgr, clone, read } = await makeManager(t);
  const manifestFile = 'review/.cursor-plugin/plugin.json';
  const marketFile = '.cursor-plugin/marketplace.json';
  const before = Object.fromEntries([manifestFile, marketFile].map((f) => [f, fs.readFileSync(path.join(work, f), 'utf8')]));
  const renamed = Object.fromEntries(Object.entries(before).map(([f, text]) => [f, text.replace(/"name": ?"review"/, '"name": "review2"')]));
  push({ ...renamed, 'review/scripts/check.sh': 'echo 2\n' });
  await mgr.syncNow();
  for (const [file, text] of Object.entries(before)) {
    writeFile(clone, file, text);
  }
  await mgr.rebuildAndPublish();
  assert.equal(read('review', 'scripts/check.sh'), 'echo 1\n');
  const [paused] = (await mgr.getState()).pausedScripts;
  assert.equal(paused.id, 'team-test:review/script/scripts/check.sh');
  assert.equal(paused.reason, 'changed');
  assert.equal((await mgr.getDiff({ id: paused.id })).before, 'echo 1\n');
  await mgr.acceptPaused({ ids: [paused.id] });
  assert.equal(read('review', 'scripts/check.sh'), 'echo 2\n');
  assert.deepEqual((await mgr.getState()).pausedScripts, []);
});

test('two plugins whose names are swapped in the clone keep their own paused scripts', async (t) => {
  const manifest = (name) => JSON.stringify({ name });
  const a = 'review/.cursor-plugin/plugin.json';
  const b = 'docs/.cursor-plugin/plugin.json';
  const { push, mgr, clone, read } = await makeManager(t, { [a]: manifest('review'), [b]: manifest('docs') });
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  push({ 'review/scripts/check.sh': 'echo 2\n', 'docs/scripts/added.sh': 'echo new\n' });
  await mgr.syncNow();
  writeFile(clone, a, manifest('docs'));
  writeFile(clone, b, manifest('review'));
  await mgr.rebuildAndPublish();
  assert.equal(read('docs', 'scripts/check.sh'), 'echo 1\n');
  assert.throws(() => read('review', 'scripts/added.sh'), { code: 'ENOENT' });
  assert.deepEqual((await mgr.getState()).pausedScripts.map((s) => s.id).sort(), [
    'team-test:docs/script/scripts/check.sh', 'team-test:review/script/scripts/added.sh',
  ]);
});

test('a plugin that fails keeps the previous files of its whole repository, and every instance shows why', async (t) => {
  const { mgr, clone, options, read } = await makeManager(t);
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  const skills = [['review', 'skills/code-review/SKILL.md'], ['docs', 'skills/write-readme/SKILL.md']];
  const texts = () => skills.map(([plugin, rel]) => read(plugin, rel));
  const before = texts();
  for (const [plugin, rel] of skills) {
    fs.appendFileSync(path.join(clone, plugin, rel), '\nNEW\n');
  }
  const { generation } = await mgr.getState();

    const fails = async (message) => {
    await mgr.rebuildAndPublish();
    assert.deepEqual(texts(), before);
    const other = managerLib.createManager(options);
    for (const instance of [mgr, other]) {
      const state = await instance.getState();
      assert.equal(state.repositories[0].kind, 'error');
      assert.match(state.repositories[0].error, message);
    }
  };
  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  fs.readFileSync = (file, ...rest) => {
    if (file === path.join(clone, ...skills[1])) {
      throw new Error('EACCES: docs');
    }
    return readFileSync(file, ...rest);
  };
  await fails(/EACCES: docs\. Its last loaded version stays active/);
  assert.equal((await mgr.getState()).generation, generation, 'an error alone reloads nothing');
  fs.readFileSync = readFileSync;
  await mgr.rebuildAndPublish();
  assert.ok(texts().every((text) => text.includes('NEW')));
  assert.equal((await mgr.getState()).repositories[0].kind, 'ok');
});

test('an instance shows the later sync of another one', async (t) => {
  const { mgr, options, work, key } = await makeManager(t);
  const row = async (instance) => (await instance.getState()).repositories[0];
  const remote = path.join(path.dirname(work), 'team.git');
  fs.renameSync(remote, `${remote}.away`);
  await mgr.syncNow();
  assert.equal((await row(mgr)).kind, 'error');
  fs.renameSync(`${remote}.away`, remote);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const other = managerLib.createManager(options);
  await other.syncNow();
  assert.deepEqual(await row(mgr), await row(other));
  assert.equal((await row(mgr)).kind, 'ok');

  fs.writeFileSync(path.join(mgr.paths.stateDir, `${key}.json`), JSON.stringify({
    kind: 'conflict', files: ['a.md'], at: new Date(Date.now() + 1000).toISOString(),
  }));
  assert.equal((await row(mgr)).error, 'Sync conflict in a.md');
});

test('an always-applied rule reaches the model as written, is updated and goes away', async (t) => {
  const { root, push, mgr, options } = await makeManager(t, {
    'review/rules/always.mdc': '---\ndescription: Tone\nalwaysApply: true\n---\nAnswer in French.\n',
  });
  let hook = null;
  const handle = await opencodePlugin.setup(
    { location: { directory: root }, session: { hook: async (name, fn) => { hook = name === 'context' ? fn : hook; } } },
    { ...options, managedDir: path.join(root, 'managed') },
  );
  t.after(() => handle.dispose());
  const injected = async () => {
    const input = { system: ['kept'] };
    await hook(input);
    assert.equal(input.system.shift(), 'kept');
    return input.system;
  };
  assert.deepEqual(await injected(), [{ type: 'text', text: 'Answer in French.' }]);
  push({ 'review/rules/always.mdc': '---\nalwaysApply: true\n---\nAnswer in Dutch.\n' });
  await mgr.syncNow();
  await handle.reload();
  assert.deepEqual(await injected(), [{ type: 'text', text: 'Answer in Dutch.' }]);
  push({ 'review/rules/always.mdc': '---\nalwaysApply: false\n---\nAnswer in Dutch.\n' });
  await mgr.syncNow();
  await handle.reload();
  assert.deepEqual(await injected(), []);
});

test('a reload that failed is tried again, by the instance itself and by the next change', async (t) => {
  const { root, mgr, clone, options } = await makeManager(t);
  let broken = false;
  const loads = { skill: 0, command: 0 };
  const part = (name) => ({
    list: async () => [],
    transform: async () => {},
    reload: async () => {
      if (broken && name === 'command') {
        throw new Error('not now');
      }
      loads[name]++;
    },
  });
  let handlers = null;
  const handle = await opencodePlugin.setup(
    {
      location: { directory: root }, skill: part('skill'), command: part('command'),
      rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
    },
    { ...options, managedDir: path.join(root, 'managed') },
  );
  t.after(() => handle.dispose());
  const edit = () => fs.appendFileSync(path.join(clone, 'review/skills/code-review/SKILL.md'), '\nmore\n');
  edit();
  await mgr.rebuildAndPublish();
  broken = true;
  await assert.rejects(handle.reload(), /not now/);
  broken = false;
  assert.equal((await handle.reload()).reloaded, true);
  assert.equal((await handle.reload()).reloaded, false);
  assert.deepEqual(loads, { skill: 2, command: 1 });

  broken = true;
  edit();
  await handlers.syncNow({}, {}); // reloads every instance: this one fails
  broken = false;
  edit();
  await handlers.syncNow({}, {});
  assert.equal(loads.command, 2, 'it is still reloaded');
});

test('setup waits for OpenCode to register everything, and fails with it', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const options = { configFile: path.join(root, 'c.json'), dataDir: path.join(root, 'data'), home: root, managedDir: path.join(root, 'managed') };
  const make = (failing) => {
    const done = [];
    const register = (name) => async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (name === failing) {
        throw new Error(`no ${name}`);
      }
      done.push(name);
    };
    return {
      done,
      ctx: {
        location: { directory: root },
        skill: { transform: register('skill') },
        command: { transform: register('command') },
        session: { hook: register('hook') },
      },
    };
  };
  const good = make('');
  (await opencodePlugin.setup(good.ctx, options)).dispose();
  assert.deepEqual(good.done, ['skill', 'command', 'hook']);
  const instances = globalThis[Symbol.for('opencode.teamPlugins.instances')];
  const count = instances.size;
  for (const name of good.done) {
    await assert.rejects(opencodePlugin.setup(make(name).ctx, options), new RegExp(`no ${name}`));
  }
  assert.equal(instances.size, count, 'a failed setup leaves no instance behind');
});

const RULE = 'review/rules/always.mdc';
const ruleText = (always, body) => `---\ndescription: Tone\nalwaysApply: ${always}\n---\n${body}\n`;
const rulesLoaded = (mgr, root) =>
  resolvedLib.loadActiveFromResolved({ resolvedFile: mgr.paths.resolvedFile, env: {}, home: root, managedDir: path.join(root, 'managed') })
    .active.rules.map((r) => r.body);
const idsOf = (mgr) => resolvedLib.readResolved(mgr.paths.resolvedFile).items.map((i) => i.id);

test('a publication that fails changes nothing for a session, and what it built is removed later', async (t) => {
  const { root, mgr, key, clone, read } = await makeManager(t, { [RULE]: ruleText(true, 'OLD') });
  writeFile(clone, RULE, ruleText(false, 'NEW'));
  const { writeResolved } = resolvedLib;
  t.after(() => {
    resolvedLib.writeResolved = writeResolved;
  });
  resolvedLib.writeResolved = async () => {
    throw new Error('disk full');
  };
  await assert.rejects(mgr.rebuildAndPublish(), /^Error: disk full$/);
  assert.deepEqual(rulesLoaded(mgr, root), ['OLD']);
  const count = () => fs.readdirSync(path.join(mgr.paths.snapshotsDir, key)).length;
  const built = count();
  resolvedLib.writeResolved = writeResolved;
  await mgr.rebuildAndPublish();
  assert.deepEqual(rulesLoaded(mgr, root), []);
  assert.match(read('review', 'rules/always.mdc'), /NEW/);
  assert.equal(built, 2);
  assert.equal(count(), 2, 'the current one and the one it replaced');
});

test('a sync by another project during a publication never mixes two versions', async (t) => {
  const { root, push, mgr, clone } = await makeManager(t, { [RULE]: ruleText(true, 'OLD') });
    const { recordFile } = pausing;
  const { writeResolved } = resolvedLib;
  t.after(() => {
    pausing.recordFile = recordFile;
    resolvedLib.writeResolved = writeResolved;
  });
  const pull = () => {
    git(['fetch', '-q', 'origin'], clone);
    git(['reset', '-q', '--hard', 'origin/main'], clone);
  };

  // after the catalog is read
  push({ [RULE]: ruleText(false, 'NEW') });
  pausing.recordFile = (...args) => {
    pausing.recordFile = recordFile;
    pull();
    return recordFile(...args);
  };
  await mgr.rebuildAndPublish();
  assert.equal(pausing.recordFile, recordFile, 'the pull ran');
  assert.deepEqual(rulesLoaded(mgr, root), []);

  // after the files are copied
  const skill = 'review/skills/code-review/SKILL.md';
  push({ [skill]: '---\nname: later-name\ndescription: d\n---\nlater\n' });
  fs.appendFileSync(path.join(clone, 'review/commands/review-pr.md'), '\nmore\n');
  resolvedLib.writeResolved = (...args) => {
    pull();
    return writeResolved(...args);
  };
  await mgr.rebuildAndPublish();
  resolvedLib.writeResolved = writeResolved;
  const published = () => resolvedLib.readResolved(mgr.paths.resolvedFile).items.find((i) => i.id.endsWith('/code-review')).openCodeName;
  assert.equal(published(), 'code-review');
  await mgr.rebuildAndPublish();
  assert.equal(published(), 'later-name');
});

test('the settings page ticks what the publication holds, in the same order', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const mgr = managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  });
  // the order of the configuration, not of the names
  for (const name of ['zeta', 'alpha']) {
    const bare = makeTestRepo(path.join(root, `${name}.git`), { name });
    const work = path.join(root, name);
    git(['clone', '-q', bare, work], root);
    writeFile(work, 'review/rules/always.mdc', '---\nalwaysApply: true\n---\nAlways\n');
    commitAs(work, 'Alice', 'alice@example.com', 'add a rule');
    git(['push', '-q', 'origin', 'main'], work);
    await mgr.addRepository({ url: bare });
  }
  const compare = async () => {
    const { plugins, pausedScripts } = await mgr.getState();
    assert.deepEqual(pausedScripts, []);
    const items = plugins.flatMap((p) => p.items);
    const published = resolvedLib.readResolved(mgr.paths.resolvedFile).items;
    const same = (list) => list.map(({ id, kind, name, openCodeName, description }) => ({ id, kind, name, openCodeName, description }));
    assert.deepEqual(same(items.filter((i) => i.selected)), same(published));
    assert.deepEqual(items.filter((i) => i.published), items.filter((i) => i.selected));
    return published.map((i) => i.id);
  };
  assert.deepEqual(await compare(), []);
  for (const id of ['alpha:review', 'zeta:docs', 'zeta:review']) {
    await mgr.toggleItem({ id, checked: true });
  }
  await mgr.toggleItem({ id: 'alpha:review/skills/code-review', checked: false });
  const ids = await compare();
  assert.deepEqual([...new Set(ids.map((id) => id.split('/')[0]))], ['zeta:docs', 'zeta:review', 'alpha:review']);
  assert.ok(ids.includes('zeta:review/skills/code-review') && !ids.includes('alpha:review/skills/code-review'));
});

// The plugin in a project of an OpenCode whose reload of commands fails while `fake.failing` is true.
// item: what getState says of an item: [selected, published, loaded].
async function openProject(t, directory, options) {
  const fake = { failing: false };
  const transforms = {};
  const part = (name) => ({
    list: async () => [],
    transform: async (fn) => {
      transforms[name] = () => fn({ add: () => {}, list: () => [] });
      await transforms[name]();
    },
    reload: async () => {
      if (fake.failing && name === 'command') {
        throw new Error('not now');
      }
      await transforms[name]();
    },
  });
  let handlers = null;
  const handle = await opencodePlugin.setup(
    {
      location: { directory }, skill: part('skill'), command: part('command'),
      rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
    },
    { ...options, managedDir: path.join(options.dataDir, '..', 'managed') },
  );
  t.after(() => handle.dispose());
  const item = async (name) => {
    const found = (await handlers.getState({}, {})).plugins.flatMap((p) => p.items).find((i) => i.name === name);
    return [found.selected, found.published, found.loaded];
  };
  return { fake, handlers, handle, item };
}

test('an item isn\'t taken for that of another repository with the same name', async (t) => {
  const { root, options, key } = await makeManager(t);
  const other = makeTestRepo(path.join(root, 'other.git')); // the same name and ids: hidden by the first
  const { fake, handlers, handle, item } = await openProject(t, path.join(root, 'project'), options);
  await handlers.addRepository({ url: other }, {});
  assert.deepEqual(await item('code-review'), [true, true, true]);
  const config = fs.readFileSync(options.configFile, 'utf8');

  // the second comes first in the file, and nothing is published since
  const parsed = JSON.parse(config);
  fs.writeFileSync(options.configFile, JSON.stringify({ ...parsed, repositories: parsed.repositories.toReversed() }));
  assert.deepEqual(await item('code-review'), [true, false, false]);
  fs.writeFileSync(options.configFile, config);

  // the first goes away, and OpenCode keeps its commands
  fake.failing = true;
  await handlers.removeRepository({ key }, {});
  assert.deepEqual(await item('code-review'), [true, true, true]);
  assert.deepEqual(await item('review-pr'), [true, true, false]);
  fake.failing = false;
  await handle.reload();
  assert.deepEqual(await item('review-pr'), [true, true, true]);
});

test('an item hidden by one that only a previous snapshot still holds says which', async (t) => {
  const { root, mgr, clone, options } = await makeManager(t);
  const other = makeTestRepo(path.join(root, 'other.git'), { name: 'other' });
  await mgr.addRepository({ url: other });
  await mgr.toggleItem({ id: 'other:review', checked: true });
  const { handlers, handle } = await openProject(t, path.join(root, 'project'), options);
  const hidden = async () => {
    const plugin = (await handlers.getState({}, {})).plugins.find((p) => p.id === 'other:review');
    const { published, loaded, collision } = plugin.items.find((i) => i.name === 'review-pr');
    return [published, loaded, collision?.winner];
  };
  const winner = 'team-test:review/commands/review-pr.md';
  assert.deepEqual(await hidden(), [true, false, winner]);

  const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async () => {
    throw new Error('EACCES');
  };
  fs.rmSync(path.join(clone, 'review/commands/review-pr.md'));
  await mgr.rebuildAndPublish();
  await handle.reload();
  assert.ok(idsOf(mgr).includes(winner));
  assert.deepEqual(await hidden(), [true, false, winner]);

  snapshotsLib.prepareSnapshot = prepareSnapshot;
  await mgr.rebuildAndPublish();
  await handle.reload();
  assert.deepEqual(await hidden(), [true, true, undefined]);
});

test('a shared scripts/ helper is in the snapshot whichever skill is ticked', async (t) => {
  const { mgr, read } = await makeManager(t);
  for (const skill of ['code-review', 'security-check']) {
    const id = `team-test:review/skills/${skill}`;
    await mgr.toggleItem({ id, checked: false });
    assert.equal(read('review', 'scripts/check.sh'), 'echo 1\n', skill);
    await mgr.toggleItem({ id, checked: true });
  }
});

// Records a link in the team's repository as git does, on every platform, and pushes it.
function pushLink(work, rel, target) {
  writeFile(work, rel, target);
  const oid = git(['hash-object', '-w', rel], work);
  git(['update-index', '--add', '--cacheinfo', `120000,${oid},${rel}`], work);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a link'], work);
  git(['push', '-q', 'origin', 'main'], work);
}

test('a link keeps the previous snapshot of its repository until the repair, and no other repository', async (t) => {
  const { root, work, push, mgr, key, read } = await makeManager(t);
  const other = path.join(root, 'other-work');
  const otherRemote = makeTestRepo(path.join(root, 'other.git'), { name: 'other' });
  git(['clone', '-q', otherRemote, other], root);
  const otherKey = (await mgr.addRepository({ url: otherRemote })).key;
  await mgr.toggleItem({ id: 'other:review', checked: true });
  const skill = 'skills/code-review/SKILL.md';
  const before = read('review', skill);
  const repoState = async (k) => (await mgr.getState()).repositories.find((r) => r.key === k);
  const items = async () => (await mgr.getState()).plugins.flatMap((p) => p.items).filter((i) => i.published).map((i) => i.id);
  const published = await items();

  push({ [`review/${skill}`]: `${before}changed\n` });
  pushLink(work, 'review/commands/linked.md', '../scripts/check.sh');
  writeFile(other, `review/${skill}`, `${before}other\n`);
  commitAs(other, 'Alice', 'alice@example.com', 'change');
  git(['push', '-q', 'origin', 'main'], other);
  await mgr.syncNow();

  const broken = await repoState(key);
  assert.equal(broken.kind, 'error');
  assert.match(broken.error, /^(review\/commands\/linked\.md is a symbolic link|git records review\/commands\/linked\.md as a)/);
  assert.equal((await repoState(otherKey)).error, '');
  assert.equal(read('review', skill), before);
  assert.equal(readLf(path.join(pluginDirOf(mgr, otherKey, 'review'), skill)), `${before}other\n`);
  assert.deepEqual((await items()).sort(), published.sort());
  assert.match(resolvedLib.readResolved(mgr.paths.resolvedFile).errors[key], /ordinary file\. Its last loaded version stays active\.$/);

  await mgr.toggleItem({ id: 'team-test:review/skills/code-review', checked: false });
  assert.ok(!(await items()).includes('team-test:review/skills/code-review'), 'an unticked item still goes away');
  await mgr.toggleItem({ id: 'team-test:review/skills/code-review', checked: true });

  git(['rm', '-q', '--cached', 'review/commands/linked.md'], work);
  fs.rmSync(path.join(work, 'review/commands/linked.md'));
  push({});
  await mgr.syncNow();
  assert.equal((await repoState(key)).error, '');
  assert.equal(read('review', skill), `${before}changed\n`);
});

test('a repository added with a link: a script changed by the repair waits to be accepted', async (t) => {
  const { root, work, push, options, mgr } = await makeManager(t);
  pushLink(work, 'review/commands/linked.md', '../scripts/check.sh');
  const fresh = managerLib.createManager({
    ...options, configFile: path.join(root, 'fresh.json'), dataDir: path.join(root, 'fresh'), onStateChanged() {},
  });
  const remote = (await mgr.getState()).repositories[0].url;
  const { key } = await fresh.addRepository({ url: remote });
  await fresh.toggleItem({ id: 'team-test:review', checked: true });
  const repo = async () => (await fresh.getState()).repositories[0];
  assert.match((await repo()).error, /linked\.md/);
  assert.equal(resolvedLib.readResolved(fresh.paths.resolvedFile)?.snapshots[key], undefined, 'nothing is published');

  git(['rm', '-q', '--cached', 'review/commands/linked.md'], work);
  fs.rmSync(path.join(work, 'review/commands/linked.md'));
  push({ 'review/scripts/check.sh': 'echo changed\n', 'review/scripts/new.sh': 'echo new\n' });
  await fresh.syncNow();
  assert.equal((await repo()).error, '');
  const dir = path.join(pluginDirOf(fresh, key, 'review'), 'scripts');
  assert.equal(readLf(path.join(dir, 'check.sh')), 'echo 1\n');
  assert.equal(fs.existsSync(path.join(dir, 'new.sh')), false);
});

test('a plugin folder that becomes a link after the check publishes nothing from behind it', async (t) => {
  const { root, mgr, clone, read } = await makeManager(t);
  const skill = 'skills/code-review/SKILL.md';
  const before = read('review', skill);
  const outside = path.join(root, 'outside');
  fs.cpSync(path.join(clone, 'review'), outside, { recursive: true });
  writeFile(outside, skill, `${before}from outside\n`);
  const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async (args) => {
    fs.renameSync(path.join(clone, 'review'), path.join(root, 'aside'));
    fs.symlinkSync(outside, path.join(clone, 'review'), 'junction');
    return prepareSnapshot(args);
  };
  await mgr.rebuildAndPublish();
  assert.equal(read('review', skill), before);
  const { errors } = resolvedLib.readResolved(mgr.paths.resolvedFile);
  assert.match(Object.values(errors)[0], /^Cannot copy its plugins: review is a symbolic link/);
});

test('a rule whose file is a script of an unticked skill says which skill to tick', async (t) => {
  if (process.platform === 'win32') {
    t.skip('no executable bit');
    return;
  }
  const { work, push, mgr } = await makeManager(t);
  const skill = 'team-test:review/skills/code-review';
  await mgr.toggleItem({ id: skill, checked: false });
  writeFile(work, 'review/skills/code-review/linked.mdc', '---\ndescription: d\nalwaysApply: true\n---\nbody\n');
  fs.chmodSync(path.join(work, 'review/skills/code-review/linked.mdc'), 0o755);
  const manifest = 'review/.cursor-plugin/plugin.json';
  const json = JSON.parse(fs.readFileSync(path.join(work, manifest), 'utf8'));
  push({ [manifest]: JSON.stringify({ ...json, rules: ['./rules', './skills/code-review/linked.mdc'] }) });
  await mgr.syncNow();
  const linked = async () => {
    const state = await mgr.getState();
    const { published, held, heldSkill } = state.plugins.flatMap((p) => p.items).find((i) => i.name === 'linked');
    return [state.pausedScripts.length, published, held, heldSkill];
  };
  assert.deepEqual(await linked(), [0, false, true, 'code-review']);
  await mgr.toggleItem({ id: skill, checked: true }); // what the tooltip says to do: ticking accepts
  assert.deepEqual(await linked(), [0, true, false, undefined]);
});

test('what is ticked, what is published and what a project loaded are told apart', async (t) => {
  const { root, mgr, clone, options } = await makeManager(t);
  writeFile(clone, 'review/rules/always.mdc', '---\nalwaysApply: true\n---\nAlways\n');
  await mgr.rebuildAndPublish();
  const project = path.join(root, 'project');
  writeFile(project, '.opencode/command/review-pr.md', 'Mine\n');
  const { fake, handlers, handle, item } = await openProject(t, project, options);
  assert.deepEqual(await item('code-review'), [true, true, true]);
  assert.deepEqual(await item('write-readme'), [false, false, false]);
  assert.deepEqual(await item('review-pr'), [true, true, false], 'the project has its own');

  // published, but OpenCode couldn't take the new command
  fake.failing = true;
  writeFile(clone, 'review/commands/more.md', 'More\n');
  await handlers.syncNow({}, {});
  assert.deepEqual(await item('more'), [true, true, false]);
  fake.failing = false;
  await handle.reload();
  assert.deepEqual(await item('more'), [true, true, true]);

  // ticked, but its repository can't be read any more
  const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async () => {
    throw new Error('EACCES');
  };
  await mgr.toggleItem({ id: 'team-test:docs', checked: true });
  assert.deepEqual(await item('write-readme'), [true, false, false]);
  // nor can its new version, where a rule is no longer always applied: the old one still runs
  writeFile(clone, 'review/rules/always.mdc', '---\nalwaysApply: false\n---\nAlways\n');
  await mgr.rebuildAndPublish();
  const unsupported = async (kind) => {
    const found = (await handlers.getState({}, {})).plugins.flatMap((p) => p.unsupported).find((i) => i.kind === kind);
    assert.ok(found.reason);
    return [found.selected, found.published, found.loaded];
  };
  assert.deepEqual(await unsupported('rule'), [true, true, true]);
  assert.deepEqual(await unsupported('agent'), [true, false, false]);
  // what is published still has the ids from before a rename
  const marketplace = path.join(clone, '.cursor-plugin', 'marketplace.json');
  fs.writeFileSync(marketplace, JSON.stringify({ ...JSON.parse(fs.readFileSync(marketplace, 'utf8')), name: 'renamed' }));
  await mgr.rebuildAndPublish();
  assert.ok((await handlers.getState({}, {})).plugins.every((p) => p.id.startsWith('renamed:')));
  assert.deepEqual(await item('code-review'), [true, true, true]);
});

test('a repository that keeps its previous version keeps the items its update removes, not the unticked ones', async (t) => {
  const { mgr, clone, options } = await makeManager(t);
  const before = idsOf(mgr);
  const removed = 'team-test:review/skills/code-review';
  assert.ok(before.includes(removed));
    const { prepareSnapshot } = snapshotsLib;
  t.after(() => {
    snapshotsLib.prepareSnapshot = prepareSnapshot;
  });
  snapshotsLib.prepareSnapshot = async () => {
    throw new Error('EACCES');
  };
  fs.rmSync(path.join(clone, 'review/skills/code-review'), { recursive: true });
  await mgr.rebuildAndPublish();
  assert.deepEqual(idsOf(mgr), before);

  const setSelection = (enabled, excluded) => {
    const config = JSON.parse(fs.readFileSync(options.configFile, 'utf8'));
    fs.writeFileSync(options.configFile, JSON.stringify({ ...config, enabled, excluded }));
  };
  setSelection(['review'], ['review/skills/security-check']); // ids without their repository
  await mgr.rebuildAndPublish();
  assert.deepEqual(idsOf(mgr), before.filter((id) => !id.endsWith('/security-check')));
  setSelection(['team-test:review'], [removed]);
  await mgr.rebuildAndPublish();
  assert.ok(!idsOf(mgr).includes(removed));
});

test('a clone that disappears keeps what was published and says so', async (t) => {
  const { root, mgr, clone, read } = await makeManager(t);
  const before = idsOf(mgr);
  fs.renameSync(clone, path.join(root, 'away'));
  await mgr.rebuildAndPublish();
  assert.deepEqual(idsOf(mgr), before);
  assert.equal(read('review', 'scripts/check.sh'), 'echo 1\n');
  const [row] = (await mgr.getState()).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /clone is missing/);
  await mgr.syncNow(); // clones it again
  assert.deepEqual(idsOf(mgr), before);
  assert.equal((await mgr.getState()).repositories[0].kind, 'ok');
});

const loadAll = (mgr, root) =>
  resolvedLib.loadActiveFromResolved({ resolvedFile: mgr.paths.resolvedFile, env: {}, home: root, managedDir: path.join(root, 'managed') });

test('a session that loads while a snapshot is replaced and removed reads one whole version', async (t) => {
  const { root, mgr, clone } = await makeManager(t);
  const skill = 'review/skills/code-review/SKILL.md';
  const command = 'review/commands/review-pr.md';
  const write = (text) => {
    writeFile(clone, skill, `---\nname: code-review\ndescription: d\n---\n${text}\n`);
    writeFile(clone, command, `${text}\n`);
  };
  write('one');
  await mgr.rebuildAndPublish();
  write('two');
  await mgr.rebuildAndPublish();
  const listTwo = fs.readFileSync(mgr.paths.resolvedFile, 'utf8');
  write('three');
  await mgr.rebuildAndPublish();
  const listThree = fs.readFileSync(mgr.paths.resolvedFile, 'utf8');
  const texts = () => {
    const { active, failed } = loadAll(mgr, root);
    assert.deepEqual(failed, []);
    return [active.skills.find((s) => s.name === 'code-review').body, active.commands[0].body];
  };
  assert.deepEqual(texts(), ['three', 'three']);

  // the list read first is the one before, and its snapshot goes after its first file is read
  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  fs.writeFileSync(mgr.paths.resolvedFile, listTwo);
  let opened = 0;
  fs.readFileSync = (file, ...rest) => {
    const text = readFileSync(file, ...rest);
    if (String(file).startsWith(mgr.paths.snapshotsDir) && ++opened === 1) {
      fs.writeFileSync(mgr.paths.resolvedFile, listThree);
      const [id] = Object.values(JSON.parse(listTwo).snapshots);
      fs.rmSync(path.join(mgr.paths.snapshotsDir, Object.keys(JSON.parse(listTwo).snapshots)[0], id), { recursive: true });
    }
    return text;
  };
  assert.deepEqual(texts(), ['three', 'three']);
  assert.ok(opened > 1);
});

test('a repository with a file that cannot be read is skipped as a whole, reported, and loaded once it can', async (t) => {
  const { root, mgr, key, options, read } = await makeManager(t);
  await mgr.addRepository({ url: makeTestRepo(path.join(root, 'good.git'), { name: 'good' }) });
  await mgr.toggleItem({ id: 'good:docs', checked: true });
  const skill = path.join(pluginDirOf(mgr, key, 'review'), 'skills/code-review/SKILL.md');
  fs.renameSync(skill, `${skill}.away`);

  let handlers = null;
  const skills = [];
  const editor = { list: () => [], add: (skillInfo) => skills.push(skillInfo.name) };
  let transform = null;
  const handle = await opencodePlugin.setup(
    {
      location: { directory: root },
      skill: {
        transform: async (fn) => { transform = fn; fn(editor); },
        reload: async () => { skills.length = 0; transform(editor); },
      },
      rpc: { register: async (_def, h) => { handlers = h; return { dispose: () => {}, events: { emit: async () => {} } }; } },
    },
    { ...options, managedDir: path.join(root, 'managed') },
  );
  t.after(() => handle.dispose());
  assert.deepEqual(skills, ['write-readme'], 'no other item of that repository either');
  assert.match(fs.readFileSync(mgr.paths.loadErrorsFile, 'utf8'), /\nteam-test: not loaded, ENOENT/);
  const rows = async () => (await handlers.getState({}, {})).repositories.map((r) => r.kind);
  assert.deepEqual(await rows(), ['error', 'ok']);

  fs.renameSync(`${skill}.away`, skill);
  assert.equal((await handle.reload()).reloaded, true, 'tried again without a new publication');
  assert.ok(skills.includes('code-review'));
  assert.deepEqual(await rows(), ['ok', 'ok']);
  assert.equal((await handle.reload()).reloaded, false);

  // a damaged snapshot is replaced by the next sync
  fs.rmSync(skill);
  await mgr.syncNow();
  assert.match(read('review', 'skills/code-review/SKILL.md'), /name: code-review/);
  assert.deepEqual(loadAll(mgr, root).failed, []);
});

test('a replaced snapshot stays for the sessions that know it, for 7 days', async (t) => {
  const { mgr, key, clone } = await makeManager(t);
  const edit = async (text) => {
    writeFile(clone, 'review/skills/code-review/reference.md', text);
    await mgr.rebuildAndPublish();
    return resolvedLib.readResolved(mgr.paths.resolvedFile);
  };
  const first = pluginDirOf(mgr, key, 'review');
  await edit('2');
  const second = pluginDirOf(mgr, key, 'review');
  await edit('3');
  assert.ok(fs.existsSync(path.join(first, 'scripts/check.sh')));

  const list = resolvedLib.readResolved(mgr.paths.resolvedFile);
  for (const name of Object.keys(list.retired)) {
    list.retired[name] = new Date(Date.parse(list.retired[name]) - snapshotsLib.KEEP_MS).toISOString();
  }
  fs.writeFileSync(mgr.paths.resolvedFile, JSON.stringify(list));
  await mgr.rebuildAndPublish();
  assert.equal(resolvedLib.readResolved(mgr.paths.resolvedFile).generation, list.generation, 'cleaning reloads nothing');
  assert.equal(fs.existsSync(first), false);
  assert.ok(fs.existsSync(second), 'the previous version always stays');
});

test('a repository whose clone cannot be deleted is removed all the same', async (t) => {
  const { mgr, key, clone } = await makeManager(t);
  const { rmSync } = fs;
  t.after(() => {
    fs.rmSync = rmSync;
  });
  fs.rmSync = (target, ...rest) => {
    if (target === clone) {
      throw Object.assign(new Error('EBUSY: the clone'), { code: 'EBUSY' });
    }
    return rmSync(target, ...rest);
  };
  await assert.rejects(mgr.removeRepository({ key }), /EBUSY/);
  fs.rmSync = rmSync;
  assert.deepEqual(idsOf(mgr), []);
  assert.deepEqual(fs.readdirSync(mgr.paths.snapshotsDir), []);
});

test('the published list describes the files of the snapshot, not those of the clone', async (t) => {
  if (process.platform === 'win32') {
    t.skip('no executable bit');
    return;
  }
  const command = (name) => `review/commands/${name}.md`;
  const text = (word) => `---\ndescription: ${word}\n---\n${word} body\n`;
  const { root, work, push, mgr } = await makeManager(t);
  for (const name of ['changed', 'added']) {
    writeFile(work, command(name), text(name === 'changed' ? 'old' : 'new'));
    fs.chmodSync(path.join(work, command(name)), 0o755);
    if (name === 'changed') {
      push({});
      await mgr.syncNow();
      const paused = (await mgr.getState()).pausedScripts.map((s) => s.id);
      await mgr.acceptPaused({ ids: paused });
    }
  }
  push({ [command('changed')]: text('new') });
  await mgr.syncNow();
  const state = await mgr.getState();
  assert.deepEqual(state.pausedScripts.map((s) => s.rel).sort(), ['commands/added.md', 'commands/changed.md']);
  const commands = state.plugins.find((p) => p.name === 'review').items.filter((i) => i.kind === 'command');
  assert.deepEqual(commands.map((i) => [i.name, i.published, i.held]), [['added', false, true], ['changed', true, true], ['review-pr', true, false]]);

  const { active, failed } = loadAll(mgr, root);
  assert.deepEqual(failed, []);
  assert.ok(active.skills.length > 0);
  assert.deepEqual(active.commands.map((c) => c.name).sort(), ['changed', 'review-pr']);
  const listed = resolvedLib.readResolved(mgr.paths.resolvedFile).items.find((i) => i.name === 'changed');
  assert.equal(listed.description, 'old');
  assert.equal(listed.id, 'team-test:review/commands/changed.md');
  assert.equal(active.commands.find((c) => c.name === 'changed').body, 'old body');
});

test('a list that cannot be read stops the publication, and a damaged one deletes no snapshot', async (t) => {
  const { root, mgr, key, clone } = await makeManager(t);
  writeFile(clone, 'review/skills/code-review/reference.md', '2');
  await mgr.rebuildAndPublish();
  const list = () => fs.readFileSync(mgr.paths.resolvedFile, 'utf8');
  const ids = () => fs.readdirSync(path.join(mgr.paths.snapshotsDir, key));
  const before = { list: list(), ids: ids() };
  assert.equal(before.ids.length, 2);

  const { readFileSync } = fs;
  t.after(() => {
    fs.readFileSync = readFileSync;
  });
  let failures = 0;
  fs.readFileSync = (file, ...rest) => {
    if (file === mgr.paths.resolvedFile && failures-- > 0) {
      throw Object.assign(new Error('EBUSY: the list'), { code: 'EBUSY' });
    }
    return readFileSync(file, ...rest);
  };
  failures = 1;
  await mgr.rebuildAndPublish();
  failures = Infinity;
  await assert.rejects(mgr.rebuildAndPublish(), (err) => err.code === 'busy' && /Nothing was published.*EBUSY/.test(err.message));
  assert.match(loadAll(mgr, root).failed[0].message, /EBUSY/);
  failures = 0;
  assert.deepEqual({ list: list(), ids: ids() }, before);

  fs.writeFileSync(mgr.paths.resolvedFile, before.list.slice(0, 40));
  assert.match(loadAll(mgr, root).failed[0].message, /is damaged/);
  await mgr.rebuildAndPublish();
  assert.deepEqual(ids().filter((id) => before.ids.includes(id)), before.ids);
  assert.deepEqual(Object.keys(JSON.parse(list()).retired).sort(), before.ids.map((id) => `${key}/${id}`).sort());
  assert.deepEqual(loadAll(mgr, root).failed, []);
});

test('a removal whose publication meets an invalid configuration deletes nothing and says so', async (t) => {
  const { mgr, key, clone, options } = await makeManager(t);
  const before = idsOf(mgr);
  const { openConfig } = configLib;
  configLib.openConfig = (where) => {
    const store = openConfig(where);
    return {
      ...store,
      update: async (mutate) => {
        await store.update(mutate);
        fs.writeFileSync(options.configFile, '{ bad');
      },
    };
  };
  const other = managerLib.createManager(options);
  configLib.openConfig = openConfig;
  await assert.rejects(other.removeRepository({ key }), (err) => err.code === 'config_invalid' && /Nothing was deleted/.test(err.message));
  assert.ok(fs.existsSync(clone));
  assert.deepEqual(idsOf(mgr), before);
});

// Makes `method` of fs throw EBUSY for the paths `matches` accepts, `times` times.
function failing(t, method, matches, times) {
  const original = fs[method];
  const restore = () => {
    fs[method] = original;
  };
  t.after(restore);
  let left = times;
  fs[method] = (file, ...rest) => {
    if (matches(String(file)) && left-- > 0) {
      throw Object.assign(new Error(`EBUSY: ${path.basename(String(file))}`), { code: 'EBUSY' });
    }
    return original(file, ...rest);
  };
  return restore;
}

test('a file that cannot be read while publishing drops no item', async (t) => {
  const { root, work, push, mgr, key } = await makeManager(t);
  const old = mgr.paths.snapshotsDir;
  const commands = () => loadAll(mgr, root).active.commands.map((c) => c.body);
  const before = { ids: idsOf(mgr), commands: commands(), id: resolvedLib.readResolved(mgr.paths.resolvedFile).snapshots[key] };
  assert.equal(before.commands.length, 1);
  const inNewSnapshot = (name) => (file) => file.startsWith(old) && !file.includes(before.id) && file.endsWith(name);

  push({ 'review/commands/review-pr.md': '---\ndescription: d\n---\nnew body\n' });
  let restore = failing(t, 'readFileSync', inNewSnapshot('review-pr.md'), Infinity);
  await mgr.syncNow();
  assert.deepEqual(idsOf(mgr), before.ids);
  assert.deepEqual(commands(), before.commands);
  const [row] = (await mgr.getState()).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /new snapshot.*EBUSY/);
  restore();

  // Held for a moment only: read again, and published.
  restore = failing(t, 'readFileSync', inNewSnapshot('review-pr.md'), 1);
  await mgr.rebuildAndPublish();
  restore();
  assert.deepEqual(idsOf(mgr), before.ids);
  assert.deepEqual(commands(), ['new body']);
  assert.equal((await mgr.getState()).repositories[0].error, '');

  // The same for the clone, where the list of a folder decides what a plugin has.
  assert.ok(fs.existsSync(work));
  restore = failing(t, 'readdirSync', (file) => file.startsWith(mgr.paths.reposDir) && file.endsWith('commands'), Infinity);
  await mgr.rebuildAndPublish();
  restore();
  assert.deepEqual(idsOf(mgr), before.ids);
});

test('a damaged list is an error of every repository in the settings page', async (t) => {
  const { root, mgr } = await makeManager(t);
  fs.writeFileSync(mgr.paths.resolvedFile, '{ "version": 1, "gen');
  const { failed } = loadAll(mgr, root);
  const [row] = (await mgr.getState({ failedRepos: failed })).repositories;
  assert.equal(row.kind, 'error');
  assert.match(row.error, /^Not loaded in this project: .*is damaged/);
});

test('a damaged list stops the publication when the snapshots cannot be listed', async (t) => {
  const { mgr, key, clone } = await makeManager(t);
  writeFile(clone, 'review/skills/code-review/reference.md', '2');
  await mgr.rebuildAndPublish();
  const ids = () => fs.readdirSync(path.join(mgr.paths.snapshotsDir, key));
  const before = ids();
  assert.equal(before.length, 2);
  fs.writeFileSync(mgr.paths.resolvedFile, '{');
  const restore = failing(t, 'readdirSync', (file) => file === path.join(mgr.paths.snapshotsDir, key), Infinity);
  await assert.rejects(mgr.rebuildAndPublish(), (err) => err.code === 'busy' && /Nothing was published.*EBUSY/.test(err.message));
  restore();
  assert.deepEqual(ids(), before);
  await mgr.rebuildAndPublish();
  assert.deepEqual(ids().filter((id) => before.includes(id)), before);
});
