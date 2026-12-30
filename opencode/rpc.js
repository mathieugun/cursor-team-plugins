'use strict';

// Plain-object OpenCode RPC definition and handler wrapper for id "team-plugins".
// Declares explicit error types so OpenCode does not collapse errors into rpc.internal.

const { redactUrls } = require('../lib/remoteErrors');

const RPC_ID = 'team-plugins';
const ERROR_TYPES = Object.freeze(['validation', 'config_invalid', 'not_found', 'git_error', 'busy', 'stale']);
const ERROR_SET = new Set(ERROR_TYPES);

// OpenCode 2.6.7 validates RPC input/output/error/event schemas via Standard Schema (`'~standard' in schema`).
const ANY_SCHEMA = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: RPC_ID,
    validate: (value) => ({ value }),
  }),
});

const ERROR_SCHEMAS = Object.freeze(
  Object.fromEntries(ERROR_TYPES.map((type) => [type, ANY_SCHEMA])),
);

const METHOD_DEF = Object.freeze({
  input: ANY_SCHEMA,
  output: ANY_SCHEMA,
  errors: ERROR_SCHEMAS,
});

const RPC_DEFINITION = {
  id: RPC_ID,
  events: {
    stateChanged: {
      schema: ANY_SCHEMA,
    },
  },
  methods: {
    getState: METHOD_DEF,
    syncNow: METHOD_DEF,
    addRepository: METHOD_DEF,
    addLocalRepository: METHOD_DEF,
    setUpdateInterval: METHOD_DEF,
    removeRepository: METHOD_DEF,
    toggleItem: METHOD_DEF,
    resetChoices: METHOD_DEF,
    undoUntick: METHOD_DEF,
    listTemporary: METHOD_DEF,
    previewTemporary: METHOD_DEF,
    addTemporary: METHOD_DEF,
    removeTemporary: METHOD_DEF,
    keepTemporary: METHOD_DEF,
    getPreset: METHOD_DEF,
    previewPreset: METHOD_DEF,
    savePreset: METHOD_DEF,
    getDiff: METHOD_DEF,
    acceptPaused: METHOD_DEF,
    getItemFile: METHOD_DEF,
    getItemChanges: METHOD_DEF,
    markSeen: METHOD_DEF,
    retryServer: METHOD_DEF,
    reload: METHOD_DEF,
  },
};

function wrapHandler(fn) {
  return async (input, rpcCtx) => {
    try {
      return await fn(input || {}, rpcCtx);
    } catch (err) {
      const code = err && typeof err.code === 'string' && ERROR_SET.has(err.code) ? err.code : 'git_error';
      const message = redactUrls(err && err.message ? err.message : String(err));
      if (rpcCtx && typeof rpcCtx.error === 'function') {
        // OpenCode's rpcCtx.error returns an RpcError instance (it does not throw).
        throw rpcCtx.error(code, message);
      }
      throw err;
    }
  };
}

