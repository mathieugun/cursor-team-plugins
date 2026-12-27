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

function createRpcHandlers({ getManager, reload, getContextInfo, retryServer }) {
  return {
    getState: wrapHandler(async (input) => {
      const mgr = getManager();
      const info = typeof getContextInfo === 'function' ? await getContextInfo() : {};
      return mgr.getState({ ...info, shown: input.shown });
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
      const mgr = getManager();
      return mgr.toggleItem({ id: input.id, checked: input.checked });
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
