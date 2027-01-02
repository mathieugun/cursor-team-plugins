'use strict';

// The scenario `temporary` of opencode-live-test.js: temporary additions in the real OpenCode Desktop. What two projects,
// command-line chats on the app's server and a server of their own have, after a location reload, after the app was quit and
// opened again, and after its server was killed. Its tools come from that script.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SKILL = (name, text) => `---\nname: ${name}\ndescription: ${name} described.\n---\n${text}\n`;
const REVIEW = 'team:review';
const CODE = `${REVIEW}/skills/code-review`;
const SECURITY = `${REVIEW}/skills/security-check`;
const LINT = `${REVIEW}/opencode/mcp/lint`;
const AGENT = `${REVIEW}/opencode/agents/reviewer.md`;
const OTHER_CODE = 'other:review/skills/code-review';
const TEAM_SKILLS = ['code-review', 'security-check', 'write-readme', 'profile', 'late'];

async function temporaryScenario(tools) {
  const {
    step, root, data, team, other, work, service, project: A, secondProject: B, serverText, commitAndPush, convertedRecord, serversFile,
    serversOf, startsIn, until, delay, launch, quit, start, model, client, freePort, reloadsNoted, killServer,
  } = tools;
  let { drive } = tools;
  const serverLog = path.join(root, 'servers.log');
  const read = (rel) => fs.readFileSync(path.join(data, rel), 'utf8');
  const setupText = () => read('setup.json');
  const acceptedText = () => fs.readdirSync(path.join(data, 'accepted')).sort().map((f) => read(path.join('accepted', f))).join('\n');
  const state = (dir) => service().rpc('getState', dir);
  const keyOf = async (dir) => (await state(dir)).project.key;
  const send = async (dir, method, input = {}) => service().rpc(method, dir, { project: await keyOf(dir), ...input });
  const labels = async () => (await drive.nodes()).map((n) => n.label || '');
  const row = (pattern) => until(`a row ${pattern}`, async () => (await labels()).find((l) => pattern.test(l)));
  const gone = (pattern) => until(`no row ${pattern}`, async () => !(await labels()).some((l) => pattern.test(l)));
  const click = async (pattern, options) => drive.click(await row(pattern), options);
  const shot = async (name) => {
    const broken = (await labels()).find((l) => /earlier render|is not a function|undefined/.test(l));
    assert.equal(broken, undefined, name);
    await drive.screenshot(path.join(root, `${name}.png`));
  };
  // The team skills that OpenCode itself lists in a project, on the app's server or another one.
  const skills = async (dir, server = service()) =>
    (await server.get('/api/skill', dir)).map((s) => s.name).filter((n) => TEAM_SKILLS.includes(n)).sort();
  const hasSkills = (dir, wanted) => until(`${path.basename(dir)} has ${wanted}`, async () =>
    JSON.stringify(await skills(dir)) === JSON.stringify([...wanted].sort()));
  const entries = async (dir) => (await state(dir)).setup.temporary.entries;
  const add = async (dir, source) => {
    const { token } = await send(dir, 'previewTemporary', { source });
    return send(dir, 'addTemporary', { source, token });
  };
  const repoKey = async (name) => (await state(A)).repositories.find((r) => r.name === name).key;
  const itemOf = async (dir, id) => (await state(dir)).plugins.flatMap((p) => [...p.items, ...p.unsupported]).find((i) => i.id === id);
  const sync = () => service().rpc('syncNow', A);
  const market = (list) => {
    const rel = '.cursor-plugin/marketplace.json';
    const value = JSON.parse(fs.readFileSync(path.join(work, rel), 'utf8'));
    return { [rel]: `${JSON.stringify({ ...value, teamPresets: list }, null, 2)}\n` };
  };
  const openChat = async (title) => {
    await drive.click('Home');
    await drive.click(title);
  };
  // A command-line chat on a server. Returns what the model was sent.
  const chat = async (dir, text, { address, password }) => {
    const before = model.requests.length;
    const session = start(['run', '--server', address, '--model', 'fake/fake', '--format', 'json', text], { OPENCODE_PASSWORD: password }, dir);
    await until(`the chat "${text}" ends`, () => session.ended(), 30000);
    const sent = model.requests.slice(before).filter((r) => r.tools?.length > 0).map((r) => JSON.stringify(r.messages)).join('\n');
    assert.ok(sent.includes(text), `the message reached the model: ${session.output()}`);
    return sent;
  };
  const appServer = () => {
    const { url, password, pid } = JSON.parse(fs.readFileSync(path.join(root, 'home', '.local', 'state', 'opencode', 'service.json'), 'utf8'));
    return { address: url, password, pid };
  };

  const presets = (more = []) => market({
    debugging: { description: 'For incidents', enable: ['review/skills/code-review', 'review/skills/security-check', 'docs/skills/write-readme', ...more] },
    performance: { enable: ['docs/skills/write-readme', 'docs/skills/profile'] },
  });
  commitAndPush(work, {
    ...presets(),
    'docs/skills/profile/SKILL.md': SKILL('profile', 'PROFILE'),
    'review/scripts/server.js': serverText,
    'review/opencode/mcp.json': serversFile({
      lint: { type: 'local', command: [process.execPath, '${CURSOR_PLUGIN_ROOT}/scripts/server.js', serverLog, 'v1'] },
    }),
    'review/opencode/converted.json': convertedRecord(work, ['lint']),
  }, 'team presets, a skill and a server');

  await step('both projects start: A has a skill, and excludes another one', async () => {
    await drive.click('Enable');
    await until('the plugin runs in both', async () => (await Promise.all([A, B].map((dir) => state(dir).catch(() => null)))).every(Boolean));
    for (const url of [team, other]) {
      await service().rpc('addRepository', A, { url });
    }
    await send(A, 'toggleItem', { id: REVIEW, checked: true });
    for (const id of [SECURITY, LINT, AGENT]) {
      await send(A, 'toggleItem', { id, checked: false });
    }
    await hasSkills(A, ['code-review']);
    await hasSkills(B, []);
    for (const [title, directory] of [['Chat A', A], ['Chat B', B]]) {
      await service().post('/api/session', { title, location: { directory } });
    }
    await openChat('Chat A');
    await drive.press(',', { super: true });
    await drive.click('Team Plugins', { role: 'tab' });
    await drive.click('Open as panel');
    await row(/^Add temporarily…/);
    await shot('none');
  });

  const setupBefore = setupText();
  const acceptedBefore = acceptedText();
  const nothingSaved = () => {
    assert.equal(setupText(), setupBefore, 'no choice was saved');
    assert.equal(acceptedText(), acceptedBefore, 'no code was accepted');
  };

  await step('a team preset without code is found by the keyboard and added at once, in A only, and nothing is saved', async () => {
    await click(/^Add temporarily…/);
    await drive.see('command line included');
    await row(/^debugging, \+2 items/);
    await row(/^Available to add$/);
    await shot('picker');
    await drive.call('ui.type', { text: 'incident no such' });
    await gone(/^debugging/);
    for (let i = 0; i < ' no such'.length; i++) {
      await drive.press('backspace');
    }
    for (let i = 0; i < 'incident'.length; i++) {
      await drive.press('backspace');
    }
    await drive.call('ui.type', { text: 'debugging' });
    await row(/^debugging/);
    await drive.press('tab');
    await drive.press('enter');
    await hasSkills(A, ['code-review', 'security-check', 'write-readme']);
    await hasSkills(B, []);
    await row(/^Temporary, 1/);
    await row(/^debugging, 3 items · /);
    await shot('added');
    nothingSaved();
    const list = JSON.parse(read('resolved.json'));
    assert.ok(!list.items.some((i) => [SECURITY, 'team:docs/skills/write-readme'].includes(i.id)), 'the publication activates nothing of it');
    assert.ok(!list.local.length);
  });

  await step('a search finds a name also where it is blocked: the keyboard adds the active one, which is then not offered again', async () => {
    await send(A, 'removeTemporary', { ids: null });
    await hasSkills(A, ['code-review']);
    await click(/^Add temporarily…/);
    await drive.see('command line included');
    await drive.call('ui.type', { text: 'code-review' });
    await row(/^Available to add$/);
    await row(/^Review \(test\), .*Name already used: code-review/);
    await row(/^Can't come on now$/);
    await row(/^code-review, .*Same name as team:review\/skills\/code-review$/);
    await row(/^Already active$/);
    await row(/^code-review, Already active/);
    await shot('search');
    await drive.press('tab');
    await drive.press('down');
    await drive.press('down');
    await drive.press('enter');
    await until('it is listed', async () => (await entries(A)).length === 1);
    assert.deepEqual((await entries(A))[0].items.map((i) => i.id), [CODE]);
    const offered = (await send(A, 'listTemporary')).rows.map((r) => r.source.id);
    assert.ok(!offered.includes(CODE) && offered.includes(OTHER_CODE));
    await send(A, 'toggleItem', { id: CODE, checked: false });
    await delay(500);
    assert.deepEqual(await skills(A), ['code-review'], 'it stays without its tick');
    await send(A, 'resetChoices', { id: CODE });
    await send(A, 'removeTemporary', { ids: null });
    await add(A, { kind: 'team', repoKey: await repoKey('team'), name: 'debugging' });
    await hasSkills(A, ['code-review', 'security-check', 'write-readme']);
    nothingSaved();
  });

  await step('two additions overlap: each tool once, and removing one leaves what the other gives', async () => {
    await add(A, { kind: 'team', repoKey: await repoKey('team'), name: 'performance' });
    await hasSkills(A, ['code-review', 'security-check', 'write-readme', 'profile']);
    await row(/^Temporary, 2/);
    await row(/^Clear all temporary additions$/); // from two additions on
    const [debugging] = await entries(A);
    await drive.pointer(`temporary:${debugging.id}`, 'right');
    await delay(500);
    await shot('entry-menu');
    await drive.click('Remove temporary addition', { role: 'menuitem' });
    await hasSkills(A, ['code-review', 'write-readme', 'profile']);
    nothingSaved();
    await send(A, 'keepTemporary', { id: 'team:docs/skills/profile' });
    await click(/^Remove temporary addition /); // the button of the only one that is left
    await hasSkills(A, ['code-review', 'profile']);
    assert.ok((await state(A)).project.choices.excluded.includes(SECURITY), 'its exclusion stays');
    await row(/^Add temporarily…/);
    await gone(/^Temporary/);
    await send(A, 'resetChoices', { id: 'team:docs/skills/profile' });
    await hasSkills(A, ['code-review']);
    nothingSaved();
  });

  await step('a server is shown first: Cancel adds nothing, the confirmation starts it in A only', async () => {
    const starts = startsIn(serverLog).length;
    const lint = async () => {
      await click(/^Add temporarily…/);
      await drive.see('command line included');
      await drive.call('ui.type', { text: 'lint' });
      await click(/^lint, .*MCP server/);
      await row(/^MCP server lint/);
    };
    await lint();
    await shot('look');
    await drive.press('escape');
    await gone(/^MCP server lint/);
    assert.deepEqual(await entries(A), []);
    assert.equal(startsIn(serverLog).length, starts);
    await lint();
    await drive.click('Add temporarily');
    await until('it runs', async () => (await serversOf(service(), A)).lint === 'connected');
    assert.deepEqual(await serversOf(service(), B), {});
    assert.equal(startsIn(serverLog).length, starts + 1);
    nothingSaved();
    await send(A, 'removeTemporary', { ids: null });
    await until('it stopped', async () => (await serversOf(service(), A)).lint === undefined);
  });

  await step('an equal name: the everyday skill keeps it, and the addition takes it once that one is unticked', async () => {
    const skillPath = async () => (await service().get('/api/skill', A)).find((s) => s.name === 'code-review')?.path || '';
    const everyday = await skillPath();
    const rows = (await send(A, 'listTemporary')).rows.find((r) => r.source.id === OTHER_CODE);
    assert.deepEqual([rows.section, rows.items, rows.skipped.length], ['Can\'t come on now', 0, 1], JSON.stringify(rows));
    await add(A, { kind: 'item', repoKey: await repoKey('other'), id: OTHER_CODE });
    await until('it is listed', async () => (await entries(A)).length === 1);
    assert.equal(await skillPath(), everyday);
    assert.equal((await itemOf(A, OTHER_CODE)).loaded, false);
    await shot('same-name');
    await send(A, 'toggleItem', { id: CODE, checked: false });
    await until('the other one is there', async () => ![everyday, ''].includes(await skillPath()));
    await send(A, 'resetChoices', { id: CODE });
    await until('the everyday one is back', async () => await skillPath() === everyday);
    await send(A, 'removeTemporary', { ids: null });
    nothingSaved();
  });

  await step('a held agent waits for its review, and neither adding, ticking its plugin nor clearing accepts it', async () => {
    const file = 'review/opencode/agents/reviewer.md';
    commitAndPush(work, { [file]: fs.readFileSync(path.join(work, file), 'utf8').replace('REVIEWER PROMPT', 'CHANGED PROMPT') }, 'change the agent');
    await sync();
    const accepted = acceptedText();
    await add(A, { kind: 'item', repoKey: await repoKey('team'), id: AGENT });
    await until('it waits', async () => (await itemOf(A, AGENT)).paused);
    await row(/^Needs attention, /);
    await shot('held');
    await send(A, 'toggleItem', { id: REVIEW, checked: true });
    assert.equal(acceptedText(), accepted, 'a tick of its plugin accepts nothing');
    const system = async () => (await service().get('/api/agent', A)).find((a) => (a.id || a.name) === 'reviewer')?.system || '';
    assert.doesNotMatch(await system(), /CHANGED PROMPT/);
    await service().rpc('acceptPaused', A, { ids: [AGENT] });
    await until('it runs', async () => /CHANGED PROMPT/.test(await system()));
    await send(A, 'removeTemporary', { ids: null });
    fs.writeFileSync(path.join(data, 'setup.json'), setupBefore);
    await sync();
    await hasSkills(A, ['code-review']);
  });

  const acceptedNow = acceptedText();
  const debugging = async () => add(A, { kind: 'team', repoKey: await repoKey('team'), name: 'debugging' });
  const DEBUGGING = ['code-review', 'security-check', 'write-readme'];
  const UPDATED_DEBUGGING = [...DEBUGGING, 'late'];

  await step('a chat in A has it, also from the command line; one in B and one on another server don\'t', async () => {
    await debugging();
    await hasSkills(A, DEBUGGING);
    const has = (sent) => sent.includes('security-check described') || sent.includes('security-check');
    assert.ok(has(await chat(A, 'first chat in A', appServer())));
    assert.ok(has(await chat(A, 'second chat in A', appServer())));
    assert.ok(!has(await chat(B, 'chat in B', appServer())));
    const child = start(['serve', '--port', String(await freePort())]);
    try {
      const [, address] = await until('the other server starts', () => /listening on (\S+)/.exec(child.output()));
      const [, password] = await until('its password', () => /server password (\S+)/.exec(child.output()));
      const independent = client(address, password);
      await until('the plugin runs there', () => independent.rpc('reload', A).catch(() => null));
      assert.deepEqual(await skills(A, independent), ['code-review']);
      assert.ok(!has(await chat(A, 'chat on another server', { address, password })));
    } finally {
      child.kill();
    }
    assert.equal(setupText(), setupBefore);
  });

  await step('the team changes the preset: nothing more comes on', async () => {
    commitAndPush(work, { ...presets(['docs/skills/late']), 'docs/skills/late/SKILL.md': SKILL('late', 'LATE') }, 'a new skill in the preset');
    await sync();
    await until('the catalog has it', () => itemOf(A, 'team:docs/skills/late'));
    await delay(500);
    assert.deepEqual(await skills(A), DEBUGGING);
  });

  await step('it survives location reloads, in A only, and then one tick reloads its own project once', async () => {
    for (let i = 0; i < 3; i++) {
      await service().post('/api/location/reload', {}, B);
      await until('both are back', async () => (await Promise.all([A, B].map((dir) => state(dir).catch(() => null)))).every(Boolean));
    }
    await hasSkills(A, DEBUGGING);
    assert.deepEqual(await skills(B), []);
    await delay(1000);
    const before = reloadsNoted().length;
    await send(B, 'toggleItem', { id: 'team:docs/skills/profile', checked: true });
    await hasSkills(B, ['profile']);
    await delay(500);
    assert.deepEqual(reloadsNoted().slice(before), [B]);
    await send(B, 'resetChoices', {});
    await hasSkills(B, []);
  });
  const setupAfterTick = setupText();

  await step('Clear all during a sync takes it out, and nothing brings it back', async () => {
    const syncs = [sync(), sync(), sync()];
    await send(A, 'removeTemporary', { ids: null });
    assert.deepEqual(await skills(A), ['code-review']);
    await Promise.all(syncs);
    await delay(1000);
    assert.deepEqual(await skills(A), ['code-review']);
    assert.deepEqual(await entries(A), []);
    await debugging();
    await hasSkills(A, UPDATED_DEBUGGING);
  });

  await step('Desktop is stopped and opened again: the same server kept it', async () => {
    const { pid } = appServer();
    await quit();
    await hasSkills(A, UPDATED_DEBUGGING);
    drive = await launch();
    assert.equal(appServer().pid, pid);
    await openChat('Chat A');
    await until('the panel', async () => {
      if ((await labels()).some((l) => /^Temporary, 1/.test(l))) {
        return true;
      }
      if (!(await labels()).some((l) => l === 'My setup, open')) {
        await drive.press(',', { super: true });
        await drive.click('Team Plugins', { role: 'tab' });
        await drive.click('Open as panel');
      }
      return false;
    });
    await row(/^debugging, 4 items · /);
    await shot('again');
  });

  await step('the server is killed: the app starts another, without it, and the everyday choices are as they were', async () => {
    const stopped = killServer();
    await until('Desktop starts a new server', async () => (await state(A).catch(() => null)) && appServer().pid !== stopped, 30000);
    await until('another server runs the plugin', async () => (await state(A).catch(() => null))?.setup, 30000);
    await hasSkills(A, ['code-review']);
    assert.deepEqual(await entries(A), []);
    await gone(/^Temporary/);
    assert.equal(setupText(), setupAfterTick);
    assert.equal(acceptedText(), acceptedNow);
    await shot('restarted');
  });
}

module.exports = { temporaryScenario };
