'use strict';

// The scenario `setup` of opencode-live-test.js: My setup and Catalog in the panel of the real OpenCode Desktop, for two projects,
// of which only A has a command of its own with a team's name. Its tools come from that script.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SKILL = (name, text) => `---\nname: ${name}\ndescription: ${name}.\n---\n${text}\n`;

async function setupScenario(tools) {
  const {
    step, drive, root, data, team, other, work, service, project: A, secondProject: B, secret, serverText,
    commitAndPush, convertedRecord, serversFile, serversOf, startsIn, until, delay,
  } = tools;
  const setupFile = path.join(data, 'setup.json');
  const serverLog = path.join(root, 'servers.log');
  const state = (dir) => service().rpc('getState', dir);
  const nodes = () => drive.nodes();
  const labels = async () => (await nodes()).map((n) => n.label || '');
  const row = (pattern) => until(`a row ${pattern}`, async () => (await labels()).find((l) => pattern.test(l)));
  const gone = (pattern) => until(`no row ${pattern}`, async () => !(await labels()).some((l) => pattern.test(l)));
  const click = async (pattern, options) => drive.click(await row(pattern), options);
  const focused = (key) => until(`the focus on ${key}`, async () => (await drive.call('ui.state')).elements.some((e) => e.focused && e.id.startsWith(key)));
  // OpenCode writes the error of a drawing in its place, in red
  const shot = async (name) => {
    const broken = (await labels()).find((l) => /earlier render|is not a function|undefined/.test(l));
    assert.equal(broken, undefined, name);
    await drive.screenshot(path.join(root, `${name}.png`));
  };
  const itemsOf = async (dir) => (await state(dir)).plugins.flatMap((p) => p.items);
  const tick = async (dir, id, checked) => service().rpc('toggleItem', dir, { project: (await state(dir)).project.key, id, checked });
  const choices = async (dir) => {
    const { enabled, excluded } = (await state(dir)).project.choices;
    return [enabled, excluded];
  };
  // What OpenCode has from the plugin in a project, asked from OpenCode itself: skills, commands, agents and servers.
  const registered = async (dir) => {
    const inData = (list) => list.filter((one) => (one.path || '').startsWith(data)).map((one) => one.name);
    const named = async (route, names) => (await service().get(route, dir)).map((one) => one.id || one.name).filter((n) => names.includes(n));
    return {
      skills: inData(await service().get('/api/skill', dir)).sort(),
      commands: (await service().get('/api/command', dir)).filter((c) => c.description !== 'The project\'s own' && ['review-pr', 'explain'].includes(c.name)).map((c) => c.name).sort(),
      agents: await named('/api/agent', ['reviewer']),
      servers: Object.keys(await serversOf(service(), dir)).sort(),
    };
  };
  const listed = async (dir) => {
    const { groups } = (await state(dir)).setup.active;
    const of = (kind) => (groups.find((g) => g.kind === kind)?.items || []).map((i) => i.name).sort();
    return { skills: of('skill'), commands: of('command'), agents: of('agent'), servers: of('mcp') };
  };
  const sync = async () => {
    await service().rpc('syncNow', A);
    await delay(1000);
  };
  const servers = (version) => ({
    'review/opencode/mcp.json': serversFile({
      lint: { type: 'local', command: [process.execPath, '${CURSOR_PLUGIN_ROOT}/scripts/server.js', serverLog, version] },
      tickets: { type: 'local', command: [path.join(root, 'no-such-program'), secret] },
    }),
  });
  const openSettings = async () => {
    await until('the settings open', async () => {
      await drive.press(',', { super: true });
      await delay(500);
      return (await nodes()).some((n) => n.role === 'tab' && n.label === 'About');
    });
    await drive.click('Team Plugins', { role: 'tab' });
    await drive.see('Open as panel');
  };
  const openChat = async (title) => {
    await drive.click('Home');
    await drive.click(title);
  };

  commitAndPush(work, {
    ...servers('v1'), 'review/scripts/server.js': serverText,
    'review/opencode/converted.json': convertedRecord(work, ['lint', 'tickets']),
    ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => `many-${String(i).padStart(2, '0')}`)
      .map((name) => [`docs/skills/${name}/SKILL.md`, SKILL(name, 'MANY')])),
  }, 'servers and many skills');
  const own = path.join(A, '.opencode', 'command', 'review-pr.md');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, '---\ndescription: The project\'s own\n---\nMine\n');

  await step('the settings start folded and count nothing; the panel has My setup above Catalog', async () => {
    await drive.click('Enable');
    await openSettings();
    for (const url of [team, other]) {
      const add = await until('a way to add a repository', async () => (
        (await drive.nodes()).find((n) => n.role === 'button' && ['Add repository', 'Add a repository'].includes(n.label))
      ));
      await drive.call('ui.click', { target: add.element, x: 4, y: 4 });
      if (add.label === 'Add a repository') {
        await drive.click('Team repository…', { role: 'menuitem' });
      }
      await drive.answer('Add team repository', url);
      await drive.answer('Branch (optional)', '');
      await row(new RegExp(`^${path.basename(url, '.git')}, up to date.*, folded$`));
    }
    assert.ok(!(await labels()).some((l) => /My setup|Active items|\d+\/\d+/.test(l)));
    for (const [title, directory] of [['Chat A', A], ['Chat B', B]]) {
      await service().post('/api/session', { title, location: { directory } });
    }
    await drive.press('escape');
    for (const title of ['Chat B', 'Chat A']) {
      await openChat(title);
      await openSettings();
      await drive.click('Open as panel');
      await row(/^Nothing is chosen for this project yet/);
    }
    await row(/^team, 0\/\d+, folded$/);
    assert.equal((await service().rpc('getState', A, { settings: true })).setup, undefined);
    assert.ok(!(await labels()).some((l) => ['Add repository', 'Add a repository', 'Add local clone', 'Remove'].includes(l)));
    await shot('empty');
  });

  await step('both projects tick the same; the lists are what OpenCode has, and a name of A\'s own is a problem in A only', async () => {
    for (const dir of [A, B]) {
      await tick(dir, 'team:review', true);
      await tick(dir, 'other:review', true);
    }
    await until('the server runs in both', async () => (await Promise.all([A, B].map((dir) => serversOf(service(), dir)))).every((all) => all.lint === 'connected' && all.tickets === 'failed'));
    for (const dir of [A, B]) {
      await until('the list is what is registered', async () => JSON.stringify(await listed(dir)) === JSON.stringify(await registered(dir)));
      const { setup, repositories } = await state(dir);
      assert.equal(repositories.reduce((n, r) => n + r.counts.active, 0), setup.active.total);
      assert.ok(repositories.every((r) => r.counts.active <= r.counts.available));
      assert.equal(setup.active.groups.reduce((n, g) => n + g.items.length, 0), setup.active.total);
    }
    const problems = async (dir) => (await state(dir)).setup.problems.map((p) => `${p.name}: ${p.text}`);
    const own = (list) => list.filter((text) => text.startsWith('review-pr'));
    assert.ok(own(await problems(A)).length > own(await problems(B)).length, JSON.stringify([await problems(A), await problems(B)]));
    assert.ok((await problems(B)).some((text) => text.startsWith('code-review')), 'two team skills have one name');
    assert.ok(!JSON.stringify(await state(A)).includes(secret));
    await row(/^tickets, .*not connected/);
    await shot('ticked');
  });

  await step('a problem and an active item lead to their rows in Catalog, also one out of sight, twice', async () => {
    await drive.call('ui.resize', { cols: 1100, rows: 620 });
    await tick(A, 'team:docs/skills/many-29', true);
    await click(/^Active items, .*folded$/);
    await click(/^Skills, .*folded$/);
    for (let i = 0; i < 2; i++) {
      await until('its row', async () => {
        if ((await labels()).some((l) => l.startsWith('many-29, team'))) {
          return true;
        }
        await focused('active').catch(() => {});
        await drive.press('down');
        return false;
      });
      await drive.pointer('active:team:docs/skills/many-29', 'right');
      await delay(500);
      await drive.click('Reveal in Catalog', { role: 'menuitem' });
      await focused('item:team:docs/skills/many-29');
      await shot(`reveal-${i}`);
      for (let up = 0; up < 60 && !(await labels()).some((l) => l.startsWith('Active items')); up++) {
        await drive.press('up');
      }
    }
    await drive.call('ui.resize', { cols: 1280, rows: 1400 });
  });

  await step('an untick by keyboard in Active items is undone by keyboard, exactly, and accepts nothing', async () => {
    const before = fs.readFileSync(setupFile, 'utf8');
    const accepted = () => fs.readdirSync(path.join(data, 'accepted')).map((f) => fs.readFileSync(path.join(data, 'accepted', f), 'utf8')).join();
    const had = accepted();
    await drive.pointer('active:team:docs/skills/many-29', 'left'); // opens its file
    await drive.click('Close');
    await drive.see('Sync now');
    await drive.pointer('active-group:skill', 'left');
    await drive.press('right');
    for (let i = 0; i < 10 && !(await drive.call('ui.state')).elements.some((e) => e.focused && e.id.startsWith('active:team:docs/skills/many-29')); i++) {
      await drive.press('down');
    }
    await focused('active:team:docs/skills/many-29');
    await drive.press('tab');
    await focused('active:team:docs/skills/many-29:box');
    await drive.press('space');
    await row(/^many-29 removed/);
    await gone(/^many-29, team/);
    await until('the focus stays in the list', async () => (await drive.call('ui.state')).elements.some((e) => e.focused && /^(active|undo|section|attention|customizations|repo)/.test(e.id)));
    await shot('undo');
    // another chat and back: still there, and never in the other project
    await openChat('Chat B');
    await row(new RegExp(`${path.basename(B)}$`));
    assert.ok(!(await labels()).some((l) => l.startsWith('Undo removing ')));
    await openChat('Chat A');
    await click(/^many-29 removed/);
    await focused('active:team:docs/skills/many-29');
    assert.equal(fs.readFileSync(setupFile, 'utf8'), before);
    assert.equal(accepted(), had);
    await gone(/^Undo removing /);
  });

  await step('a change of chat never shows the numbers of the other project', async () => {
    await tick(B, 'team:docs/skills/many-28', true);
    await tick(B, 'team:docs/skills/many-27', true);
    const total = async (dir) => String((await state(dir)).setup.active.total);
    const [inA, inB] = [await total(A), await total(B)];
    assert.notEqual(inA, inB);
    await openChat('Chat B'); // it shows its own numbers of before until it has asked again
    await row(new RegExp(`^Active items, ${inB}`));
    await openChat('Chat A');
    await row(new RegExp(`^Active items, ${inA}`));
    for (const [title, dir, wanted] of [['Chat B', B, inB], ['Chat A', A, inA], ['Chat B', B, inB], ['Chat A', A, inA]]) {
      await openChat(title);
      const end = Date.now() + 1200;
      let seen = 0;
      while (Date.now() < end) {
        const all = await labels();
        const active = all.find((l) => l.startsWith('Active items'));
        if (all.includes(`${path.basename(dir)}, ${dir}`) && active) { // the row of the project
          seen++;
          assert.ok(active.startsWith(`Active items, ${wanted}`) || active.includes('loading'), `${dir}: ${active}`);
        }
      }
      assert.ok(seen > 0, title);
    }
  });

  await step('a skill deleted by the team still runs while its repository keeps its previous version, and is listed', async () => {
    const link = path.join(work, 'docs', 'linked.md');
    fs.rmSync(path.join(work, 'docs', 'skills', 'many-29'), { recursive: true });
    fs.symlinkSync('../review/scripts/check.sh', link);
    commitAndPush(work, {}, 'delete a skill and add a link');
    await sync();
    const names = async () => (await service().get('/api/skill', A)).map((s) => s.name);
    assert.ok((await names()).includes('many-29'), 'it runs');
    await until('it is listed', async () => (await listed(A)).skills.includes('many-29'));
    await until('one row for the repository', async () => (await state(A)).setup.problems.filter((p) => p.name === 'team').length === 1);
    await shot('kept');
    fs.rmSync(link);
    commitAndPush(work, {}, 'remove the link');
    await sync();
    await until('it stops', async () => !(await names()).includes('many-29') && !(await listed(A)).skills.includes('many-29'));
    assert.ok(!(await state(A)).setup.problems.some((p) => p.name === 'team'));
  });

  await step('a changed server and agent wait: Needs attention leads to Accept, and the agent\'s previous version is counted', async () => {
    const agent = 'review/opencode/agents/reviewer.md';
    const { total } = (await state(A)).setup.active;
    commitAndPush(work, { ...servers('v2'), [agent]: fs.readFileSync(path.join(work, agent), 'utf8').replace('REVIEWER PROMPT', 'CHANGED PROMPT') }, 'change a server and an agent');
    await sync();
    await until('they wait', async () => (await state(A)).setup.problems.filter((p) => ['lint', 'reviewer'].includes(p.name)).length === 2);
    const now = await state(A);
    assert.equal(now.setup.active.total, total - 1, 'the server stopped, the agent still runs');
    await drive.see('Mark all seen');
    assert.match(now.setup.active.groups.find((g) => g.kind === 'agent').items[0].note, /previous version in use/);
    await shot('waiting');
    await drive.pointer((await drive.element('problem:')).id, 'left');
    await until('a row of Catalog has the focus', async () => (await drive.call('ui.state')).elements.some((e) => e.focused && e.id.startsWith('item:')));
    assert.ok((await state(A)).setup.problems.some((p) => p.name === 'lint'), 'nothing was accepted');
    await service().rpc('acceptPaused', A, { ids: ['team:review/opencode/mcp/lint', 'team:review/opencode/agents/reviewer.md'] });
    await until('it runs', async () => (await serversOf(service(), A)).lint === 'connected');
    assert.equal(startsIn(serverLog).at(-1).version, 'v2');
    await until('all are counted', async () => (await state(A)).setup.active.total === total);
  });

  await step('one customization is removed and the others reset, in this project only', async () => {
    const inB = await choices(B);
    await click(/^team, (.* · )?\d+\/\d+.*, open$/); // the row in focus scrolled the list, and the pointer needs these rows in view
    await click(/^Project customizations, \+\d+ −\d+.*folded$/);
    await drive.pointer('choice:other:review', 'right');
    await delay(500);
    await drive.click('Remove customization', { role: 'menuitem' });
    await until('it is gone', async () => !(await choices(A))[0].includes('other:review'));
    await shot('customizations');
    await drive.pointer('customizations', 'right');
    await delay(500);
    await drive.click('Reset project customizations…', { role: 'menuitem' });
    await until('the question', async () => (await nodes()).some((n) => n.role === 'button' && n.label === 'Cancel'));
    await shot('reset');
    await drive.click('Reset');
    await until('all are gone', async () => (await choices(A)).flat().length === 0);
    await row(/^Nothing is chosen for this project yet/);
    assert.deepEqual(await choices(B), inB);
    assert.deepEqual((await itemsOf(A)).filter((i) => i.selected), []);
  });

  await step('below 768 points the panel is in More…', async () => {
    await openChat('Chat B');
    for (const cols of [760, 420]) {
      await drive.call('ui.resize', { cols, rows: 900 });
      await until('the narrow layout', async () => (await nodes()).some((n) => n.role === 'tab' && n.label === 'More...'));
      if (!(await labels()).includes('My setup, open')) {
        await drive.click('More...', { role: 'tab' });
        await delay(500);
        await drive.click('Team Plugins');
      }
      await row(/^Active items, \d+/);
      await shot(`narrow-${cols}`);
    }
    await drive.call('ui.resize', { cols: 1280, rows: 1400 });
  });
}

module.exports = { setupScenario };
