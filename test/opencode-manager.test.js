'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pausing = require('../lib/pausing');
const repos = require('../lib/repos');
const configLib = require('../opencode/config');
const managerLib = require('../opencode/manager');
const resolvedLib = require('../opencode/resolved');
const snapshotsLib = require('../opencode/snapshots');
const { tmpDir, rmDir, writeFile, git } = require('./helpers');
const { cachedTestRepo, commitAs, pluginDirOf, readLf, makeManager, openPlugin, inProject, choicesOf, writeDefault, PROJECT } = require('./opencode-helpers');

test('manager end-to-end: add, script-only baseline, selection, pause, diff, accept, invalid config, remove, CLI load', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));

  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);
  // Add an initial script to review/scripts/check.sh so baseline captures it.
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v1\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'add initial script');
  git(['push', '-q', 'origin', 'main'], workClone);

  const cfgFile = path.join(root, 'cfg', 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const events = [];
  const mgr = inProject(managerLib.createManager({
    configFile: cfgFile,
    dataDir,
    env: { GIT_AUTHOR_NAME: 'Me', GIT_AUTHOR_EMAIL: 'me@example.com' },
    home: path.join(root, 'home'),
    onStateChanged: (gen) => events.push(gen),
  }));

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
  const cfgAfterIndividual = choicesOf(dataDir);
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
  const agentsAdded = [];
  const promptCalls = [];
  const pluginHandle = await openPlugin(
    {
      location: { directory: path.join(root, 'proj') },
      command: { list: async () => [], transform: (fn) => fn({ add: (c) => addedCommands.push(c) }), reload: async () => {} },
      skill: { transform: (fn) => fn({ list: () => [], add: (s) => addedSkills.push(s) }), reload: async () => {} },
      agent: {
        transform: (fn) => fn({ list: () => [], get: () => undefined, update: (name) => agentsAdded.push(name) }),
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
  assert.deepEqual(agentsAdded, [], 'an agent without an OpenCode version is not added, even with its whole plugin on');

  // Command execute submits expanded text via ctx.session.prompt.
  const cmd = addedCommands.find((c) => c.name === 'review-pr');
  await cmd.execute({ sessionID: 's1', prompt: { text: '/review-pr 99' }, delivery: 'user' });
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0].sessionID, 's1');
  assert.ok(promptCalls[0].text.includes('99'));

  await pluginHandle.dispose();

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
  assert.equal(configLib.readConfig(cfgFile).config.repositories.length, 0);
  assert.ok(choicesOf(dataDir).enabled.length > 0, 'enabled IDs must be preserved on remove');
  assert.ok(events.length > 0);
});

test('addRepository refuses credentials and invalid URLs before any write or git call, and rejects duplicates', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));

  await assert.rejects(() => mgr.addRepository({ url: 'relative/path' }), (e) => e.code === 'validation');
  await assert.rejects(() => mgr.addRepository({ url: '-bad' }), (e) => e.code === 'validation');

  for (const url of ['https://user:SECRET@h.invalid/team.git', ' https://SECRET@h.invalid/team.git', 'https://user:SEC/RET@h.invalid/team.git']) {
    for (const branch of ['', 'topic', '..bad']) {
      await assert.rejects(
        () => mgr.addRepository({ url, branch }),
        (e) => e.code === 'validation' && /has a user name or a password/.test(e.message) && !/SEC|RET/.test(e.message),
      );
    }
  }
  // git runs in the storage folder, made just before the first call
  assert.deepEqual(fs.readdirSync(root), [], 'no configuration, no storage folder');

  // `git@` and an ordinary HTTPS URL are saved as typed (nothing answers there)
  for (const url of ['https://127.0.0.1:1/org/team.git', 'ssh://git@127.0.0.1:1/org/second.git']) {
    assert.ok((await mgr.addRepository({ url })).key);
    assert.equal(configLib.readConfig(cfgFile).config.repositories.at(-1), url);
  }
  await assert.rejects(
    () => mgr.addRepository({ url: 'https://127.0.0.1:1/org/team' }),
    (e) => e.code === 'validation' && /already configured/.test(e.message),
  );
});

test('an address that is wrong is kept, and its answer says why, without a user name or password', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const cfgFile = path.join(root, 'team-plugins.json');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir: path.join(root, 'data'), home: path.join(root, 'home') }));

  const wrong = path.join(root, 'nothing.git').split(path.sep).join('/');
  const added = await mgr.addRepository({ url: wrong });
  assert.deepEqual(added.results.map((r) => [r.key, r.kind]), [[added.key, 'error']]);
  assert.match(added.results[0].message, /nothing\.git/);
  assert.equal(configLib.readConfig(cfgFile).config.repositories.length, 1);

  // one with a user name or password, written by hand, is never synced: no message can have them
  writeFile(root, 'team-plugins.json', JSON.stringify({ repositories: ['https://user:SECRET@127.0.0.1:1/org/team.git'] }));
  const synced = await mgr.syncNow();
  assert.deepEqual([synced.results, Boolean(synced.configError)], [[], true]);
  assert.doesNotMatch(JSON.stringify(synced), /SECRET/);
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
  assert.deepEqual(Object.keys(def.methods).sort(), Object.keys(handlers).sort(), 'OpenCode refuses a call that isn\'t declared');
  const fakeErr = (type, message) => Object.assign(new Error(message), { type });
  await assert.rejects(
    () => handlers.addRepository({ url: '' }, { error: fakeErr }),
    (err) => err.type === 'validation' && !err.message.includes('SECRET'),
  );
});

