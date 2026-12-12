'use strict';

// Seeds a realistic team plugin repository (`acme`) and sample workspace for capturing README screenshots and GIFs.
//
// Usage:
//   node scripts/make-demo.js [dir]              Create/recreate <dir> (default: %TEMP%/tp-demo)
//   node scripts/make-demo.js push-update [dir]  Push a commit by Alice (updates code-review, adds api-docs)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { removeTree } = require('../lib/fsUtil');

const DEFAULT_DIR = path.join(os.tmpdir(), 'tp-demo');

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.error ? r.error.message : r.stderr}`);
  }
  return r.stdout.trim();
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function identity(name, email) {
  return ['-c', `user.name=${name}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false'];
}

function populateRepo(work) {
  writeFile(
    work,
    '.cursor-plugin/marketplace.json',
    `${JSON.stringify(
      {
        name: 'acme',
        plugins: [
          { name: 'review', source: 'review' },
          { name: 'docs', source: 'docs' },
          { name: 'release', source: 'release' },
        ],
      },
      null,
      2,
    )}\n`,
  );

  // Plugin 1: review
  writeFile(
    work,
    'review/.cursor-plugin/plugin.json',
    `${JSON.stringify(
      {
        name: 'review',
        description: 'Code review checklist, house style and PR tooling.',
      },
      null,
      2,
    )}\n`,
  );
  writeFile(
    work,
    'review/skills/code-review/SKILL.md',
    [
      '---',
      'name: code-review',
      'description: Review a pull request for correctness, edge cases and maintainability.',
      '---',
      '',
      '# Code review',
      '',
      '1. Check error handling and boundary conditions.',
      '2. Verify public API changes are covered by tests.',
      '3. Flag unclear naming or unnecessary complexity.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'review/skills/security-check/SKILL.md',
    [
      '---',
      'name: security-check',
      'description: Audit diffs for injection risks, secret leaks and missing auth checks.',
      '---',
      '',
      '# Security check',
      '',
      '- Confirm user input is validated before reaching SQL, shell or file paths.',
      '- Check that secrets and tokens are never logged or committed.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'review/rules/style.mdc',
    [
      '---',
      'description: House JavaScript style and error-handling conventions.',
      'alwaysApply: true',
      '---',
      '',
      'Prefer small, pure functions. Never swallow errors without logging context.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'review/commands/review-pr.md',
    [
      '---',
      'description: Summarize the current branch diff and run the team review checklist.',
      '---',
      '',
      'Inspect the diff against `main` and apply the `code-review` skill.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'review/agents/reviewer.md',
    [
      '---',
      'name: reviewer',
      'description: Focused reviewer for pull requests and risky refactors.',
      '---',
      '',
      'Review changes carefully and report concrete findings with file and line references.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'review/mcp.json',
    `${JSON.stringify(
      {
        mcpServers: {
          lint: { command: 'npx', args: ['-y', '@acme/lint-mcp'] },
          tickets: { url: 'https://mcp.acme.example/tickets' },
        },
      },
      null,
      2,
    )}\n`,
  );

  // Plugin 2: docs
  writeFile(
    work,
    'docs/.cursor-plugin/plugin.json',
    `${JSON.stringify(
      {
        name: 'docs',
        description: 'README, changelog and API documentation skills.',
      },
      null,
      2,
    )}\n`,
  );
  writeFile(
    work,
    'docs/skills/write-readme/SKILL.md',
    [
      '---',
      'name: write-readme',
      'description: Write or update a project README from the codebase.',
      '---',
      '',
      '# Write README',
      '',
      'Keep examples runnable and link to architecture notes for deep details.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'docs/rules/changelog.mdc',
    [
      '---',
      'description: Format release notes using Keep a Changelog sections.',
      'globs: "CHANGELOG.md"',
      '---',
      '',
      'Group entries under Added, Changed and Fixed in plain user-facing language.',
      '',
    ].join('\n'),
  );

  // Plugin 3: release (with hooks)
  writeFile(
    work,
    'release/.cursor-plugin/plugin.json',
    `${JSON.stringify(
      {
        name: 'release',
        description: 'Release checklist and pre-push safety hooks.',
      },
      null,
      2,
    )}\n`,
  );
  writeFile(
    work,
    'release/skills/cut-release/SKILL.md',
    [
      '---',
      'name: cut-release',
      'description: Prepare a version bump, changelog entry and release tag.',
      '---',
      '',
      '# Cut release',
      '',
      'Verify tests pass on main before tagging a release.',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'release/hooks/hooks.json',
    `${JSON.stringify(
      {
        version: 1,
        hooks: {
          beforeShellExecution: [{ command: './scripts/check-tag.sh' }],
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFile(work, 'release/scripts/check-tag.sh', '#!/usr/bin/env sh\nexit 0\n');
}

function createDemo(root) {
  const dir = path.resolve(root);
  if (fs.existsSync(dir)) {
    removeTree(dir);
  }
  fs.mkdirSync(dir, { recursive: true });

  const bare = path.join(dir, 'acme-plugins.git');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-demo-work-'));
  try {
    populateRepo(work);
    git(['init', '-q', '-b', 'main'], work);
    git(['add', '-A'], work);
    git([...identity('Bob', 'bob@acme.example'), 'commit', '-q', '-m', 'Initial acme team plugins'], work);
    git(['clone', '-q', '--bare', work, bare], dir);
  } finally {
    removeTree(work);
  }

  const repoUrl = bare.split(path.sep).join('/');
  const ws = path.join(dir, 'acme-web');
  writeFile(
    ws,
    '.vscode/settings.json',
    `${JSON.stringify(
      {
        'teamPlugins.projectEnabled': ['acme:review'],
        'teamPlugins.projectRepositories': [{ name: 'acme', url: repoUrl }],
      },
      null,
      2,
    )}\n`,
  );
  writeFile(
    ws,
    '.cursor/rules/api-routes.mdc',
    [
      '---',
      'description: Conventions for HTTP route handlers in this service.',
      'globs: "src/routes/**/*.js"',
      '---',
      '',
      'Validate request payloads at the route boundary and return structured JSON errors.',
      '',
    ].join('\n'),
  );
  writeFile(ws, 'AGENTS.md', '# acme-web\n\nRun `npm test` before finishing any change.\n');
  writeFile(
    ws,
    'src/index.js',
    "'use strict';\n\nfunction greet(name) {\n  return `Hello, ${name}`;\n}\n\nmodule.exports = { greet };\n",
  );

  console.log(`Demo created in: ${dir}`);
  console.log(`  Repository: ${repoUrl}`);
  console.log(`  Workspace:  ${ws}`);
  console.log('');
  console.log('Suggested recording steps:');
  console.log(`  1. Open ${ws} in Cursor (the project already requires acme:review).`);
  console.log('  2. Click "Add repository" on the missing-repository banner in Team Plugins.');
  console.log('  3. Expand "docs" and tick "write-readme" (shows partial plugin 1/2 + pie chart).');
  console.log(`  4. Run: node scripts/make-demo.js push-update "${dir}"`);
  console.log('  5. Click "Sync now" in Cursor -> capture sidebar.png and what-changed.png.');
  console.log('  6. Edit review/skills/code-review -> show Local changes diff -> Push to a new branch… for demo.gif.');
}

function pushUpdate(root) {
  const dir = path.resolve(root);
  const bare = path.join(dir, 'acme-plugins.git');
  if (!fs.existsSync(bare)) {
    throw new Error(`${bare} not found. Run "node scripts/make-demo.js" first.`);
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-demo-update-'));
  try {
    git(['clone', '-q', bare, work], dir);
    writeFile(
      work,
      'review/skills/code-review/SKILL.md',
      [
        '---',
        'name: code-review',
        'description: Review a pull request for correctness, edge cases and maintainability.',
        '---',
        '',
        '# Code review',
        '',
        '1. Check error handling and boundary conditions.',
        '2. Verify public API changes are covered by tests.',
        '3. Flag unclear naming or unnecessary complexity.',
        '4. Check database migrations for backwards compatibility.',
        '',
      ].join('\n'),
    );
    writeFile(
      work,
      'docs/skills/api-docs/SKILL.md',
      [
        '---',
        'name: api-docs',
        'description: Document public HTTP endpoints with request and response examples.',
        '---',
        '',
        '# API docs',
        '',
        'Include status codes, error payloads and curl examples for every endpoint.',
        '',
      ].join('\n'),
    );
    git(['add', '-A'], work);
    git(
      [...identity('Alice', 'alice@acme.example'), 'commit', '-q', '-m', 'Add migration check and api-docs skill'],
      work,
    );
    git(['push', '-q', 'origin', 'main'], work);
  } finally {
    removeTree(work);
  }
  console.log(`Pushed Alice's update to ${bare}. Click "Sync now" in Cursor.`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === 'push-update') {
    pushUpdate(args[1] || DEFAULT_DIR);
  } else {
    createDemo(args[0] || DEFAULT_DIR);
  }
}

module.exports = { createDemo, pushUpdate };
