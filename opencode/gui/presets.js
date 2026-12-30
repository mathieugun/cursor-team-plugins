'use strict';

// The flows of the presets: what a row of the settings page or the panel's picker starts, and the one dialog, with its
// stack of views. The server part works everything out (opencode/presets.js). Self-contained: see init.js.

const { drawPreset, boxesOf } = require('./presetDialog');
const { drawTemporary } = require('./temporaryDialog');

const DIALOG_ID = 'presets';

const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
const sized = (preset) => [items(preset.items), preset.cost].filter(Boolean).join(' · ');
const folderName = (directory) => String(directory).split(/[\\/]/).filter(Boolean).pop() || directory;
const messageOf = (err) => (err && err.message ? err.message : String(err));
// The actions that change this project's setup, and so name it.
const forProject = (action) => ['use', 'save', 'absorb'].includes(action.type) || (action.type === 'copy' && action.use);

// deps: rpc(method, input, options), notifyError, notifySuccess, invalidate, languageOf(file), focusComposer().
// A flow is { location, project, directory, composer? }: where it started and whose setup it changes. It keeps them whatever
// is in front later. One of the settings page has no project. composer: it started at the control above the message box or
// its command, and ends with the focus there.
function createPresetFlows(ctx, ui, deps) {
  const Dialog = ctx.GetService('Dialog');
  const { rpc, notifyError, notifySuccess, invalidate } = deps;
  const stack = []; // the views of the dialog, the one in front last
  let dialog = null;
  const filter = ctx.CreateEditor ? ctx.CreateEditor('') : null;

  const redraw = () => dialog?.Refresh?.();
  let drawings = 0; // the rows of the picker are drawn again only when this differs
  let adding = false; // a temporary addition that was chosen is under way
  filter?.Changed?.Connect(redraw);

  const call = (flow, method, input) => rpc(method, input, flow.location ? { directory: flow.location } : undefined);
  const request = (flow, action, more) => ({ ...(forProject(action) ? { project: flow.project } : {}), action, ...more });
  const libraryOf = async (flow) => (await call(flow, 'getState', { settings: true }))?.presets || { mine: [], team: [] };
  // whether a view still is in the dialog: the answer of one that is gone is ignored
  const alive = (view) => stack.includes(view);

  function open(view) {
    const first = stack.length === 0;
    stack.push(view);
    if (first) {
      Dialog.Open(DIALOG_ID, {});
    }
    redraw();
  }

  // Never at a refresh, nor for a flow of the panel or the settings: it would take the keyboard from where the user is.
  const ended = (flow) => {
    if (flow?.composer) {
      deps.focusComposer();
    }
  };

  function close() {
    const flow = stack[0]?.flow;
    stack.length = 0;
    Dialog.Close();
    ended(flow);
  }

  function back() {
    const left = stack.pop();
    if (stack.length === 0) {
      Dialog.Close();
      ended(left?.flow);
    }
    redraw();
  }

  // ---- what each view asks ----------------------------------------------------------------------------------------

  async function ask(view) {
    const { flow, kind } = view;
    if (kind === 'temporary') {
      return call(flow, 'listTemporary', { project: flow.project });
    }
    if (kind === 'look' && view.source) {
      return call(flow, 'previewTemporary', { project: flow.project, source: view.source });
    }
    if (kind === 'file') {
      return call(flow, 'getItemFile', { id: view.id });
    }
    if (kind === 'look') {
      return call(flow, 'previewPreset', request(flow, view.action));
    }
    if (kind === 'team') {
      return call(flow, 'getPreset', { team: view.team, ...(flow.project ? { project: flow.project } : {}) });
    }
    return call(flow, 'getPreset', view.id ? { id: view.id } : {});
  }

  // Asks for what a view shows, again when it was asked before. Only the answer to the last question counts.
  async function load(view) {
    const seq = (view.seq || 0) + 1;
    view.seq = seq;
    view.loading = true;
    redraw();
    let data;
    try {
      data = await ask(view);
    } catch (err) {
      if (!alive(view) || view.seq !== seq) {
        return;
      }
      view.loading = false;
      view.message = messageOf(err);
      // what was ticked no longer fits the preset: the editor is asked again, and then keeps the ticks that still have a box
      const under = stack[stack.indexOf(view) - 1];
      if (view.kind === 'look' && view.action?.type === 'edit' && under?.kind === 'editor') {
        stack.splice(stack.indexOf(view), 1);
        under.message = view.message;
        await load(under);
      }
      redraw();
      return;
    }
    if (!alive(view) || view.seq !== seq) {
      return;
    }
    view.loading = false;
    view.data = data;
    if (view.kind === 'editor') {
      const boxes = new Set(boxesOf(data).map((box) => box.key));
      [...view.changes.keys()].filter((key) => !boxes.has(key)).forEach((key) => view.changes.delete(key));
    }
    redraw();
  }

  async function show(view) {
    const next = { message: '', data: null, ...view };
    open(next);
    await load(next);
  }

  // ---- saving -------------------------------------------------------------------------------------------------------

  // view: the one whose button saves, which shows a failure and is then asked again.
  async function save(view, action, token) {
    if (view.busy) {
      return;
    }
    view.busy = true;
    view.message = '';
    redraw();
    try {
      await call(view.flow, 'savePreset', request(view.flow, action, token ? { token } : {}));
    } catch (err) {
      view.busy = false;
      if (!alive(view)) {
        notifyError(messageOf(err));
      } else {
        view.message = messageOf(err);
        await again(view);
      }
      invalidate();
      return;
    }
    view.busy = false;
    // from the settings page nothing was chosen yet: it says where that is done
    const next = view.flow.project ? '' : '. Choose it in the Team Plugins panel of a project.';
    notifySuccess(action.name ? `Saved ${action.name} in My presets${next}` : 'Saved');
    if (alive(view)) {
      close();
    }
    invalidate();
  }

  // Asks a view again after its save was refused. A preset that came into use since it was to be deleted needs a
  // replacement first.
  async function again(view) {
    if (view.action?.type === 'delete' && !view.action.replacement) {
      const { mine } = await libraryOf(view.flow);
      const preset = mine.find((p) => p.id === view.action.id);
      if (preset && (preset.isDefault || preset.projects > 0)) {
        const replacement = await pickReplacement(preset, mine);
        if (replacement) {
          view.action = { ...view.action, replacement };
        }
      }
    }
    if (alive(view)) {
      view.data = null;
      await load(view);
    }
  }

  // ---- temporary additions ----------------------------------------------------------------------------------------

  // shown: the preview that was added, whose first line is the scope.
  function added(label, shown, from) {
    notifySuccess(`Added ${label} temporarily. ${shown.view.about[0]}`);
    if (stack.at(-1) === from && from) {
      close();
    }
    invalidate();
  }

  const addOf = (flow, source, { token }) => call(flow, 'addTemporary', { project: flow.project, source, token });

  // What was chosen is added at once when it runs no code, else it is shown first. from: the view that it was chosen in.
  async function choose(flow, source, label, from = null) {
    if (adding) {
      return;
    }
    adding = true;
    if (from) {
      from.message = '';
    }
    try {
      const shown = await call(flow, 'previewTemporary', { project: flow.project, source });
      if (from && !alive(from)) {
        return; // cancelled meanwhile
      }
      if (shown.runsCode) {
        // The picker version has been checked. The token now guards the confirmation and the preview can be refreshed.
        const { version: _version, ...choice } = source;
        open({ kind: 'look', flow, source: choice, label, message: '', data: shown });
        return;
      }
      await addOf(flow, source, shown);
      added(label, shown, from);
    } catch (err) {
      if (from && alive(from)) {
        from.message = messageOf(err);
        await load(from); // what it lists may be out of date
      } else {
        notifyError(messageOf(err));
      }
      invalidate();
    } finally {
      adding = false;
    }
  }

  // view: the look at an addition that runs code, whose button adds it. A refusal shows it again.
  async function confirmAddition(view) {
    if (view.busy) {
      return;
    }
    view.busy = true;
    view.message = '';
    redraw();
    try {
      await addOf(view.flow, view.source, view.data);
    } catch (err) {
      view.busy = false;
      if (!alive(view)) {
        notifyError(messageOf(err));
      } else {
        view.message = messageOf(err);
        await again(view);
      }
      invalidate();
      return;
    }
    view.busy = false;
    added(view.label, view.data, view);
  }

  const openTemporary = (flow) => {
    filter?.SetText('');
    return show({ kind: 'temporary', flow });
  };

  // ---- names --------------------------------------------------------------------------------------------------------

  // A new name, or null when cancelled. A name that another preset has is asked again.
  async function askName(flow, title, initial, exceptId) {
    const { mine } = await libraryOf(flow);
    let body = 'Name of the preset';
    let value = initial;
    for (;;) {
      const answer = await Dialog.PromptAsync({ title, body, initial: value });
      const name = typeof answer === 'string' ? answer.trim() : '';
      if (!name) {
        return null;
      }
      if (!mine.some((p) => p.id !== exceptId && p.name === name)) {
        return name;
      }
      body = 'You already have a preset with this name. Choose another name.';
      value = name;
    }
  }

  // Runs a flow that isn't in the dialog: a failure is said as a message.
  async function guarded(run) {
    try {
      await run();
    } catch (err) {
      notifyError(messageOf(err));
    }
  }

  // ---- the library, from the settings page --------------------------------------------------------------------------

  const edit = (flow, id, name) => {
    filter?.SetText('');
    return show({ kind: 'editor', flow, id, name, changes: new Map() });
  };

  const create = (flow) => guarded(async () => {
    const name = await askName(flow, 'New preset', '');
    if (name) {
      await edit(flow, null, name);
    }
  });

  // duplicate and rename, which are saved without a last look
  async function direct(flow, action) {
    await call(flow, 'savePreset', { action });
    invalidate();
  }

  const duplicate = (flow, preset) => guarded(async () => {
    const name = await askName(flow, `Duplicate ${preset.name}`, `${preset.name} copy`);
    if (name) {
      await direct(flow, { type: 'duplicate', id: preset.id, name });
    }
  });

  const rename = (flow, preset) => guarded(async () => {
    const name = await askName(flow, `Rename ${preset.name}`, preset.name, preset.id);
    if (name && name !== preset.name) {
      await direct(flow, { type: 'rename', id: preset.id, name });
    }
  });

  const look = (flow, action) => show({ kind: 'look', flow, action });
  const makeDefault = (flow, preset) => look(flow, { type: 'default', id: preset.id });

  async function pickReplacement(preset, mine) {
    return Dialog.SelectAsync({
      title: `Replace ${preset.name} wherever it is used`,
      options: mine.filter((p) => p.id !== preset.id).map((p) => ({ value: p.id, label: p.name, description: sized(p) })),
    });
  }

  const remove = (flow, preset) => guarded(async () => {
    const { mine } = await libraryOf(flow);
    if (mine.length < 2) {
      notifyError('Create another personal preset before deleting your only preset.');
      return;
    }
    const now = mine.find((p) => p.id === preset.id) || preset;
    let replacement;
    if (now.isDefault || now.projects > 0) {
      replacement = await pickReplacement(now, mine);
      if (!replacement) {
        return;
      }
    }
    await look(flow, { type: 'delete', id: preset.id, ...(replacement ? { replacement } : {}) });
  });

  // ---- team presets ----------------------------------------------------------------------------------------------

  const openTeam = (flow, { repoKey, name }, scope) => show({ kind: 'team', flow, team: { repoKey, name }, scope });
  const openFile = (flow, id) => show({ kind: 'file', flow, id });

  // view: the team preset's. use: also use the copy in the flow's project.
  const copy = (view, use) => guarded(async () => {
    const name = await askName(view.flow, use ? 'Copy and use in this project' : 'Make a personal copy', view.data.name);
    if (name && alive(view)) {
      await look(view.flow, { type: 'copy', team: view.team, name, follow: false, use });
    }
  });

  // After a repository is added: its team presets, if it has any.
  const offer = (flow, repoKey) => guarded(async () => {
    const presets = (await libraryOf(flow)).team.filter((preset) => preset.repoKey === repoKey);
    if (presets.length > 0) {
      open({ kind: 'teams', flow, title: `Presets of ${presets[0].repoName}`, presets, message: '' });
    }
  });

  // ---- the panel's picker -------------------------------------------------------------------------------------------

  // state: the panel's answer of getState.
  const pick = (flow, state) => guarded(async () => {
    const { project, presets } = state;
    const inUse = project.preset.id;
    const fallback = presets.mine.find((p) => p.isDefault);
    const picked = await Dialog.SelectAsync({
      title: `Preset for ${folderName(flow.directory)}`,
      placeholder: 'Search presets',
      value: project.followsDefault ? 'default' : `mine:${inUse}`,
      options: [
        ...presets.mine.map((p) => ({
          value: `mine:${p.id}`,
          label: p.name,
          description: [p.id === inUse && 'in use', p.isDefault && 'default', sized(p)].filter(Boolean).join(' · '),
          group: 'My presets',
        })),
        { value: 'default', label: 'Use default', description: `Follow ${fallback?.name}`, group: 'My presets' },
        ...presets.team.map((p, index) => ({
          value: `team:${index}`, label: p.name, description: `${p.repoName} · ${sized(p)}`, group: 'Team presets',
        })),
        { value: 'temporary', label: 'Add temporarily…', description: 'Keep this setup and add tools to it', group: 'This setup' },
      ],
    });
    if (!picked) {
      ended(flow);
      return;
    }
    if (picked === 'default') {
      await look(flow, { type: 'use', id: null });
    } else if (picked.startsWith('mine:')) {
      await look(flow, { type: 'use', id: picked.slice('mine:'.length) });
    } else if (picked.startsWith('team:')) {
      await openTeam(flow, presets.team[Number(picked.slice('team:'.length))], state.setup?.temporary?.scope);
    } else if (picked === 'temporary') {
      await openTemporary(flow);
    }
  });

  const saveSetup = (flow) => guarded(async () => {
    const name = await askName(flow, 'Save current setup as', '');
    if (name) {
      await look(flow, { type: 'save', name, follow: false });
    }
  });

  const saveCustomizations = (flow) => look(flow, { type: 'absorb' });

  // ---- the dialog ---------------------------------------------------------------------------------------------------

  const handlers = {
    back,
    close,
    redraw,
    openTeam: (view, preset) => openTeam(view.flow, preset),
    openFile: (view, id) => openFile(view.flow, id),
    copy,
    follow: (view, follow) => {
      if (view.busy || Boolean(view.action.follow) === follow) {
        return;
      }
      view.action = { ...view.action, follow };
      view.message = '';
      return load(view);
    },
    confirm: (view) => (view.source ? confirmAddition(view) : save(view, view.action, view.data.token)),
    choose: (view, row) => choose(view.flow, row.source, row.label, view),
    addTeam: (view) => choose(view.flow, { kind: 'team', ...view.team }, view.data.name, view),
    saveEditor: (view) => {
      const changes = [...view.changes.values()];
      const { version } = view.data;
      if (view.id) {
        view.message = '';
        return look(view.flow, { type: 'edit', id: view.id, changes, version });
      }
      return save(view, { type: 'create', name: view.name, changes, version });
    },
  };

  dialog = ctx.AddDialog({
    id: DIALOG_ID,
    title: 'Team plugin presets',
    size: 'large',
    onDismiss: () => {
      const flow = stack[0]?.flow;
      stack.length = 0;
      ended(flow);
    },
    render() {
      const view = stack.at(-1);
      if (!view) {
        return ui.col({}, []);
      }
      const on = { ...handlers, depth: stack.length, filter, languageOf: deps.languageOf, version: () => ++drawings };
      return view.kind === 'temporary' ? drawTemporary(ui, view, on) : drawPreset(ui, view, on);
    },
  });

  return { pick, saveSetup, saveCustomizations, offer, create, edit, duplicate, rename, makeDefault, remove, openTeam, openTemporary, choose };
}

module.exports = { createPresetFlows, DIALOG_ID };
