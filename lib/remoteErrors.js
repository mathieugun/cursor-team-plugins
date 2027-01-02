'use strict';

// Classifies the failures of git commands that talk to the team repository, and words them with what to do about them.
// Pure: never requires vscode.

const { parseGitUrl } = require('./gitUrl');

const RULES = [
  ['hostKeyChanged', /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for \S+ has changed/i],
  ['hostKeyUnknown', /Host key verification failed/i],
  [
    'unreachable',
    /Could not resolve host|Could not resolve hostname|Failed to connect to|Connection refused|Connection timed out|Network is unreachable|No route to host|Operation timed out|Could not connect to server|Temporary failure in name resolution|Name or service not known|No such host is known/i,
  ],
  ['sshAuth', /Permission denied \((?:publickey|[^)]*keyboard-interactive)|incorrect passphrase/i],
  ['credentials', /could not read (?:Username|Password)|Cannot prompt because user interactivity has been disabled/i],
  [
    'authFailed',
    /Authentication failed for|Invalid username or (?:password|token)|HTTP Basic: Access denied|returned error: 401/i,
  ],
  ['pushRejected', /\[remote rejected\]/i],
  ['notFastForward', /\[rejected\].*\((?:fetch first|non-fast-forward)\)/i],
  ['denied', /returned error: 403|Permission to \S+ denied|You are not allowed to push|access denied/i],
  ['branchNotFound', /Remote branch \S+ not found in upstream|couldn't find remote ref/i],
  [
    'notFound',
    /does not appear to be a git repository|repository '[^']*' does not exist|Repository not found|repository '[^']*' not found|returned error: 404|could not be found or you don't have permission|TF401019/i,
  ],
];

// The reason a git command failed ('timeout', 'hostKeyUnknown', ...), or null when it is not a known one.
function classify(result) {
  if (result && result.timedOut) {
    return 'timeout';
  }
  const stderr = String((result && result.stderr) || '');
  for (const [reason, regex] of RULES) {
    if (regex.test(stderr)) {
      return reason;
    }
  }
  return null;
}

// The host of a git URL, '' for a local path. The credentials go first (withoutCredentials): no character of a password
// (a raw `@`, a space) can end up in the host, nor a query of a URL without a path. Git's `<transport>::` prefix and
// extra slashes (`https:///host`) are skipped.
function remoteHost(url) {
  const p = parseGitUrl(withoutCredentials(url));
  if (p.kind === 'url') {
    return p.scheme === 'file' ? '' : p.host;
  }
  // one letter is a drive (`C:/x`), a backslash a Windows path
  return p.kind === 'scp' && p.host.length > 1 && !/\\/.test(`${p.user ?? ''}${p.host}`) ? p.host : '';
}

function detailOf(reason, stderr) {
  const lines = String(stderr || '').split(/\r?\n/);
  if (reason === 'pushRejected') {
    // the server's own words: its `remote: error:` line first, never a progress line of --progress
    const remote = lines
      .map((line) => /^remote:(.*)$/.exec(line))
      .filter((m) => m && m[1].trim() !== '')
      .map((m) => m[1].trim())
      .filter((text) => !/\d+% \(\d+\/\d+\)|^Total \d+/.test(text));
    const said = remote.find((text) => /^error:/i.test(text)) || remote[0];
    if (said) {
      return said;
    }
    for (const line of lines) {
      if (/\[remote rejected\]/i.test(line)) {
        const p = /\(([^)]*)\)\s*$/.exec(line);
        return p ? p[1] : '';
      }
    }
    return '';
  }
  const rule = RULES.find(([name]) => name === reason);
  if (!rule) {
    return '';
  }
  for (const line of lines) {
    if (rule[1].test(line)) {
      return line.trim().replace(/^(?:fatal: |error: |remote: |ssh: )/, '');
    }
  }
  return '';
}

// The last sentence of the messages about a setting, which each extension has under another name: by reason.
const CURSOR_HINTS = {
  denied: 'Ask for access, or check its URL in teamPlugins.repositories.',
  branchNotFound: 'Switch to the default branch, or check its branch in teamPlugins.repositories.',
  notFound: 'Check its URL in teamPlugins.repositories.',
};
const OPENCODE_HINTS = {
  denied: 'Ask for access, or check its URL in team-plugins.json.',
  branchNotFound: 'Correct or remove its "branch" in team-plugins.json, then Sync now.',
  notFound: 'Check its URL in team-plugins.json.',
};

