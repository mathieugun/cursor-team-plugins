'use strict';

// The estimate of the team instructions in each request of a new chat (request 103). Sums and rounding are those of
// lib/context.js; what an item costs is what OpenCode 2.7.0 was measured to send, which isn't what Cursor sends. Pure.

const { costOf, costLines, formatTokens, perChat } = require('../lib/context');

const UNIT = 'in each request of a new chat';
// The entry of a skill in the list that the model is given: these characters, its ID, its label and its description.
const SKILL_ENTRY = 85;
// `- <name>: <description>` and its line end, for an agent that the model can start.
const AGENT_LINE = 5;
const NOT_COUNTED = 'Not counted: MCP servers and their tools, commands, and the text of skills and agents. An agent that may not use a skill or another agent gets less.';
const PROSPECTIVE = 'before a project\'s own changes';
const OPEN_CHAT = 'An open chat keeps the skills it started with.';

// The `context` that lib/context.js counts, of an item as a session gives it to OpenCode (convert.withContent); null
// when it adds nothing to a request.
function contextOf(item) {
  if (item.kind === 'rule') {
    return { apply: 'always', chars: String(item.body || '').trim().length };
  }
  const described = (chars) => ({ apply: 'description', chars: chars + String(item.description || '').length });
  if (item.kind === 'skill') {
    return item.autoinvoke === false ? { apply: 'hidden', chars: 0 } : described(SKILL_ENTRY + item.openCodeName.length + (item.label || item.openCodeName).length);
  }
  // without a mode an agent is `all`, which the model can start
  if (item.kind === 'agent' && item.agent.mode !== 'primary' && !item.agent.hidden) {
    return described(AGENT_LINE + item.openCodeName.length);
  }
  return null;
}

// Item id -> { kind, context }, of what the catalog has. effectives: effective.effectivePlugins.
function contextsOf(effectives) {
  return new Map(effectives.flatMap(({ items }) => items.map((item) => [item.id, { kind: item.kind, context: item.context || null }])));
}

// The same of what a project loaded: `context` is that of the loaded version. entries: setupView.loadedEntries.
function loadedContexts(entries) {
  return new Map([...entries].map(([key, { ref }]) => [key, { kind: ref.kind, context: ref.context || null }]));
}

const sumOf = (contexts, ids) => costOf([...ids].map((id) => contexts.get(id)).filter(Boolean));
const amount = (n) => (n > 0 ? `~${formatTokens(n)}` : '0');
const short = (cost) => (cost.total > 0 ? `~${formatTokens(cost.total)}` : '');
const line = (cost) => perChat(cost, UNIT) || `No team instructions ${UNIT}`;

function breakdown(cost) {
  const prefix = 'In each request of a new chat';
  const said = costLines(cost, prefix);
  return [...(said.length > 0 ? said : [`${prefix}: nothing`]), NOT_COUNTED];
}

// What getState says of a cost.
const costView = (cost) => ({ total: cost.total, text: short(cost), line: line(cost), lines: breakdown(cost) });

// What the model is sent for one item, '' when it is nothing that is counted.
function itemHelp(kind, context) {
  if (!context) {
    return '';
  }
  if (context.apply === 'hidden') {
    return 'Not offered to the model';
  }
  const what = { rule: 'the whole rule', skill: 'its description', agent: 'its line for the model' }[kind];
  return `In each request: ${what} (~${formatTokens(costOf([{ kind, context }]).total)} tokens)`;
}

// What a new chat costs now and after a change. loaded: what the project has now, whose cost is `from`. contexts:
// contextsOf, of the versions that would be published. before, after: the ids that get their name in the selection before
// and after, so that an item that takes a freed name comes on.
function change({ loaded, contexts, before, after }) {
  const to = new Map(loaded);
  for (const id of before) {
    if (!after.has(id)) {
      to.delete(id);
    }
  }
  // one that was chosen before and isn't loaded stays out
  for (const id of after) {
    if (!before.has(id) && !to.has(id) && contexts.has(id)) {
      to.set(id, contexts.get(id));
    }
  }
  return { from: costOf([...loaded.values()]), to: costOf([...to.values()]) };
}

// `~180 → ~240 tokens in each request of a new chat`. prospective: of presets alone, not of what a project loaded.
function changeText({ from, to }, { prospective = false } = {}) {
  const same = formatTokens(from.total) === formatTokens(to.total);
  let text = `${amount(from.total)} → ${amount(to.total)} tokens ${UNIT}`;
  if (same) {
    text = to.total > 0 ? `Stays at ~${formatTokens(to.total)} tokens ${UNIT}` : line(to);
  }
  if (prospective) {
    text += `, ${PROSPECTIVE}`;
  }
  return to.total < from.total ? `${text}. ${OPEN_CHAT}` : text;
}

const estimateText = (cost) => `${line(cost)}, ${PROSPECTIVE}`;

// What removing an addition changes. Another one can then take a freed name, and cost more.
function savesText({ from, to }) {
  if (from.total === to.total) {
    return 'Saves nothing now';
  }
  return from.total > to.total ? `Saves ~${formatTokens(from.total - to.total)} tokens` : `Adds ~${formatTokens(to.total - from.total)} tokens`;
}

module.exports = {
  UNIT, contextOf, contextsOf, loadedContexts, sumOf, short, line, breakdown, costView, itemHelp, change, changeText, estimateText,
  savesText,
};
