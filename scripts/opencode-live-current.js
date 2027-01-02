'use strict';

// The scenario `current` of opencode-live-test.js: the control above the message box in the real OpenCode Desktop, its menu, the
// command that opens the same menu, and its estimate against what a fake model is really sent. Its tools come from that script.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const REVIEW = 'team:review';
const LONG = `Says when to use it. ${'It is long. '.repeat(150)}The end.`; // over the 1,536 characters where Cursor cuts
const TEAM_SKILLS = ['code-review', 'security-check', 'write-readme', 'long', 'manual', 'late'];
const CONTROL = /^Team plugins(:|$)/;

// The team's part of a request to the model, in characters: its skills in the list, the lines of its agents, its rules.
function sentCharacters({ messages, tools }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text).join('\n'))).join('\n');
  const skills = [...system.matchAll(/ {2}<skill>\n {4}<id>(.*?)<\/id>\n[\s\S]*?<\/skill>\n/g)].filter(([, id]) => TEAM_SKILLS.includes(id));
  const agents = [...tools.find((t) => t.function.name === 'subagent').function.description.matchAll(/^- reviewer: .*$/gm)];
  const rules = ['ALWAYS RULE TEXT'].filter((text) => system.includes(text));
  // the last agent of the list has no line end: it is counted all the same
  const size = (list) => list.reduce((sum, [text]) => sum + text.length, 0);
  return { names: skills.map(([, id]) => id).sort(), described: size(skills) + size(agents) + agents.length, agents: agents.length, rules: rules.join('').length };
}