// { message, actions } for a reason. The message has no prefix (the extension adds `Team plugins: `); actions are ids
// the extension maps to buttons. `op` is 'read', 'push' (push to the followed branch), 'branch' (push of a new
// branch) or 'merge' (push of a merge of the default branch into the followed branch). `inProject`: the branch is
// pinned in the project's .vscode/settings.json, not in the user settings.
function describeRemote(reason, { url, branch, op = 'read', detail = '', limitMs, inProject = false } = {}) {
  const H = remoteHost(url) || url;
  const D = detail ? ` (${detail})` : '';
  const B = branch || 'the branch';
  switch (reason) {
    case 'timeout':
      return {
        message: `no answer from ${H} for ${Math.round(limitMs / 1000)} s, so git was stopped. If it's an SSH URL, SSH may be waiting for a question it can't ask here (host key, passphrase): open a terminal to answer it, or use the ssh that comes with Git.`,
        actions: ['terminal', 'retry'],
      };
    case 'hostKeyChanged':
      return {
        message: `the SSH host key of ${H} has changed. It happens when the server is reinstalled, or in an attack: ask the server's admin for the new fingerprint before you remove the old key (ssh-keygen -R ${H}). Nothing is synced until then.`,
        actions: ['showLog'],
      };
    case 'hostKeyUnknown':
      return {
        message: `SSH does not know the host key of ${H} yet (first connection). Open a terminal, check the fingerprint it shows against the one the server's admin gives you, answer yes, then Sync now.`,
        actions: ['terminal', 'retry'],
      };
    case 'unreachable':
      return {
        message: `cannot reach ${H}${D}. Offline, VPN down or DNS? The plugins already cloned keep working; the next update tries again.`,
        actions: ['retry'],
      };
    case 'sshAuth':
      return {
        message: `SSH could not log in to ${H}: no key, a key the server doesn't accept, or a key with a passphrase (not supported yet: use a key without one for this server). Open a terminal to see what SSH says, then Sync now.`,
        actions: ['terminal', 'retry'],
      };
    case 'credentials':
      return {
        message: `git has no stored credentials for ${H} and can't ask for them in the background. Open a terminal and sign in once (git keeps them if a credential helper is set up: Git Credential Manager on Windows), then Sync now.`,
        actions: ['terminal', 'retry'],
      };
    case 'authFailed':
      return {
        message: `${H} refused your credentials (wrong password, or an expired or revoked token). Open a terminal and sign in again, then Sync now.`,
        actions: ['terminal', 'retry'],
      };
    case 'pushRejected':
      if (op === 'merge') {
        return {
          message: `the server refused the push to ${B}${D}: a protected branch or a server rule. Nothing was merged in your clone: propose the merge as a pull request on the hosting service instead.`,
          actions: ['showLog'],
        };
      }
      return op === 'branch'
        ? {
            message: `the server refused the new branch ${B}${D}: a server rule on branch names, or on who may create branches. Try another branch name, or ask the repository's admins.`,
            actions: ['pushToBranch', 'showLog'],
          }
        : {
            message: `the server refused the push to ${B}${D}: a protected branch or a server rule. Open a pull request instead: your changes go to a new branch that this repository then follows, and the hosting service's page to propose them opens.`,
            actions: ['pullRequest', 'showLog'],
          };
    case 'notFastForward':
      if (op === 'merge') {
        return {
          message: `someone changed ${B} on the server in the meantime: nothing was merged in your clone. Sync now, then merge again.`,
          actions: ['retry'],
        };
      }
      return { message: `someone pushed to ${B} in the meantime: try again.`, actions: ['retryPush'] };
    case 'denied':
      if (op === 'merge') {
        return {
          message: `you have no write access to ${url}${D}: nothing was merged in your clone. Ask for write access.`,
          actions: ['showLog'],
        };
      }
      if (op === 'push') {
        return {
          message: `you have no write access to ${url}${D}. Open a pull request if you may create branches, or ask for write access.`,
          actions: ['pullRequest', 'showLog'],
        };
      }
      if (op === 'branch') {
        return {
          message: `you have no write access to ${url}${D}: the server refused a new branch too. Ask for write access (pull requests from a fork are not supported).`,
          actions: ['showLog'],
        };
      }
      return {
        message: `you have no access to ${url}${D}. ${CURSOR_HINTS.denied}`,
        actions: ['repositories', 'showLog'],
      };
    case 'branchNotFound':
      if (inProject) {
        return {
          message: `branch ${B} not found on ${url}: deleted after a merge, or misspelt. Switch to the default branch, or check the branch this project pins in .vscode/settings.json (teamPlugins.projectRepositories).`,
          actions: ['switchToDefault'],
        };
      }
      return {
        message: `branch ${B} not found on ${url}: deleted after a merge, or misspelt. ${CURSOR_HINTS.branchNotFound}`,
        actions: branch ? ['switchToDefault', 'repositories'] : ['repositories'],
      };
    case 'notFound':
      return {
        message: `repository ${url} not found, or you have no access to it. ${CURSOR_HINTS.notFound}`,
        actions: ['repositories', 'showLog'],
      };
    default:
      return { message: '', actions: [] };
  }
}

// The result of a failed network git command: { kind: 'offline' | 'error', reason, message, actions }, or
// { kind: 'error', message: fallbackMessage } when the failure is not a known one.
function remoteResult(result, { url, branch, op } = {}, fallbackMessage) {
  const reason = classify(result);
  if (!reason) {
    return { kind: 'error', message: fallbackMessage };
  }
  return {
    kind: reason === 'unreachable' ? 'offline' : 'error',
    reason,
    ...describeRemote(reason, {
      url,
      branch,
      op,
      detail: detailOf(reason, result.stderr),
      limitMs: result.limitMs,
    }),
  };
}

