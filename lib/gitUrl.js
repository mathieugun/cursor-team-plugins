'use strict';

// The parts of a Git URL, for the code that reads its host or path. Which URLs are accepted is each caller's rule.
// Pure: never requires vscode.

// Git's explicit transport prefix: `https::https://host/x` is an HTTPS URL.
const TRANSPORT = /^[a-z][a-z0-9+.-]*::/i;

// A scheme has two characters at least (`C://dir` is a Windows path).
const URL_FORM = /^([a-z][a-z0-9+.-]+):(\/+)([^/?#]*)(.*)$/is;
const SCP_FORM = /^(?:([^@/]+)@)?(\[[^/\]]+\]|[^/:]+):(.*)$/s;

// { user, host, path } of `[user@]host:path` (an IPv6 host keeps its brackets), or null. A drive path (`C:/x`) has this
// form too: the caller decides.
function parseScp(text) {
  const m = SCP_FORM.exec(text);
  return m ? { user: m[1] ?? null, host: m[2], path: m[3] } : null;
}

// { transport, kind, scheme, user, host, port, path } of a Git URL, text kept as written except the lower-cased scheme.
// `transport` is the `<transport>::` prefix or ''. `kind` is 'url', 'scp' or 'path' (neither: `path` is all the text after
// `transport`).
// `user` is the whole user info, up to the last `@` before the first `/`, `?` or `#` (a password may hold a raw `@`);
// `user` and `port` are null when absent, and `port` is '' for `host:`. `path` of a 'url' is everything after the
// authority, query included. One slash after the scheme (`https:/h/x`) is a URL only after a transport prefix: git
// reads it as `host:path` otherwise.
function parseGitUrl(url) {
  const text = String(url || '');
  const transport = (TRANSPORT.exec(text) || [''])[0];
  const rest = text.slice(transport.length);
  const m = URL_FORM.exec(rest);
  if (m && (transport || m[2].length > 1)) {
    const at = m[3].lastIndexOf('@');
    const [, host, port = null] = /^(\[[^\]]*\]|[^:]*)(?::(.*))?$/s.exec(m[3].slice(at + 1));
    const user = at < 0 ? null : m[3].slice(0, at);
    return { transport, kind: 'url', scheme: m[1].toLowerCase(), user, host, port, path: m[4] };
  }
  const scp = parseScp(rest);
  if (scp) {
    return { transport, kind: 'scp', scheme: '', port: null, ...scp };
  }
  return { transport, kind: 'path', scheme: '', user: null, host: '', port: null, path: rest };
}

module.exports = { TRANSPORT, parseScp, parseGitUrl };
