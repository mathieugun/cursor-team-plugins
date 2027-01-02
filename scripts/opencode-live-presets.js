'use strict';

// The scenario `presets` of opencode-live-test.js: personal presets and team starting points in the real OpenCode Desktop, with two
// projects open and a third one that chose nothing. Its tools come from that script.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ALWAYS = 'other:review/rules/always.mdc';
const TICKETS = 'team:review/opencode/mcp/tickets';
const HOOKS = { version: 1, hooks: { stop: [{ command: 'echo HOOK' }] } };

async function presetScenario(tools) {
  const {
    step, drive, root, data, team, other, work, service, project: A, secondProject: B, secret, serverText,
    commitAndPush, convertedRecord, serversFile, serversOf, startsIn, until, delay, run,
  } = tools;
  const setupFile = path.join(data, 'setup.json');
  const serverLog = path.join(root, 'servers.log');
  const file = (name) => (fs.existsSync(path.join(data, name)) ? fs.readFileSync(path.join(data, name), 'utf8') : '');
  const setup = () => JSON.parse(file('setup.json') || '{"presets":[],"projects":{}}'); // written by the first change
  const preset = (name) => setup().presets.find((p) => p.name === name);
  const state = (dir) => service().rpc('getState', dir);
  const nodes = () => drive.nodes();
  const labels = async () => (await nodes()).map((n) => n.label || '');
  const seen = async (text) => (await labels()).some((label) => label.includes(text));
  const gone = (text) => until(`"${text}" is gone`, async () => !(await seen(text)));
  const names = async (route, dir) => (await service().get(route, dir)).map((i) => i.name);
  const skills = async (dir) => (await names('/api/skill', dir)).filter((n) => ['code-review', 'security-check', 'write-readme', 'late'].includes(n)).sort();
  const shot = (name) => drive.screenshot(path.join(root, `${name}.png`));
  // A change of the setup made by the user in another window.
  const save = async (dir, action) => {
    const { key } = (await state(dir)).project || {};
    const { token } = await service().rpc('previewPreset', dir, { project: key, action });
    return service().rpc('savePreset', dir, { project: key, action, token });
  };
  // Everything that a cancelled or refused action must leave as it is.
  const kept = () => ['setup.json', 'resolved.json'].map(file);
  const teamFiles = (version) => ({
    'review/opencode/mcp.json': serversFile({
      lint: { type: 'local', command: [process.execPath, '${CURSOR_PLUGIN_ROOT}/scripts/server.js', serverLog, version] },
      tickets: { type: 'remote', url: 'http://127.0.0.1:9/tickets', headers: { 'x-token': '${env:TICKETS_TOKEN}' } },
    }),
  });
  const market = (list) => {
    const rel = '.cursor-plugin/marketplace.json';
    const value = JSON.parse(fs.readFileSync(path.join(work, rel), 'utf8'));
    return { [rel]: `${JSON.stringify({ ...value, teamPresets: list }, null, 2)}\n` };
  };

  commitAndPush(work, {
    ...teamFiles('v1'), ...market({ backend: { description: 'For the services', enable: ['review'] } }),
    'review/scripts/server.js': serverText, 'review/hooks/hooks.json': JSON.stringify(HOOKS),
    'review/rules/scoped.mdc': '---\nglobs: "*.go"\n---\nGO RULE\n',
    'review/opencode/converted.json': convertedRecord(work, ['lint', 'tickets']),
  }, 'servers, hooks and a team preset');
  const otherWork = path.join(root, 'other-work');
  run('git', ['clone', '-q', other, otherWork]);
  commitAndPush(otherWork, { 'review/rules/always.mdc': '---\nalwaysApply: true\n---\nOTHER RULE\n' }, 'an always-applied rule');

  const addRepository = async (url) => {
    const add = await until('a way to add a repository', async () => (
      (await drive.nodes()).find((n) => n.role === 'button' && ['Add repository', 'Add a repository'].includes(n.label))
    ));
    await drive.call('ui.click', { target: add.element, x: 4, y: 4 });
    if (add.label === 'Add a repository') {
      await drive.click('Team repository…', { role: 'menuitem' });
    }
    await drive.answer('Add team repository', url);
    await drive.answer('Branch (optional)', '');
  };
  const openSettings = async () => {
    await until('the settings open', async () => {
      await drive.press(',', { super: true });
      await delay(500);
      return (await nodes()).some((n) => n.role === 'tab' && n.label === 'About');
    });
    await drive.click('Team Plugins', { role: 'tab' });
    await drive.see('Open as panel');
  };
  const closeSettings = async () => {
    await drive.press('escape');
    await gone('Update interval');
  };
  // The element whose label starts with the text: rows say more after their name.
  const clickRow = async (start, role = 'button') => {
    const { label } = await until(`the row ${start}`, async () => (await nodes()).find((n) => n.role === role && (n.label || '').startsWith(start)));
    await drive.click(label, { role });
  };

  await step('a repository with presets offers them once it is added, and Skip chooses nothing', async () => {
    await drive.click('Enable');
    await openSettings();
    await addRepository(team);
    await drive.see('Presets of team');
    await shot('offer');
    await drive.click('Skip');
    await gone('Presets of team');
    await addRepository(other);
    await drive.see('other, up to date');
    await delay(1000);
    assert.equal(await seen('Presets of other'), false, 'it has none');
    assert.deepEqual([Object.keys(setup().projects), await skills(A)], [[], []]);
  });

  await step('a team preset shows what OpenCode uses and what it leaves out, and a personal copy turns nothing on', async () => {
    await clickRow('backend');
    await drive.see('For the services');
    for (const text of ['code-review', 'reviewer', 'lint', 'scoped', 'hooks']) {
      await drive.see(text);
    }
    await shot('team-preset');
    await clickRow('code-review');
    await drive.see('Back');
    await shot('file');
    await drive.click('Back');
    await drive.click('Make a personal copy…');
    await drive.answer('Make a personal copy', '');
    await drive.see('Only the items of today');
    await shot('copy');
    assert.equal(await seen(secret), false);
    const before = kept();
    await drive.click('Back');
    assert.deepEqual(kept(), before);
    await drive.click('Make a personal copy…');
    await drive.answer('Make a personal copy', '');
    await drive.see('Only the items of today');
    await drive.click('Save');
    const copy = await until('the copy', () => preset('backend'));
    assert.ok(!copy.enabled.includes('team:review') && copy.enabled.includes(TICKETS) && !copy.enabled.some((id) => /scoped|style|hooks/.test(id)), copy.enabled.join());
    assert.deepEqual([setup().projects, await skills(A)], [{}, []]);
  });

  await step('the preset takes a rule of another repository and loses a server, after a last look', async () => {
    await clickRow('backend, 8 items');
    await drive.see('Follow new items of team:review');
    await shot('editor');
    await drive.click('tickets · MCP server', { role: 'checkbox' });
    await drive.click('Filter', { role: 'textbox' });
    await drive.call('ui.type', { text: 'other:' }); // both repositories have a rule of this name
    await until('the list is filtered', async () => !(await seen('Follow new items of team:review')));
    await drive.click('always · rule', { role: 'checkbox' });
    await drive.click('Save…');
    await drive.see('Turns');
    await shot('edit-last-look');
    assert.ok(preset('backend').enabled.includes(TICKETS), 'not saved yet');
    await drive.click('Save');
    await until('it is saved', () => preset('backend').enabled.includes(ALWAYS));
    assert.equal(preset('backend').enabled.includes(TICKETS), false);
  });

  await step('it is used in one project from its panel, with a last look, and in the other', async () => {
    await service().post('/api/session', { title: 'Presets', location: { directory: A } });
    await closeSettings();
    await drive.click('Home');
    await drive.click('Presets');
    await openSettings();
    await drive.click('Open as panel');
    await drive.pointer('start-preset', 'left'); // nothing is chosen in A
    await until('the picker', async () => (await nodes()).some((n) => n.role === 'dialog' || (n.label || '').startsWith('Preset for')));
    await shot('picker');
    await clickRow('backend', 'option');
    await drive.see('Use in this project');
    await shot('use-last-look');
    await drive.see('lint');
    assert.deepEqual(await skills(A), []);
    await drive.click('Use in this project');
    await until('A has it', async () => (await skills(A)).length === 2);
    await until('its server runs', async () => (await serversOf(service(), A)).lint === 'connected');
    assert.deepEqual([await skills(B), await serversOf(service(), B)], [[], {}]);
    await until('the plugin runs in B', () => state(B).catch(() => null));
    await save(B, { type: 'use', id: preset('backend').id });
    await until('B has it', async () => (await skills(B)).length === 2);
    assert.equal('tickets' in (await serversOf(service(), A)), false);
    assert.ok(startsIn(serverLog).every((one) => one.version === 'v1'));
    await shot('panel');
  });

  const sync = async () => {
    await service().rpc('syncNow', A);
    await delay(1500);
  };
  await step('later changes of the team\'s list and new items don\'t change the copy; a changed server waits, also after a switch', async () => {
    const copy = JSON.stringify(preset('backend'));
    commitAndPush(work, {
      ...market({ backend: { description: 'Changed', enable: ['docs'] } }), ...teamFiles('v2'),
      'review/skills/late/SKILL.md': '---\nname: late\ndescription: Arrived later.\n---\nLATE\n',
    }, 'change the list and the server, and add a skill');
    await sync();
    await until('the server waits', async () => (await state(A)).plugins.flatMap((p) => p.items).find((i) => i.name === 'lint')?.paused);
    assert.equal(JSON.stringify(preset('backend')), copy);
    assert.deepEqual(await skills(A), ['code-review', 'security-check']);
    await save(A, { type: 'use', id: null });
    await until('the default is empty', async () => (await skills(A)).length === 0);
    await save(A, { type: 'use', id: preset('backend').id });
    await until('A has it again', async () => (await skills(A)).length === 2);
    assert.ok((await state(A)).plugins.flatMap((p) => p.items).find((i) => i.name === 'lint').paused, 'still waits');
    assert.ok(startsIn(serverLog).every((one) => one.version === 'v1'), 'the changed server never ran');
  });

  await step('a last look that is out of date is refused, and changes nothing', async () => {
    const { key } = (await state(A)).project;
    const action = { type: 'edit', id: preset('backend').id };
    const { version } = await service().rpc('getPreset', A, { id: action.id });
    Object.assign(action, { version, changes: [{ choice: 'item', id: 'other:docs/skills/write-readme', on: true }] });
    const { token } = await service().rpc('previewPreset', A, { action });
    const { version: empty } = await service().rpc('getPreset', A, {});
    await save(A, { type: 'create', name: 'Mine', changes: [], version: empty });
    await service().rpc('savePreset', A, { action, token }); // another preset is no reason to refuse
    const again = { type: 'copy', team: { repoKey: (await state(A)).presets.team[0].repoKey, name: 'backend' }, name: 'Second', follow: false, use: true };
    const look = await service().rpc('previewPreset', A, { project: key, action: again });
    commitAndPush(work, market({ backend: { enable: ['docs', 'review/skills/late'] } }), 'change the list again');
    await sync();
    const before = kept();
    await assert.rejects(service().rpc('savePreset', A, { project: key, action: again, token: look.token }));
    await assert.rejects(service().rpc('savePreset', A, { project: key, action: again }));
    assert.deepEqual(kept(), before);
  });

  await step('customizations are saved into the preset for everyone, and the other project keeps its own', async () => {
    const toggle = async (dir, id, checked) => service().rpc('toggleItem', dir, { project: (await state(dir)).project.key, id, checked });
    await toggle(A, 'team:docs/skills/write-readme', true);
    await toggle(B, 'team:review/skills/security-check', false);
    await drive.pointer('project:name', 'right');
    await delay(500); // the menu slides in
    await drive.click('Save customizations to backend…', { role: 'menuitem' });
    await drive.see('Turns on');
    await shot('absorb');
    await drive.click('Save');
    await until('it is in the preset', () => preset('backend').enabled.includes('team:docs/skills/write-readme'));
    const { choices } = (await state(A)).project;
    assert.deepEqual([choices.enabled, choices.excluded], [[], []]);
    await until('B has the shared part and its own', async () => (await skills(B)).join() === 'code-review,write-readme');
  });

  await step('in a small window the buttons stay in view; a preset changed meanwhile is asked again and the ticks stay', async () => {
    await openSettings();
    await clickRow('backend, ');
    await drive.see('Follow new items of team:review');
    await drive.click('Follow new items of team:review', { role: 'checkbox' });
    await drive.call('ui.resize', { cols: 900, rows: 600 });
    await until('the buttons', async () => (await nodes()).filter((n) => n.role === 'button' && ['Save…', 'Cancel'].includes(n.label)).length === 2);
    await shot('small');
    const { id } = preset('backend');
    const { version } = await service().rpc('getPreset', A, { id });
    await save(A, { type: 'edit', id, version, changes: [{ choice: 'item', id: 'team:docs/skills/write-readme', on: false }] });
    await drive.click('Save…');
    await drive.see('changed while it was open');
    await shot('stale');
    await drive.click('Save…');
    await drive.see('Follows new items of');
    await shot('small-last-look');
    await drive.click('Back');
    await delay(500); // Cancel takes its place, and a click right after another one there is ignored
    await drive.click('Cancel');
    await gone('Edit backend');
    assert.equal(preset('backend').enabled.includes('team:review'), false);
    await drive.call('ui.resize', { cols: 1280, rows: 1400 });
    await closeSettings();
  });

  await step('a rename and a new default reach those who follow, and a deleted preset is replaced', async () => {
    const third = path.join(root, 'third-project');
    fs.mkdirSync(third);
    await until('the plugin runs in it', () => state(third).catch(() => null));
    assert.deepEqual(await skills(third), []);
    const { id } = preset('backend');
    await save(A, { type: 'rename', id, name: 'Services' });
    await save(A, { type: 'default', id });
    await until('the follower has it', async () => (await skills(third)).includes('code-review'));
    await assert.rejects(save(A, { type: 'delete', id }), 'it is in use');
    await openSettings();
    await clickRow('Services, ');
    await shot('settings');
    await drive.click('Cancel');
    await save(A, { type: 'delete', id, replacement: preset('Mine').id });
    await until('nobody has it', async () => (await Promise.all([A, B, third].map(async (dir) => (await skills(dir)).includes('code-review')))).every((has) => !has));
    assert.ok(Object.values(setup().projects).every((p) => !p.presetId || setup().presets.some((one) => one.id === p.presetId)));
    assert.equal(setup().defaultId, preset('Mine').id);
  });

  await step('the team\'s repositories are untouched and no answer holds the secret', async () => {
    for (const name of fs.readdirSync(path.join(data, 'repos'))) {
      assert.equal(run('git', ['status', '--porcelain'], { cwd: path.join(data, 'repos', name) }), '');
    }
    assert.equal(fs.readFileSync(setupFile, 'utf8').includes(secret), false);
    assert.equal(JSON.stringify(await state(A)).includes(secret), false);
  });
}

module.exports = { presetScenario };