// A sync or check result of a clone whose branch the project pins: a branch not found names the project's settings.
// Other results are returned as they are.
function projectBranchResult(result, { url, branch }) {
  if (!result || result.reason !== 'branchNotFound') {
    return result;
  }
  const described = describeRemote('branchNotFound', { url, branch, inProject: true });
  return { ...result, ...described, message: redactUrls(described.message) };
}

// A sync result as OpenCode words it. The state file keeps Cursor's words, so this is for what is shown or answered. Results
// without such a sentence are returned as they are.
function openCodeResult(result) {
  const hint = CURSOR_HINTS[result?.reason];
  return hint && String(result.message).endsWith(hint)
    ? { ...result, message: result.message.slice(0, -hint.length) + OPENCODE_HINTS[result.reason] }
    : result;
}

// A token is often the user part of an HTTPS URL; an SSH user name is no secret and SSH needs it, so only its password
// goes. A scheme has two characters at least (`C://dir@x/` is a Windows path) and may be followed by one slash or more
// than two (git reads `https:///user:pw@host/x` and `https::https:/user:pw@host/x` as HTTPS URLs with that user info).
// A `file:` URL has no credentials: `file:///alice@work/x` is a path, left as it is.
function stripUserinfo(all, scheme, userinfo) {
  if (/(?:^|::)file:/i.test(scheme)) {
    return all;
  }
  if (/(?:^|::)(?:ssh|git\+ssh|ssh\+git):\/+$/i.test(scheme)) {
    return `${scheme}${userinfo.split(':')[0]}@`;
  }
  return scheme;
}

// One URL (a setting, a repository's name, its host) without its credentials: the user info is everything up to the last
// `@` before the first `/`, `?` or `#` after the scheme's slashes (curl accepts any other character in a password,
// spaces and quotes included). Git's `<transport>::` prefix is kept. Nothing after the authority is touched
// (`https://h/r?u=https://b@m/p` keeps its query).
function withoutCredentials(url) {
  if (url === null || url === undefined) {
    return '';
  }
  return String(url).replace(/^((?:[a-z][a-z0-9+.-]*::)?[a-z][a-z0-9+.-]+:\/+)([^/?#]*)@/i, stripUserinfo);
}

// Whether a URL that would be saved holds a user name or a password that isn't SSH's user name. A user name alone counts, as
// a token is often pasted there. So does an HTTP port that isn't a number: it is a password with a raw `/`, `?` or `#`
// (`https://user:pa/ss@host/x`), where the user info ends too early to be seen as one.
function hasCredentials(url) {
  const { scheme, port } = parseGitUrl(url);
  return withoutCredentials(url) !== String(url ?? '') || (/^https?$/.test(scheme) && /\D/.test(port ?? ''));
}

// Free text (the log, a message, a notification) with the credentials of every URL in it removed. A URL can start
// anywhere and its user info runs to the last `@` before a line break, `/`, `?` or `#` (a password pasted with a space
// is still removed): it may remove more than the user info (`https://a.test and b@c.test/x` -> `https://c.test/x`)
// but never less.
function redactUrls(text) {
  if (text === null || text === undefined) {
    return '';
  }
  return String(text).replace(/([a-z][a-z0-9+.-]+:\/+)([^\r\n/?#]*)@/gi, stripUserinfo);
}

// The last net for what the user sees (and pastes into a bug report): `base` (vscode.window's dialogs or the Test-mode
// recorder) with every notification's text, and the `detail` of a modal dialog's options, passed through redactUrls.
function redactingUi(base) {
  const options = (o) =>
    o && typeof o === 'object' && typeof o.detail === 'string' ? { ...o, detail: redactUrls(o.detail) } : o;
  const wrap = (name) => (text, ...rest) => base[name](redactUrls(text), ...rest.map(options));
  return {
    ...base,
    showInformationMessage: wrap('showInformationMessage'),
    showWarningMessage: wrap('showWarningMessage'),
    showErrorMessage: wrap('showErrorMessage'),
  };
}

const SHORT_CAUSES = {
  timeout: 'no answer',
  unreachable: 'no answer',
  hostKeyChanged: 'SSH host key',
  hostKeyUnknown: 'SSH host key',
  sshAuth: 'sign-in needed',
  credentials: 'sign-in needed',
  authFailed: 'sign-in needed',
  denied: 'no access',
  pushRejected: 'no access',
  notFound: 'not found',
  branchNotFound: 'branch not found',
};

// Why a sync failed in two or three words, for a row that has no room for the message. result: what the sync answered.
function shortCause(result) {
  if (result?.kind === 'conflict') {
    return 'sync conflict';
  }
  return SHORT_CAUSES[result?.reason] || 'sync failed';
}

module.exports = {
  classify,
  shortCause,
  remoteHost,
  describeRemote,
  remoteResult,
  projectBranchResult,
  openCodeResult,
  withoutCredentials,
  hasCredentials,
  redactUrls,
  redactingUi,
};
