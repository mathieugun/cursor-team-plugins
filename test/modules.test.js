'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const LIB = path.join(__dirname, '..', 'lib');

// module name -> the sibling modules it requires, at the top level or lazily
function requireGraph() {
  const graph = new Map();
  for (const file of fs.readdirSync(LIB).filter((n) => n.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(LIB, file), 'utf8');
    const deps = new Set([...text.matchAll(/require\(\s*'\.\/([\w-]+)(?:\.js)?'\s*\)/g)].map((m) => m[1]));
    graph.set(file.slice(0, -3), [...deps]);
  }
  return graph;
}

// The first cycle found as a list of module names (the first one repeated at the end), or null.
function findCycle(graph) {
  const done = new Set();
  const walk = (name, stack) => {
    if (stack.includes(name)) {
      return [...stack.slice(stack.indexOf(name)), name];
    }
    if (done.has(name)) {
      return null;
    }
    for (const dep of graph.get(name) || []) {
      const cycle = walk(dep, [...stack, name]);
      if (cycle) {
        return cycle;
      }
    }
    done.add(name);
    return null;
  };
  for (const name of graph.keys()) {
    const cycle = walk(name, []);
    if (cycle) {
      return cycle;
    }
  }
  return null;
}

test('no module of lib/ is in a require cycle', () => {
  const graph = requireGraph();
  assert.ok(graph.size > 20, 'the graph was not read');
  assert.equal(findCycle(graph), null);
});

test('findCycle finds a cycle in a graph that has one', () => {
  const graph = new Map([['a', ['b']], ['b', ['c']], ['c', ['a']], ['d', []]]);
  assert.deepEqual(findCycle(graph), ['a', 'b', 'c', 'a']);
});

test('lib/catalog.js requires presets at the top level only', () => {
  const lines = fs.readFileSync(path.join(LIB, 'catalog.js'), 'utf8').split(/\r?\n/);
  const requires = lines.filter((line) => line.includes("require('./presets')"));
  assert.equal(requires.length, 1);
  assert.match(requires[0], /^const \{ parsePresets \} = require\('\.\/presets'\);$/);
});
