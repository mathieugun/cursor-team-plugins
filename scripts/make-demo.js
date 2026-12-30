'use strict';

// Seeds a realistic team plugin repository (`acme`) and two sample workspaces (`acme-web` and `acme-api`)
// for capturing README screenshots and GIFs.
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
          { name: 'debug', source: 'debug' },
        ],
        teamPresets: {
          backend: {
            description: 'Everyday code review and README writing',
            enable: ['review', 'docs/skills/write-readme'],
          },
          debugging: {
            description: 'Temporary request tracing and incident notes',
            enable: ['debug'],
          },
        },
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

  // Plugin 4: debug (temporary debugging preset with measurable context cost)
  writeFile(
    work,
    'debug/.cursor-plugin/plugin.json',
    `${JSON.stringify(
      {
        name: 'debug',
        description: 'Request tracing and incident notes for temporary debugging sessions.',
      },
      null,
      2,
    )}\n`,
  );
  writeFile(
    work,
    'debug/skills/trace-requests/SKILL.md',
    [
      '---',
      'name: trace-requests',
      'description: Trace failing HTTP requests across logs, headers, upstream timeouts and retry loops.',
      '---',
      '',
      '# Trace requests',
      '',
      '1. Capture the request ID, status code, latency and upstream target.',
      '2. Compare failing and healthy payloads before changing retry or timeout logic.',
      '3. Narrow the root cause to one boundary (auth, routing, storage or downstream API).',
      '',
    ].join('\n'),
  );
  writeFile(
    work,
    'debug/rules/incident-notes.mdc',
    [
      '---',
      'description: Capture timeline, hypotheses and verified findings while investigating an incident.',
      'alwaysApply: true',
      '---',
      '',
      'During active debugging, record every hypothesis, the command or log line that tested it, and whether it was',
      'confirmed or ruled out. Separate temporary workarounds from the root-cause fix, and include the exact request ID',
      'and service version when summarizing findings so teammates can reproduce the issue without rerunning the trace.',
      '',
    ].join('\n'),
  );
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
  const webWs = path.join(dir, 'acme-web');
  writeFile(
    webWs,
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
  writeFile(webWs, 'AGENTS.md', '# acme-web\n\nRun `npm test` before finishing any change.\n');
  writeFile(
    webWs,
    'src/index.js',
    "'use strict';\n\nfunction greet(name) {\n  return `Hello, ${name}`;\n}\n\nmodule.exports = { greet };\n",
  );

  const apiWs = path.join(dir, 'acme-api');
  writeFile(
    apiWs,
    '.cursor/rules/service-handlers.mdc',
    [
      '---',
      'description: Conventions for background jobs and API handlers in acme-api.',
      'globs: "src/handlers/**/*.js"',
      '---',
      '',
      'Log structured context with the request ID on every error path.',
      '',
    ].join('\n'),
  );
  writeFile(apiWs, 'AGENTS.md', '# acme-api\n\nKeep endpoint responses backwards compatible.\n');
  writeFile(
    apiWs,
    'src/handlers/health.js',
    "'use strict';\n\nfunction healthCheck() {\n  return { ok: true };\n}\n\nmodule.exports = { healthCheck };\n",
  );

  console.log(`Demo created in: ${dir}`);
  console.log(`  Repository: ${repoUrl}`);
  console.log(`  Workspace:  ${webWs}`);
  console.log(`  Workspace:  ${apiWs}`);
  console.log('');
  console.log('Suggested recording steps:');
  console.log(`  1. Open ${webWs} in Cursor.`);
  console.log(`  2. In Team Plugins, add ${repoUrl}; skip or preview the "backend" team preset (Esc skips).`);
  console.log('  3. In My setup, click "Choose a preset…" -> preview "backend" -> "Copy and use in this project…".');
  console.log('  4. In Catalog, tick "docs/rules/changelog.mdc" (glob-matched rule; Project customizations +1), then click the inline "Save current setup as…" button on the preset row to save "Full-stack" and switch acme-web to it (status bar shows Full-stack · ~67).');
  console.log(`  5. Open ${apiWs} in a second window, use "Full-stack", and untick "security-check" (private exclusion in acme-api; ~50 tokens there, ~67 in acme-web).`);
  console.log('  6. In acme-web with the sidebar closed, click the status bar entry -> "Add temporarily…" -> add the "debugging" team preset and "release/skills/cut-release" (status bar updates to Full-stack · ◷ 2 · ~190).');
  console.log('  7. Choose "Keep in this project" on "trace-requests", then "Clear all temporary additions" from the status bar picker (drops to Full-stack · ~88; confirm acme-api received neither temporary addition).');
  console.log(`  8. Run: node scripts/make-demo.js push-update "${dir}"`);
  console.log('  9. Click "Sync now" in Catalog -> capture docs/media/sidebar.png and docs/media/what-changed.png.');
  console.log('  10. Edit review/skills/code-review -> show Local changes diff -> Push to a new branch… for docs/media/demo.gif.');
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
