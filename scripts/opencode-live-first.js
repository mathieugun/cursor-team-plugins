'use strict';

// The scenario `first` of opencode-live-test.js: the journey that opencode/README.md teaches, from a computer without anything, with
// the demo's repository (make-demo.js). It takes the pictures of the README, checks its figures, and ends with what OpenCode and a
// fake model have against what the panel and the control say. Its tools come from that script.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { splitFrontmatter } = require('../lib/frontmatter');
const { convertAgent, emptyRecord, recordText, serverHash, textHash } = require('../lib/openCode');
const { createDemo } = require('./make-demo');

const README = path.join(__dirname, '..', 'opencode', 'README.md');
const AGENT = 'review/opencode/agents/reviewer.md';
const CONTROL = /^Team plugins(:|$)/;
const START = 'Nothing is chosen for this project yet.';
const [WEB, API] = ['Review the login page', 'Trace the failing orders']; // the chats
const NO_SESSION = 'Open a chat in your project and send a first message';

async function firstScenario(tools) {
  const { step, root, data, configFile, service, commitAndPush, until, delay, run, launch, quit, start, model, client, freePort, killServer } = tools;
  let drive;
  const demo = path.join(root, 'demo');
  createDemo(demo, { say: () => {} });
  const team = path.join(demo, 'acme-plugins.git');
  const [web, api] = ['acme-web', 'acme-api'].map((name) => path.join(demo, name));
  const [third, early] = ['acme-docs', 'acme-early'].map((name) => path.join(demo, name));
  [third, early].forEach((dir) => fs.mkdirSync(dir));
  const work = path.join(root, 'acme-work');
  run('git', ['clone', '-q', team, work]);
  const cursorAgent = fs.readFileSync(path.join(work, 'review/agents/reviewer.md'), 'utf8');
  const { mcpServers } = JSON.parse(fs.readFileSync(path.join(work, 'review/mcp.json'), 'utf8'));
  const agentText = convertAgent({ stem: 'reviewer', text: cursorAgent }).text;
  commitAndPush(work, {
    [AGENT]: agentText,
    // a program that isn't on this computer, as on that of a teammate who didn't install it
    'review/opencode/mcp.json': `${JSON.stringify({ servers: { lint: { type: 'local', command: ['acme-lint-mcp'] } } }, null, 2)}\n`,
    'review/opencode/converted.json': recordText({
      ...emptyRecord(),
      agents: { 'reviewer.md': { source: textHash(cursorAgent), written: textHash(agentText) } },
      servers: { lint: { source: serverHash(mcpServers.lint), written: 'by hand' } },
    }),
  }, 'the OpenCode versions of the agent and of a server');

  const read = (name) => (fs.existsSync(path.join(data, name)) ? fs.readFileSync(path.join(data, name), 'utf8') : '');
  const state = (dir) => service().rpc('getState', dir);
  const ready = (dir) => until(`the plugin runs in ${path.basename(dir)}`, () => state(dir).catch(() => null), 30000);
  const send = async (dir, method, input = {}) => service().rpc(method, dir, { project: (await state(dir)).project.key, ...input });
  const labels = async () => (await drive.nodes()).map((n) => n.label || '');
  const row = (pattern) => until(`a row ${pattern}`, async () => (await labels()).find((l) => pattern.test(l)));
  const gone = (pattern) => until(`no row ${pattern}`, async () => !(await labels()).some((l) => pattern.test(l)));
  const clickRow = async (pattern, role = 'button') => {
    // Rows move while they load, and a click then meets the row's neighbour: only once two looks are the same.
    let seen = '';
    const { element } = await until(`the ${role} ${pattern}`, async () => {
      const nodes = await drive.nodes();
      const now = nodes.map((n) => `${n.element} ${n.label || ''}`).join('\n');
      const still = now === seen;
      seen = now;
      return still && nodes.find((n) => n.role === role && pattern.test(n.label || ''));
    });
    await drive.call('ui.click', { target: element, x: 4, y: 4 });
  };
  // A row of the control's menu: the panel beside it can have one of the same name.
  const menuRow = (pattern) => until(`a row ${pattern} in the menu`, async () => {
    const nodes = await drive.nodes();
    const menu = nodes.findIndex((n) => n.role === 'group' && n.label === 'Current setup');
    return menu >= 0 && nodes.slice(menu).find((n) => n.role === 'button' && pattern.test(n.label || ''));
  });
  const fromControl = async (pattern) => {
    await clickRow(CONTROL);
    await menuRow(pattern);
    await delay(300); // the menu slides in
    await drive.call('ui.click', { target: (await menuRow(pattern)).element, x: 4, y: 4 });
  };
  const focused = (key) => until(`the focus on ${key}`, async () => (await drive.call('ui.state')).elements.some((e) => e.focused && e.id.startsWith(key)));
  // size: of a picture for the README, else the whole window
  const shot = async (name, size) => {
    const broken = (await labels()).find((l) => /earlier render|is not a function|undefined|\bnull\b|NaN/.test(l));
    assert.equal(broken, undefined, name);
    if (size) {
      await drive.call('ui.resize', { cols: size[0], rows: size[1] });
      await delay(600);
    }
    await drive.screenshot(path.join(root, `${name}.png`));
    if (size) {
      await drive.call('ui.resize', { cols: 1280, rows: 1400 });
      await delay(300);
    }
  };
  const openSettings = async () => {
    await until('the settings open', async () => {
      await drive.press(',', { super: true });
      await delay(500);
      return (await drive.nodes()).some((n) => n.role === 'tab' && n.label === 'About');
    });
    await drive.click('Team Plugins', { role: 'tab' });
    await drive.see('Open as panel'); // there is no interval without a repository
  };
  const closeSettings = async () => {
    await drive.press('escape');
    await gone(/^Open as panel/);
  };
  const openChat = async (title) => {
    await drive.click('Home');
    await row(new RegExp(`^${title}`));
    await delay(400); // the list of chats is drawn again as it loads: a click on the way meets another row
    await drive.click(title);
  };
  const openPanel = async (title) => {
    await openChat(title);
    if (!(await labels()).includes('My setup, open')) {
      await openSettings();
      await drive.click('Open as panel');
    }
    await row(/^My setup, open/);
  };
  const add = async (url) => {
    await drive.click('Add repository');
    await drive.answer('Add team repository', url);
    await drive.answer('Branch (optional)', '');
  };
  // Opens a fold that may be open already.
  const unfold = async (name) => {
    if (/, folded$/.test(await row(new RegExp(`^${name}\\b.*, (open|folded)$`)))) {
      await clickRow(new RegExp(`^${name}\\b.*, folded$`));
    }
  };
  const starts = () => row(new RegExp(`^${START}`));
  const title = async () => (await labels()).find((l) => CONTROL.test(l)) || '';
  const says = (pattern) => until(`the control says ${pattern}`, async () => {
    const now = await title();
    return pattern.test(now) && now;
  });
  const appServer = () => JSON.parse(fs.readFileSync(path.join(root, 'home', '.local', 'state', 'opencode', 'service.json'), 'utf8'));

  // What OpenCode itself has of the team in a project: { skill, command, agent, mcp }, names, and `files`: where its skills are.
  const TEAM = { command: ['review-pr'], agent: ['reviewer'], mcp: ['lint', 'tickets'] };
  const given = async (dir, server = service()) => {
    const skills = (await server.get('/api/skill', dir)).filter((one) => (one.path || '').startsWith(data));
    const named = async (kind) => (await server.get(`/api/${kind}`, dir)).map((one) => one.id || one.name).filter((name) => TEAM[kind].includes(name)).sort();
    return { files: skills.map((one) => one.path), skill: skills.map((one) => one.name).sort(), command: await named('command'), agent: await named('agent'), mcp: await named('mcp') };
  };
  const listed = async (dir) => {
    const { groups } = (await state(dir)).setup.active;
    const of = (kind) => (groups.find((g) => g.kind === kind)?.items || []).map((i) => i.name).sort();
    return Object.fromEntries(['skill', 'rule', 'command', 'agent', 'mcp'].map((kind) => [kind, of(kind)]));
  };
  const has = (dir, skills) => until(`${path.basename(dir)} has ${skills}`, async () => (await given(dir)).skill.join() === [...skills].sort().join());
  // A new chat of the command line. Gives the team's part of what the model was sent.
  const chat = async (dir, text, { url, password } = {}) => {
    const before = model.requests.length;
    const session = start(['run', ...(url ? ['--server', url] : []), '--model', 'fake/fake', '--format', 'json', text], url ? { OPENCODE_PASSWORD: password } : {}, dir);
    await until(`the chat "${text}" ends`, () => session.ended(), 30000);
    const request = model.requests.slice(before).find((r) => r.tools?.length > 0);
    assert.ok(request && JSON.stringify(request.messages).includes(text), session.output());
    const system = request.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text).join('\n'))).join('\n');
    return { system, subagents: request.tools.find((t) => t.function.name === 'subagent')?.function.description || '' };
  };
  const DEMO_SKILLS = ['code-review', 'security-check', 'write-readme', 'cut-release', 'trace-requests'];
  const skillsSent = ({ system }) => DEMO_SKILLS.filter((name) => system.includes(`<id>${name}</id>`)).sort();
  // An independent server, as `opencode serve` starts one.
  const independently = async (dir, use) => {
    const child = start(['serve', '--port', String(await freePort())], {}, dir);
    try {
      const [, url] = await until('the other server starts', () => /listening on (\S+)/.exec(child.output()));
      const [, password] = await until('its password', () => /server password (\S+)/.exec(child.output()));
      const server = client(url, password);
      await until('the plugin runs there', () => server.rpc('reload', dir).catch(() => null));
      await use(server, { url, password });
    } finally {
      child.kill();
    }
  };
  // The files of a folder of the user, hidden ones too, with their text. Not those of Git, which cleans up a repository in the background.
  const filesOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile()).map((one) => path.join(one.parentPath, one.name))
    .filter((file) => !path.relative(dir, file).split(path.sep).some((part) => part.endsWith('.git')))
    .sort().map((file) => [file, fs.readFileSync(file, 'utf8')]);
  const projectFiles = filesOf(demo);
  assert.ok(projectFiles.some(([file]) => file.startsWith(path.join(web, '.cursor'))), 'hidden files are compared too');
  const figures = []; // what the README says, in its sentences

  await step('a command-line session before Desktop was ever opened has nothing of the team and writes nothing', async () => {
    const sent = await chat(early, 'before Desktop');
    assert.deepEqual([skillsSent(sent), fs.existsSync(data)], [[], false]);
  });

  await step('a first visit: the settings say what to add, and Open as panel what it needs', async () => {
    drive = await launch();
    await drive.click('Enable');
    await openSettings();
    await row(/^Add the Git repository that holds your team's plugins/);
    await shot('settings-start');
    await drive.click('Open as panel');
    await row(new RegExp(NO_SESSION));
    await closeSettings();
    for (const [name, directory] of [[WEB, web], [API, api]]) {
      await service().post('/api/session', { title: name, location: { directory } });
    }
    await openPanel(WEB);
    await row(/^Add a repository in Settings…/);
    assert.ok(!(await labels()).some((l) => /^(Catalog|Active items|Add temporarily|Default)/.test(l)));
    await shot('panel-no-repository');
    await clickRow(/^Add a repository in Settings…/);
    await drive.see('Open as panel');
  });

  await step('an address with a mistake says why, stays in the list, and is removed there', async () => {
    await add(path.join(demo, 'acme-plugin.git'));
    await row(/^The repository was added, but it can't be used yet: .*not found/);
    await row(/^acme-plugin, error/);
    await shot('failed-add');
    await service().rpc('removeRepository', web, { key: (await state(web)).repositories[0].key });
    await row(/^Add the Git repository that holds your team's plugins/);
  });

  await step('the repository is added and its presets are skipped: nothing is on, and both places say how to go on', async () => {
    await add(team);
    await drive.see('Presets of acme');
    await drive.click('Skip');
    await row(/^No project uses anything yet/);
    await shot('settings-choose');
    await closeSettings();
    await starts();
    const rows = (await labels()).filter((l) => /^(Choose a preset…|Browse catalog|Add temporarily…|Active items|Default)/.test(l));
    assert.deepEqual([...new Set(rows)], ['Choose a preset…', 'Browse catalog', 'Add temporarily…']);
    await shot('panel-start', [1060, 560]);
    await drive.call('ui.resize', { cols: 420, rows: 900 });
    await delay(500);
    if (!(await labels()).includes('My setup, open')) {
      await drive.click('More...', { role: 'tab' });
      await delay(500);
      await drive.click('Team Plugins');
    }
    await starts();
    await shot('narrow-start');
    await drive.call('ui.resize', { cols: 1280, rows: 1400 });
    await delay(500);
    assert.deepEqual(await given(web), { files: [], skill: [], command: [], agent: [], mcp: [] });
  });

  await step('Browse catalog leads to the repository, and one tick is there after Desktop and the server started again', async () => {
    await clickRow(/^Browse catalog/);
    await focused('repo:');
    await row(/^acme, 0\/\d+, open/);
    await unfold('review');
    await clickRow(/^code-review$/, 'checkbox');
    await has(web, ['code-review']);
    await row(/^Active items, 1/);
    await gone(new RegExp(`^${START}`));
    await quit();
    const old = killServer();
    drive = await launch();
    await until('another server', () => fs.existsSync(path.join(root, 'home', '.local', 'state', 'opencode', 'service.json')) && appServer().pid !== old, 30000);
    await ready(web);
    await has(web, ['code-review']);
    await openPanel(WEB);
    await row(/^Active items, 1/);
  });

  await step('the item is read, found in Catalog, unticked and brought back; an untick is a choice too, and without any the panel starts over', async () => {
    await unfold('Active items');
    await unfold('Skills');
    const setup = read('setup.json');
    await drive.pointer('active:acme:review/skills/code-review', 'left');
    await drive.see('Flag unclear naming');
    await drive.click('Close');
    await delay(300);
    await drive.pointer('active:acme:review/skills/code-review', 'right');
    await delay(500);
    await drive.click('Reveal in Catalog', { role: 'menuitem' });
    await focused('item:acme:review/skills/code-review');
    await drive.element('active:acme:review/skills/code-review:box');
    await drive.pointer('active:acme:review/skills/code-review:box', 'left');
    await clickRow(/^code-review removed/);
    await has(web, ['code-review']);
    assert.equal(read('setup.json'), setup);
    await focused('active:acme:review/skills/code-review');
    await drive.pointer('item:acme:review/skills/code-review:box', 'left'); // from Catalog, which offers no Undo
    await has(web, []);
    await row(/^Project customizations, \+0 −1/); // kept, as in Cursor: a preset that has the item wouldn't turn it on
    await row(/^Active items, 0/);
    await drive.pointer('customizations', 'right');
    await delay(500);
    await drive.click('Reset project customizations…', { role: 'menuitem' });
    await drive.see('Removes everything this project ticked');
    await drive.click('Reset');
    await starts();
    await openChat(API);
    await openChat(WEB);
    await starts();
    assert.deepEqual((await state(web)).project.choices, { enabled: [], excluded: [] });
  });

  await step('a preset without anything that was chosen keeps its name, and is not filled', async () => {
    const save = async (action) => {
      const { token } = await send(api, 'previewPreset', { action });
      return send(api, 'savePreset', { action, token });
    };
    await ready(api);
    await save({ type: 'save', name: 'Nothing' });
    const { id } = (await state(api)).presets.mine.find((p) => p.name === 'Nothing');
    await save({ type: 'use', id });
    await openPanel(API);
    await row(/^Switch preset, Nothing,/);
    await row(/^Active items, 0/);
    assert.deepEqual((await given(api)).skill, []);
    const { defaultId } = JSON.parse(read('setup.json'));
    await save({ type: 'delete', id, replacement: defaultId });
    await save({ type: 'use', id: null });
    await starts();
  });

  await step('a copy of the team\'s preset, made in the settings, turns nothing on', async () => {
    await openSettings();
    await clickRow(/^backend, acme/);
    await drive.see('Everyday code review');
    await shot('team-preset');
    await drive.click('Make a personal copy…');
    await drive.answer('Make a personal copy', '');
    await drive.see('Only the items of today');
    await drive.click('Save');
    await row(/^Saved backend in My presets\. Choose it in the Team Plugins panel of a project\./);
    figures.push(`its ${/^backend, (\d+ items) · /.exec(await row(/^backend, \d+ items · /))[1]}, ${/~\d+ tokens/.exec(await row(/^backend, \d+ items · /))[0]} (`);
    await delay(5500); // the messages are gone
    await shot('settings', [1060, 560]);
    await closeSettings();
    assert.deepEqual([(await given(web)).skill, (await given(api)).skill], [[], []]);
  });

  const BACKEND = ['code-review', 'security-check', 'write-readme'];
  await step('both projects use it; acme-web leaves one tool out', async () => {
    for (const [name, dir] of [[WEB, web], [API, api]]) {
      await openPanel(name);
      await clickRow(/^Choose a preset…$/);
      await clickRow(/^backend/, 'option');
      await drive.see('Use in this project');
      await drive.see('lint');
      await delay(300);
      await shot(`use-${path.basename(dir)}`);
      await drive.click('Use in this project');
      await has(dir, BACKEND);
    }
    await openPanel(WEB);
    await until('its estimate', async () => (await state(web)).setup.cost);
    const before = (await state(web)).setup.cost.text;
    await unfold('Active items');
    await unfold('Skills');
    await drive.pointer('active:acme:review/skills/security-check:box', 'left');
    await has(web, ['code-review', 'write-readme']);
    await row(/^Project customizations, \+0 −1/);
    assert.deepEqual((await given(api)).skill, BACKEND);
    const { cost, customizations } = (await state(web)).setup;
    figures.push(
      `the estimate, \`${before}\`:`,
      `**Project customizations** says \`+${customizations.added} −${customizations.excluded}\`, and the estimate is \`${cost.text}\`.`,
    );
    await row(/^lint, .*not connected/);
  });

  await step('acme-api gets the debugging tools from the control, keeps one and clears the rest', async () => {
    await openChat(API);
    await says(/preset backend/);
    const before = (await state(api)).setup.cost.text;
    await fromControl(/^Add temporarily…/);
    await drive.see('command line included');
    await drive.call('ui.type', { text: 'debugging' });
    figures.push(`Its row says ~+${/~\+(\d+) tokens/.exec(await row(/^debugging/))[1]} tokens before`);
    await shot('picker', [1060, 640]);
    await drive.press('tab');
    await drive.press('enter');
    await says(/1 temporary addition/);
    await has(api, [...BACKEND, 'trace-requests']);
    const during = (await state(api)).setup.cost.text;
    figures.push(`The control then says \`backend · ◷ 1 · ${during}\`.`);
    // the shared server has it on the command line too, one of its own doesn't
    assert.deepEqual(skillsSent(await chat(api, 'with the tools', appServer())), [...BACKEND, 'trace-requests'].sort());
    assert.deepEqual(skillsSent(await chat(web, 'without the tools', appServer())), ['code-review', 'write-readme']);
    await independently(api, async (server) => assert.deepEqual((await given(api, server)).skill, BACKEND));
    await delay(5500);
    await clickRow(CONTROL);
    await menuRow(/^Remove debugging/);
    await shot('control', [1060, 640]);
    await drive.press('escape');
    await openPanel(API);
    await unfold('Temporary');
    await clickRow(/^debugging, 2 items/);
    await drive.pointer('temporary-item:', 'right');
    await delay(500);
    await drive.click('Keep in this project', { role: 'menuitem' });
    await until('it is kept', async () => (await state(api)).project.choices.enabled.length === 1);
    await openChat(API);
    await fromControl(/^Remove debugging/); // one addition: no Clear all
    await until('nothing temporary', async () => (await state(api)).setup.temporary.entries.length === 0);
    await drive.press('escape');
    await has(api, [...BACKEND, 'trace-requests']);
    const after = (await state(api)).setup.cost.text;
    figures.push(`The control says \`backend · ${after}\`: the skill stayed`);
    assert.ok(![before, during].includes(after), `${before}, ${during}, ${after}`);
  });

  await step('an update of the agent is held, and says so in the control, with the panel folded too', async () => {
    commitAndPush(work, { [AGENT]: agentText.replace('concrete findings', 'concrete findings, the riskiest first,') }, 'Ask the reviewer to sort its findings');
    await service().rpc('syncNow', web);
    await openPanel(WEB);
    await says(/needs attention/);
    await row(/^reviewer, previous version in use/);
    await unfold('docs');
    await row(/^changelog, rule · not always applied/);
    await delay(500);
    await shot('panel', [1060, 900]);
    await clickRow(/^My setup, open/);
    await clickRow(/^Catalog, open/);
    await gone(/^reviewer, /);
    await says(/needs attention/);
    await clickRow(CONTROL);
    await menuRow(/2 need attention/);
    await drive.press('escape');
    await clickRow(/^My setup, .*folded$/);
    await clickRow(/^Catalog, folded/);
    await until('the previous version runs', async () => (await given(web)).agent.join() === 'reviewer');
  });

  await step('in each project, OpenCode and a model have what the panel lists, in the versions and from the paths it should', async () => {
    const body = (text) => splitFrontmatter(text).body.trim();
    for (const [name, dir] of [[WEB, web], [API, api]]) {
      const panel = await listed(dir);
      const { files, ...real } = await given(dir);
      const { rule, ...others } = panel;
      assert.deepEqual(others, real, name);
      const { total } = (await state(dir)).setup.active;
      assert.equal(total, Object.values(panel).flat().length);
      for (const file of files) { // the skill's folder in a snapshot, with the text that the team has now
        const [, rel] = /snapshots\/[^/]+\/[^/]+\/[^/]+\/(.*)$/.exec(file) || assert.fail(file);
        const [plugin] = ['review', 'docs', 'debug'].filter((one) => fs.existsSync(path.join(work, one, rel)));
        assert.equal(fs.readFileSync(file, 'utf8'), fs.readFileSync(path.join(work, plugin, rel), 'utf8'), file);
      }
      const sent = await chat(dir, `the end in ${name}`, appServer());
      assert.deepEqual(skillsSent(sent), real.skill);
      assert.deepEqual(rule, ['style']);
      assert.ok(sent.system.includes(body(fs.readFileSync(path.join(work, 'review/rules/style.mdc'), 'utf8'))));
      assert.ok(!sent.system.includes('Keep a Changelog'), 'the rule that can\'t load');
      assert.match(sent.subagents, /^- reviewer: Focused reviewer/m);
      const reviewer = (await service().get('/api/agent', dir)).find((one) => [one.id, one.name].includes('reviewer'));
      assert.equal(reviewer.system.trim(), body(agentText), 'the instructions that were accepted, not those of the update');
      // what the control says is what was sent (`current` counts every part)
      const entries = [...sent.system.matchAll(/ {2}<skill>\n {4}<id>(.*?)<\/id>\n[\s\S]*?<\/skill>\n/g)].filter(([, id]) => DEMO_SKILLS.includes(id)).map(([text]) => text);
      const line = /^- reviewer: .*$/m.exec(sent.subagents)[0].length + 1;
      const chars = entries.reduce((sum, text) => sum + text.length, 0) + line;
      const rules = body(fs.readFileSync(path.join(work, 'review/rules/style.mdc'), 'utf8')).length;
      assert.equal((await state(dir)).setup.cost.total, Math.ceil(chars / 4) + Math.ceil(rules / 4), name);
    }
  });

  await step('Make default says whom it changes; a folder that nobody opened then has it from the command line', async () => {
    const costs = () => Promise.all([web, api].map(async (dir) => (await state(dir)).setup.cost.total));
    const before = await costs();
    await independently(third, async (_server, address) => assert.deepEqual(skillsSent(await chat(third, 'third, before', address)), []));
    await openSettings();
    const { id } = (await state(web)).presets.mine.find((p) => p.name === 'backend');
    await drive.pointer(`preset:${id}`, 'right');
    await delay(500);
    await drive.click('Make default', { role: 'menuitem' });
    await drive.see('also one that you open later or on the command line');
    await drive.see('2 projects chose a preset and keep it.');
    await shot('make-default');
    await drive.click('Make default');
    await until('it is the default', async () => JSON.parse(read('setup.json')).defaultId === id);
    await closeSettings();
    await independently(third, async (server, address) => {
      assert.deepEqual((await given(third, server)).skill, BACKEND);
      assert.deepEqual(skillsSent(await chat(third, 'third, after', address)), BACKEND);
    });
    assert.deepEqual(await costs(), before);
  });

  await step('the team\'s repository and the projects are untouched, and the README has the figures', async () => {
    for (const name of fs.readdirSync(path.join(data, 'repos'))) {
      assert.equal(run('git', ['status', '--porcelain'], { cwd: path.join(data, 'repos', name) }), '');
    }
    assert.equal(run('git', ['rev-parse', 'main'], { cwd: team }), run('git', ['rev-parse', 'HEAD'], { cwd: work }));
    assert.deepEqual(filesOf(demo), projectFiles);
    assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')).repositories, [team]);
    const text = fs.readFileSync(README, 'utf8').replace(/\s+/g, ' ');
    assert.deepEqual([figures.length, figures.filter((figure) => !text.includes(figure))], [6, []], 'what the README lacks');
  });
}

module.exports = { firstScenario };
