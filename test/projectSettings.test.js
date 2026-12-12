'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stringList, projectScopes, projectValues, readProjectScope } = require('../lib/projectSettings');

const folder = (name) => ({ uri: { toString: () => `file:///${name}` } });
const config = (values = {}) => ({
  inspect: (key) => (key in values ? values[key] : undefined),
});
const TARGETS = { folder: 'FOLDER', workspace: 'WORKSPACE' };

// scopes over folders a and b and the workspace, each with its own configuration
function fixture() {
  const folders = [folder('a'), folder('b')];
  const configs = new Map([
    [folders[0], config({ k: { workspaceFolderValue: ['a', 3] } })],
    [folders[1], config({})],
  ]);
  const workspaceConfig = config({ k: { workspaceValue: ['w'] } });
  const calls = [];
  const options = {
    folders,
    configOf: (f) => {
      calls.push(f);
      return configs.get(f);
    },
    workspaceConfigOf: () => {
      calls.push('workspace');
      return workspaceConfig;
    },
    targets: TARGETS,
  };
  return { folders, configs, workspaceConfig, calls, options };
}

test('projectScopes lists the folders, then the workspace', () => {
  const f = fixture();
  const scopes = projectScopes(f.options);
  assert.deepEqual(
    scopes.map((s) => [s.valueKey, s.target, s.folder]),
    [
      ['workspaceFolderValue', 'FOLDER', f.folders[0]],
      ['workspaceFolderValue', 'FOLDER', f.folders[1]],
      ['workspaceValue', 'WORKSPACE', null],
    ],
  );
  assert.equal(scopes[0].config, f.configs.get(f.folders[0]));
  assert.equal(scopes[2].config, f.workspaceConfig);
});

test('projectScopes leaves out the folder `except` without asking for its configuration', () => {
  const f = fixture();
  const scopes = projectScopes({ ...f.options, except: folder('a') }); // another object, the same uri
  assert.deepEqual(scopes.map((s) => s.folder), [f.folders[1], null]);
  scopes.forEach((s) => s.config);
  assert.deepEqual(f.calls, [f.folders[1], 'workspace']);
});

test('projectScopes asks for a configuration each time it is read, not when the list is made', () => {
  const f = fixture();
  const scopes = projectScopes(f.options);
  assert.deepEqual(f.calls, []);
  scopes[2].config;
  scopes[0].config;
  scopes[2].config;
  assert.deepEqual(f.calls, ['workspace', f.folders[0], 'workspace']);
});

test('projectScopes without the workspace, or without folders', () => {
  const f = fixture();
  assert.deepEqual(projectScopes({ ...f.options, withWorkspace: false }).map((s) => s.folder), f.folders);
  const none = projectScopes({ ...f.options, folders: undefined });
  assert.deepEqual(none.map((s) => s.folder), [null]);
  assert.equal(none[0].target, 'WORKSPACE');
});

test('projectValues reads the workspace first, then the folders, and drops what is not a string', () => {
  const f = fixture();
  assert.deepEqual(projectValues(projectScopes(f.options), 'k'), ['w', 'a']);
  assert.deepEqual(projectValues(projectScopes(f.options), 'missing'), []);
});

test('projectValues gives each raw value to parse', () => {
  const f = fixture();
  const seen = [];
  const values = projectValues(projectScopes(f.options), 'k', (raw) => {
    seen.push(raw);
    return [`parsed:${JSON.stringify(raw)}`];
  });
  assert.deepEqual(seen, [['w'], ['a', 3], undefined]);
  assert.deepEqual(values, ['parsed:["w"]', 'parsed:["a",3]', 'parsed:undefined']);
});

test('readProjectScope reads the lists and says which are set', () => {
  const c = config({
    projectEnabled: { workspaceFolderValue: ['a', 1, 'b'] },
    projectPlugins: { workspaceFolderValue: [] },
    projectDisabled: { workspaceValue: ['x'] },
  });
  assert.deepEqual(readProjectScope(c, 'workspaceFolderValue'), {
    enabled: ['a', 'b'],
    legacy: [],
    disabled: [],
    hasEnabled: true,
    hasLegacy: true,
    hasDisabled: false,
  });
  assert.deepEqual(readProjectScope(c, 'workspaceValue'), {
    enabled: [],
    legacy: [],
    disabled: ['x'],
    hasEnabled: false,
    hasLegacy: false,
    hasDisabled: true,
  });
});

test('readProjectScope applies normalize to each list', () => {
  const c = config({ projectEnabled: { workspaceValue: ['a'] }, projectDisabled: { workspaceValue: ['b'] } });
  const scope = readProjectScope(c, 'workspaceValue', (ids) => ids.map((id) => `n:${id}`));
  assert.deepEqual(scope.enabled, ['n:a']);
  assert.deepEqual(scope.legacy, []);
  assert.deepEqual(scope.disabled, ['n:b']);
});

test('stringList keeps the strings of an array and nothing else', () => {
  assert.deepEqual(stringList(undefined), []);
  assert.deepEqual(stringList('a'), []);
  assert.deepEqual(stringList({ 0: 'a' }), []);
  assert.deepEqual(stringList(['a', 1, null, 'b']), ['a', 'b']);
});