async function currentScenario(tools) {
  const {
    step, drive, root, data, team, work, service, project: A, secondProject: B, configFile, commitAndPush, until, delay, start, model, killServer,
  } = tools;
  const state = (dir) => service().rpc('getState', dir);
  const cost = async (dir) => (await state(dir)).setup.cost;
  const send = async (dir, method, input = {}) => service().rpc(method, dir, { project: (await state(dir)).project.key, ...input });
  const save = async (dir, action) => {
    const { token } = await send(dir, 'previewPreset', { action });
    return send(dir, 'savePreset', { action, token });
  };
  const labels = async () => (await drive.nodes()).map((n) => n.label || '');
  const row = (pattern) => until(`a row ${pattern}`, async () => (await labels()).find((l) => pattern.test(l)));
  const gone = (pattern) => until(`no row ${pattern}`, async () => !(await labels()).some((l) => pattern.test(l)));
  const button = (pattern) => until(`a button ${pattern}`, async () => (await drive.nodes()).find((n) => n.role === 'button' && pattern.test(n.label || '')));
  const click = async (pattern) => drive.call('ui.click', { target: (await button(pattern)).element, x: 4, y: 4 });
  const shot = async (name) => {
    const broken = (await labels()).find((l) => /earlier render|is not a function|undefined|\bnull\b|NaN/.test(l));
    assert.equal(broken, undefined, name);
    await drive.screenshot(path.join(root, `${name}.png`));
  };
  const element = async (pattern) => (await drive.call('ui.state')).elements.find((e) => pattern.test(e.id));
  const PILL = /^plugin-pill-(?!popover).*current-setup$/;
  const POPOVER = /^plugin-pill-popover-.*current-setup$/;
  // Where the control is, and its full text (what a screen reader says).
  const control = async () => {
    const at = await element(PILL);
    const node = (await drive.nodes()).find((n) => n.role === 'button' && CONTROL.test(n.label || ''));
    return at && node ? { ...at, title: node.label } : null;
  };
  const says = (pattern) => until(`the control says ${pattern}`, async () => {
    const now = await control();
    return now && pattern.test(now.title) ? now : null;
  });
  const isOpen = async () => Boolean(await element(POPOVER));
  const openMenu = async () => {
    assert.equal(await isOpen(), false, 'the menu is closed');
    await click(CONTROL);
    await until('the menu', isOpen);
  };
  const menuCloses = () => until('the menu closes', async () => !(await isOpen()));
  const focused = async () => (await drive.call('ui.state')).elements.filter((e) => e.focused).map((e) => e.id);
  const promptHasFocus = () => until('the focus in the message', async () => (await focused()).includes('prompt'));
  const openChat = async (title) => {
    await drive.click('Home');
    await drive.click(title);
  };
  const appServer = () => JSON.parse(fs.readFileSync(path.join(root, 'home', '.local', 'state', 'opencode', 'service.json'), 'utf8'));
  // The request that a new chat of the command line makes through the app's server.
  const chat = async (dir, text) => {
    const before = model.requests.length;
    const { url, password } = appServer();
    const session = start(['run', '--server', url, '--model', 'fake/fake', '--format', 'json', text], { OPENCODE_PASSWORD: password }, dir);
    await until(`the chat "${text}" ends`, () => session.ended(), 30000);
    const request = model.requests.slice(before).find((r) => r.tools?.length > 0);
    assert.ok(request, session.output());
    return sentCharacters(request);
  };
  const tokens = (chars) => Math.ceil(chars / 4);
  const sameAsSent = async (dir, text, names) => {
    const sent = await chat(dir, text);
    const { total } = await cost(dir);
    assert.deepEqual(sent.names, [...names].sort());
    assert.equal(total, tokens(sent.described) + tokens(sent.rules), JSON.stringify(sent));
    return sent;
  };
  const market = (list) => {
    const rel = '.cursor-plugin/marketplace.json';
    const value = JSON.parse(fs.readFileSync(path.join(work, rel), 'utf8'));
    return { [rel]: `${JSON.stringify({ ...value, teamPresets: list }, null, 2)}\n` };
  };
  const command = async () => {
    await drive.press('p', { super: true, shift: true });
    await delay(400);
    await drive.call('ui.type', { text: 'Current setup' });
    await row(/Current setup…/);
    await drive.press('enter');
  };

  commitAndPush(work, {
    ...market({ debugging: { description: 'For incidents', enable: ['docs/skills/write-readme', 'docs/skills/long'] } }),
    'docs/skills/long/SKILL.md': `---\nname: long\ndescription: >\n  ${LONG.slice(0, 20)}\n  ${LONG.slice(21)}\n---\nLONG BODY\n`,
    'docs/skills/manual/SKILL.md': '---\nname: manual\ndescription: Only by hand.\ndisable-model-invocation: true\n---\nMANUAL BODY\n',
  }, 'a team preset, a long description and a skill used by hand only');

  await step('a chat without a project, then one without a repository: a sentence, and the settings', async () => {
    await drive.click('Enable');
    await until('the plugin runs in both', async () => (await Promise.all([A, B].map((dir) => state(dir).catch(() => null)))).every(Boolean));
    await until('the control', control);
    await shot('home');
    for (const [title, directory] of [['Chat A', A], ['Chat B', B]]) {
      await service().post('/api/session', { title, location: { directory } });
    }
    await openChat('Chat A');
    await says(/not configured/);
    await openMenu();
    await row(/^No repository is configured yet/);
    await shot('no-repository');
    await click(/^Team Plugins settings/);
    await drive.see('Open as panel'); // there is no interval without a repository
    await menuCloses();
    await drive.press('escape');
    await gone(/^Open as panel/);
  });

  await step('the first repository: the control follows, though no panel was ever open', async () => {
    await service().rpc('addRepository', A, { url: team });
    await says(/^Team plugins: preset Default$/); // nothing is on: no number
    await send(A, 'toggleItem', { id: REVIEW, checked: true });
    await says(/~\d+ tokens in each request of a new chat/);
    await row(/^Team plugins · ~\d+$/); // one preset has no name to show
    await shot('active');
  });

  await step('the estimate is what a model is sent: skills, the agent and the rule, in each project its own', async () => {
    const sent = await sameAsSent(A, 'first in A', ['code-review', 'security-check']);
    assert.deepEqual([sent.agents, sent.rules > 0], [1, true]);
    assert.equal((await cost(B)).total, 0);
    await sameAsSent(B, 'first in B', []);
    await send(B, 'toggleItem', { id: 'team:docs', checked: true });
    const long = await sameAsSent(B, 'second in B', ['write-readme', 'long']); // not `manual`, which the model isn't told of
    assert.ok(long.described > LONG.length);
    await send(B, 'resetChoices', {});
  });

  await step('a preset with a long name: cut in the control, whole in the menu, also in a narrow window', async () => {
    const name = 'Backend and everything around it';
    await save(A, { type: 'save', name });
    await save(A, { type: 'use', id: (await state(A)).presets.mine.find((p) => p.name === name).id });
    await says(new RegExp(name));
    await drive.call('ui.resize', { cols: 420, rows: 1000 });
    await delay(500);
    const { x, width } = await control();
    assert.ok(x >= 0 && x + width <= 420, `${x} ${width}`);
    await openMenu();
    await row(new RegExp(`${name} · \\d+ active items`));
    await shot('narrow');
    await drive.press('escape');
    await menuCloses();
    await drive.call('ui.resize', { cols: 1280, rows: 1400 });
    await delay(500);
  });

  await step('Add temporarily from the menu: Escape goes back to the message, a choice adds, in A only', async () => {
    await openMenu();
    await shot('menu');
    await click(/^Add temporarily…/);
    await drive.see('command line included');
    await menuCloses();
    await drive.press('escape');
    await promptHasFocus();
    const before = (await cost(A)).total;
    await openMenu();
    await click(/^Add temporarily…/);
    await drive.see('command line included');
    await drive.call('ui.type', { text: 'debugging' });
    const offered = await row(/^debugging/);
    await shot('picker');
    await drive.press('tab');
    await drive.press('enter');
    await says(/1 temporary addition/);
    await promptHasFocus();
    const added = (await cost(A)).total - before;
    assert.match(offered, new RegExp(`~\\+${added < 100 ? added : Math.round(added / 10) * 10} tokens`));
    await sameAsSent(A, 'with the addition', ['code-review', 'security-check', 'write-readme', 'long']);
    await openChat('Chat B');
    await until('the control of B', async () => !/temporary/.test((await control())?.title ?? 'temporary'));
    await openChat('Chat A');
    await says(/1 temporary addition/);
  });

  await step('Remove from the menu: it says what it saves, that is what comes off, and the menu stays', async () => {
    const before = (await cost(A)).total;
    await openMenu();
    const label = await row(/^Remove debugging/);
    assert.ok(!(await labels()).some((l) => /^Clear all/.test(l)), 'one addition: its Remove does the same');
    await shot('menu-addition');
    await click(/^Remove debugging/);
    await gone(/^Remove debugging/);
    assert.equal(await isOpen(), true);
    const saved = before - (await cost(A)).total;
    assert.match(label, new RegExp(`Saves ~${saved < 100 ? saved : Math.round(saved / 10) * 10} tokens`));
    await drive.press('escape');
    await menuCloses();
  });

  await step('Switch preset from the menu: the last look says from what to what, and the control agrees', async () => {
    await send(A, 'resetChoices', {});
    const from = (await cost(A)).text; // all of it is the preset's now
    await openMenu();
    await click(/^Switch preset…/);
    await menuCloses();
    await row(/^Default/);
    await shot('presets');
    await drive.click(await row(/^Default/), { role: 'option' });
    await delay(700);
    const look = (await labels()).find((l) => /tokens in each request|at ~/.test(l) && !CONTROL.test(l));
    await shot('look');
    assert.ok(look?.startsWith(`${from} → 0 tokens`), `${look} has ${from}`);
    await click(/^Use in this project/);
    await says(/preset Default/);
    await promptHasFocus();
    assert.equal((await cost(A)).total, 0);
  });

  await step('the panel from the menu: the menu closes, the panel is there', async () => {
    await openMenu();
    await click(/^Open Team Plugins panel/);
    await row(/^My setup/);
    await menuCloses();
    await shot('panel');
  });

  await step('the command has the same menu, by the keyboard, and gives the focus back', async () => {
    await promptHasFocus().catch(() => click(/^Chat A/));
    await command();
    await row(/^Switch preset…/);
    await shot('command');
    await drive.press('tab');
    assert.ok((await focused()).some((id) => id.startsWith('current:')), JSON.stringify(await focused()));
    await drive.press('enter'); // the first row
    await drive.see('command line included');
    await drive.press('escape');
    await promptHasFocus();
  });

  await step('what needs attention is in the control: an agent that waits, then a settings file that is broken', async () => {
    const file = 'review/opencode/agents/reviewer.md';
    await send(A, 'toggleItem', { id: REVIEW, checked: true });
    commitAndPush(work, { [file]: fs.readFileSync(path.join(work, file), 'utf8').replace('REVIEWER PROMPT', 'CHANGED PROMPT') }, 'change the agent');
    await service().rpc('syncNow', A);
    await says(/needs attention/);
    await openMenu();
    await row(/1 needs attention/);
    await shot('attention');
    await drive.press('escape');
    await menuCloses();
    await service().rpc('acceptPaused', A, { ids: [`${REVIEW}/opencode/agents/reviewer.md`] });
    await until('it is fine again', async () => !/needs attention/.test((await control())?.title ?? 'needs attention'));
    const settings = fs.readFileSync(configFile, 'utf8');
    fs.writeFileSync(configFile, '{ "repositories": [');
    await click(/^Sync now/); // of the panel: nothing else tells a window that the file was changed by hand
    await until('the control has no number', async () => !/tokens/.test((await control())?.title ?? 'tokens'));
    await openMenu();
    await row(/team-plugins\.json/);
    await shot('broken');
    await drive.press('escape');
    await menuCloses();
    fs.writeFileSync(configFile, settings);
    await click(/^Sync now|^Try again/);
    await says(/~\d+ tokens/);
  });

  await step('the server is killed: the control stays, then says what the new one has', async () => {
    const { rows } = await send(A, 'listTemporary');
    const { source } = rows.find((r) => r.source.name === 'debugging');
    const { token } = await send(A, 'previewTemporary', { source });
    await send(A, 'addTemporary', { source, token });
    await says(/1 temporary addition/);
    const old = appServer().pid;
    killServer();
    assert.ok(await control());
    await until('a new server runs the plugin', async () => appServer().pid !== old && (await state(A).catch(() => null))?.setup, 30000);
    await until('no addition is left', async () => !/temporary/.test((await control())?.title ?? 'temporary'));
    await shot('restarted');
    assert.ok(!fs.readFileSync(path.join(data, 'setup.json'), 'utf8').includes('debugging'));
  });
}

module.exports = { currentScenario };
