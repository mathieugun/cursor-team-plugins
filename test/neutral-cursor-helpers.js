'use strict';

const { makePlugin, writeFile } = require('./helpers');

const CURSOR_AGENT = 'cursor/agents/reviewer.md';
const COPY_AGENT = 'agents/reviewer.md';
const CURSOR_HOOKS = 'cursor/hooks/hooks.json';
const COPY_HOOKS = 'hooks/hooks.json';
const SKILL = 'skills/check/SKILL.md';
const SERVER_A = 'review-one';
const SERVER_B = 'review-two';
const SERVER_NATIVE = 'review-native';
const cursorAgent = (body) => `---\nname: reviewer\ndescription: Check changes.\n---\n${body}\n`;

function makeNeutralCursorRepo(dir, name = 'neutral-team', plugin = 'review') {
  writeFile(dir, '.team-plugins/marketplace.json', JSON.stringify({
    name, plugins: [{ name: plugin, source: `./${plugin}` }],
  }));
  makePlugin(dir, plugin, {
    manifest: false,
    skills: ['check'],
    extra: {
      [CURSOR_AGENT]: cursorAgent('Check the work.'),
      [CURSOR_HOOKS]: JSON.stringify({ version: 1, hooks: { sessionEnd: [{ command: 'echo neutral fixture' }] } }),
      'cursor/mcp.json': JSON.stringify({
        mcpServers: {
          [SERVER_A]: { url: 'http://127.0.0.1:9/one' },
          [SERVER_B]: { url: 'http://127.0.0.1:9/two' },
        },
      }),
      'opencode/agents/reviewer.md': '---\nname: reviewer\nmode: subagent\n---\nOpenCode instructions.\n',
      'opencode/mcp.json': JSON.stringify({ servers: { [SERVER_NATIVE]: { type: 'remote', url: 'http://127.0.0.1:9/other' } } }),
      'scripts/check.py': '# shared helper\n',
    },
  });
}

module.exports = {
  CURSOR_AGENT, COPY_AGENT, CURSOR_HOOKS, COPY_HOOKS, SKILL, SERVER_A, SERVER_B, SERVER_NATIVE, cursorAgent, makeNeutralCursorRepo,
};
