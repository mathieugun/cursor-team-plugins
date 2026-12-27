'use strict';

// Whether a team server works, from what `ctx.mcp.list()` says of it. OpenCode's `error` text can hold the command line, the
// stderr or the body of an answer, with their tokens: only fixed words and small numbers leave this file.

const STATUSES = new Set(['connected', 'pending', 'needs_auth', 'failed', 'disabled']);

// The reason of a failure, sorted by the texts of OpenCode 2.6.7. Those of an ended program and of an HTTP answer go on with
// what the server wrote: only their start and their end are looked at.
function reasonOf(error) {
  const text = typeof error === 'string' ? error : '';
  if (text.startsWith('NotFound: ChildProcess.spawn')) {
    return { reason: 'no-program' };
  }
  if (text.startsWith('PermissionDenied: ChildProcess.spawn')) {
    return { reason: 'not-allowed' };
  }
  if (text.startsWith('NotFound: FileSystem.access')) {
    return { reason: 'no-folder' };
  }
  const ended = /^Connection closed: MCP server process exited(?: with code (\d{1,10})\b)?/.exec(text);
  if (ended) {
    return { reason: 'ended', ...(ended[1] ? { code: Number(ended[1]) } : {}) };
  }
  if (text === 'Request timed out') {
    return { reason: 'no-answer' };
  }
  const negotiation = text.startsWith('Version negotiation');
  if (negotiation && /ECONNREFUSED|ENOTFOUND/.test(text)) {
    return { reason: 'unreachable' };
  }
  const http = (negotiation || text.startsWith('Error POSTing to endpoint')) && /\(HTTP (\d{3})\)$/.exec(text);
  return http ? { reason: 'http', code: Number(http[1]) } : { reason: 'other' };
}

// status: that of one server. Gives { status }, with `reason` and maybe `code` for a failed one; null for a status that isn't
// known.
function connectionOf(status) {
  const name = status?.status;
  if (!STATUSES.has(name)) {
    return null;
  }
  return name === 'failed' ? { status: name, ...reasonOf(status.error) } : { status: name };
}

module.exports = { connectionOf };