// projectKey: that of this instance's project.
function createRpcHandlers({ getManager, reload, getContextInfo, retryServer, projectKey }) {
  // A change names the project that its window was showing: never one that is worked out here.
  const target = ({ project }) => {
    if (typeof project !== 'string' || !project) {
      throw Object.assign(new Error('The project of the change is required'), { code: 'validation' });
    }
    if (project !== projectKey) {
      throw Object.assign(new Error('This change was for another project. Try again.'), { code: 'stale' });
    }
    return project;
  };
  // A preset request from a panel names its project; one from the settings page names none. `context` is what tells the
  // names that are taken there.
  const presetRequest = async (input) => {
    if (input.project === undefined || input.project === null) {
      return { project: null, context: {} };
    }
    const project = target(input);
    return { project, context: await projectContext() };
  };
  const projectContext = async () => {
    const { projectDir = '', builtins = {}, directory = '', loadedItems = [], delivered = false } =
      typeof getContextInfo === 'function' ? await getContextInfo() : {};
    // what the project loaded is where the estimate of a change starts
    return { projectDir, builtins, directory, loadedItems, delivered };
  };
  // one of the temporary additions of a project, which each request names
  const temporaryRequest = async (input) => ({ project: target(input), context: await projectContext() });
  return {
    getState: wrapHandler(async (input) => {
      const mgr = getManager();
      const info = typeof getContextInfo === 'function' ? await getContextInfo() : {};
      return mgr.getState({ ...info, settings: Boolean(input.settings), shown: input.shown });
    }),
    syncNow: wrapHandler(async (input) => {
      const mgr = getManager();
      return mgr.syncNow({
        startup: Boolean(input.startup),
        timed: Boolean(input.timed),
        repoKeys: Array.isArray(input.repoKeys) ? input.repoKeys : null,
      });
    }),
    addRepository: wrapHandler(async (input) => {
      const mgr = getManager();
      return mgr.addRepository({ url: input.url, branch: input.branch });
    }),
    addLocalRepository: wrapHandler(async (input) => getManager().addLocalRepository({ path: input.path })),
    setUpdateInterval: wrapHandler(async (input) => getManager().setUpdateInterval({ minutes: input.minutes })),
    removeRepository: wrapHandler(async (input) => {
      const mgr = getManager();
      return mgr.removeRepository({ key: input.key });
    }),
    toggleItem: wrapHandler(async (input) => {
      const project = target(input);
      return getManager().toggleItem({ project, id: input.id, checked: input.checked, undo: input.undo === true });
    }),
    resetChoices: wrapHandler(async (input) => {
      const project = target(input);
      return getManager().resetChoices({ project, id: input.id });
    }),
    undoUntick: wrapHandler(async (input) => {
      const project = target(input);
      return getManager().undoUntick({ project, id: input.id });
    }),
    listTemporary: wrapHandler(async (input) => {
      const request = await temporaryRequest(input);
      return getManager().listTemporary(request);
    }),
    previewTemporary: wrapHandler(async (input) => {
      const request = await temporaryRequest(input);
      return getManager().previewTemporary({ source: input.source, ...request });
    }),
    addTemporary: wrapHandler(async (input) => {
      const request = await temporaryRequest(input);
      return getManager().addTemporary({ source: input.source, token: input.token, ...request });
    }),
    removeTemporary: wrapHandler(async (input) => {
      const project = target(input);
      return getManager().removeTemporary({ project, ids: input.ids });
    }),
    keepTemporary: wrapHandler(async (input) => {
      const project = target(input);
      return getManager().keepTemporary({ project, id: input.id });
    }),
    getPreset: wrapHandler(async (input) => {
      const request = await presetRequest(input);
      return getManager().getPreset({ id: input.id, team: input.team, ...request });
    }),
    previewPreset: wrapHandler(async (input) => {
      const request = await presetRequest(input);
      return getManager().previewPreset({ action: input.action, ...request });
    }),
    savePreset: wrapHandler(async (input) => {
      const request = await presetRequest(input);
      return getManager().savePreset({ action: input.action, token: input.token, ...request });
    }),
    getDiff: wrapHandler(async (input) => {
      const mgr = getManager();
      return mgr.getDiff({ id: input.id });
    }),
    acceptPaused: wrapHandler(async (input) => {
      const mgr = getManager();
      return mgr.acceptPaused({ ids: input.ids, expectedKeys: input.expectedKeys });
    }),
    markSeen: wrapHandler(async (input) => getManager().markSeen({ seen: input.seen, id: input.id })),
    getItemFile: wrapHandler(async (input) => getManager().getItemFile({ id: input.id })),
    getItemChanges: wrapHandler(async (input) => getManager().getItemChanges({ id: input.id })),
    retryServer: wrapHandler(async ({ repoKey, id }) => {
      if (typeof repoKey !== 'string' || typeof id !== 'string') {
        throw Object.assign(new Error('retryServer needs the repoKey and the id of a server'), { code: 'validation' });
      }
      return retryServer({ repoKey, id });
    }),
    reload: wrapHandler(async (input) => reload(Boolean(input.force))),
  };
}

module.exports = {
  RPC_ID,
  ERROR_TYPES,
  RPC_DEFINITION,
  createRpcHandlers,
};