test('opencode/index fans out reload across sibling project instances sharing dataDir', async (t) => {
  const root = tmpDir();
  t.after(() => rmDir(root));
  const remote = cachedTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const managedDir = path.join(root, 'managed');
  fs.mkdirSync(home, { recursive: true });

  const makeMockCtx = (dir) => {
    const events = [];
    const reloads = { skill: 0, command: 0 };
    let rpcHandlers = null;
    const transforms = {};
    const editor = { add: () => {}, list: () => [] };
    const part = (name) => ({
      transform: async (fn) => {
        transforms[name] = fn;
        fn(editor);
      },
      reload: async () => {
        reloads[name]++;
        transforms[name](editor);
      },
    });
    const ctx = {
      location: { directory: dir },
      skill: part('skill'),
      command: { list: async () => [], ...part('command') },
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

  writeDefault(dataDir, { enabled: ['team-test:review'] }); // what the sibling must be given
  const instA = makeMockCtx(path.join(root, 'proj-a'));
  const instB = makeMockCtx(path.join(root, 'proj-b'));
  const handleA = await openPlugin(instA.ctx, { configFile: cfgFile, dataDir, home, managedDir });
  const handleB = await openPlugin(instB.ctx, { configFile: cfgFile, dataDir, home, managedDir });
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
  await instA.getHandlers().toggleItem({ project: PROJECT, id: review.id, checked: true }, {});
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
  const remote = cachedTestRepo(path.join(root, 'team.git'));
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
  const handle = await openPlugin(ctx, {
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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);
  writeFile(workClone, 'review/scripts/check.sh', '#!/bin/sh\necho v1\n');
  commitAs(workClone, 'Alice', 'alice@example.com', 'v1');
  git(['push', '-q', 'origin', 'main'], workClone);

  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));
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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));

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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));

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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const mgrA = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home }));
  const mgrB = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home }));

  await mgrA.addRepository({ url: bareRepo });
  const st = await mgrA.getState();
  const reviewId = st.plugins.find((p) => p.name === 'review').id;
  const docsId = st.plugins.find((p) => p.name === 'docs').id;

  // Run concurrent mutations across two independent manager instances.
  await Promise.all([
    mgrA.toggleItem({ id: reviewId, checked: true }),
    mgrB.toggleItem({ id: docsId, checked: true }),
  ]);

  const finalCfg = choicesOf(dataDir);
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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);

  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));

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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const workClone = path.join(root, 'work');
  git(['clone', '-q', bareRepo, workClone], root);

  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));

  await mgr.addRepository({ url: bareRepo });
  const st0 = await mgr.getState();
  const docs = st0.plugins.find((p) => p.name === 'docs');
  assert.equal(docs.items.length, 1);
  const soleSkillId = docs.items[0].id;

  await mgr.toggleItem({ id: soleSkillId, checked: true });
  const cfg = choicesOf(dataDir);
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
  const bareRepo = cachedTestRepo(path.join(root, 'team.git'));
  const cfgFile = path.join(root, 'team-plugins.json');
  const dataDir = path.join(root, 'data');
  const mgr = inProject(managerLib.createManager({ configFile: cfgFile, dataDir, home: path.join(root, 'home') }));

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
  const badRemote = cachedTestRepo(path.join(root, 'bad.git'), { name: 'bad' });
  const goodRemote = cachedTestRepo(path.join(root, 'good.git'), { name: 'good' });
  const mgr = inProject(managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  }));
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
  const mgr = inProject(managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  }));
  const bad = await mgr.addRepository({ url: cachedTestRepo(path.join(root, 'bad.git'), { name: 'bad' }) });
  await mgr.addRepository({ url: cachedTestRepo(path.join(root, 'good.git'), { name: 'good' }) });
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
  const remote = cachedTestRepo(path.join(root, 'team.git'));
  const work = path.join(root, 'work');
  git(['clone', '-q', remote, work], root);
  writeFile(work, 'review/scripts/mine.sh', 'echo mine 1\n');
  writeFile(work, 'review/scripts/theirs.sh', 'echo theirs 1\n');
  commitAs(work, 'Alice', 'alice@example.com', 'scripts');
  git(['push', '-q', 'origin', 'main'], work);
  const mgr = inProject(managerLib.createManager({
    configFile: path.join(root, 'team-plugins.json'), dataDir: path.join(root, 'data'), home: path.join(root, 'home'),
  }));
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
