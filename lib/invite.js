'use strict';

const { TRANSPORT } = require('./gitUrl');
const { nameError } = require('./names');
const { withoutCredentials } = require('./remoteErrors');
const { normalizeUrl } = require('./repos');

const DEFAULT_SCHEME = 'cursor';
const DEFAULT_EXTENSION_ID = 'mathieugun.cursor-team-plugins';
const NETWORK_SCHEME = /^(?:https?|ssh|git):\/\/([^/?#\s]+)/i;
const SCP_LIKE = /^(?:([^/@:\\\s]+)@)?([^/@:\\\s][^/:\\\s]*):(.+)$/;

function hasControlChars(s, includeSpace = false) {
  const limit = includeSpace ? 0x20 : 0x1f;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code <= limit || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isNetworkGitUrl(url) {
  const s = String(url || '').trim();
  if (!s || s.startsWith('-') || hasControlChars(s, false)) {
    return false;
  }
  if (TRANSPORT.test(s)) {
    return false;
  }
  if (s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(s)) {
    return false;
  }
  const schemeMatch = NETWORK_SCHEME.exec(s);
  if (schemeMatch) {
    const authority = schemeMatch[1];
    const at = authority.lastIndexOf('@');
    const host = at >= 0 ? authority.slice(at + 1) : authority;
    return host.length > 0 && !host.startsWith('-');
  }
  if (s.includes('://') || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(s)) {
    return false;
  }
  const scpMatch = SCP_LIKE.exec(s);
  if (scpMatch) {
    const user = scpMatch[1];
    const host = scpMatch[2];
    const rest = scpMatch[3];
    if ((!user && !host.includes('.')) || host.startsWith('-') || rest.startsWith('//') || rest.startsWith('\\\\')) {
      return false;
    }
    return true;
  }
  return false;
}

function buildInviteLink({
  scheme = DEFAULT_SCHEME,
  extensionId = DEFAULT_EXTENSION_ID,
  url,
  branch = '',
  preset = '',
} = {}) {
  const cleanUrl = withoutCredentials(String(url || '').trim()).trim();
  if (!cleanUrl) {
    throw new Error('Repository URL is empty');
  }
  if (!isNetworkGitUrl(cleanUrl)) {
    throw new Error('Invite links only support network Git URLs (HTTPS, SSH, or git://)');
  }
  const cleanBranch = String(branch || '').trim();
  const cleanPreset = String(preset || '').trim();
  if (cleanPreset && nameError(cleanPreset)) {
    throw new Error('Invalid preset name');
  }
  const enc = (v) => encodeURIComponent(encodeURIComponent(v));
  let query = `url=${enc(cleanUrl)}`;
  if (cleanBranch) {
    query += `&branch=${enc(cleanBranch)}`;
  }
  if (cleanPreset) {
    query += `&preset=${enc(cleanPreset)}`;
  }
  return `${scheme}://${extensionId}/add?${query}`;
}

function parseInviteUri(uri) {
  const p = String((uri && uri.path) || '').replace(/\/+$/, '');
  if (p !== '/add') {
    return { ok: false, error: 'Unsupported invite link path.' };
  }
  const params = new Map();
  const rawQuery = String((uri && uri.query) || '');
  for (const part of rawQuery.split('&')) {
    if (!part) {
      continue;
    }
    const idx = part.indexOf('=');
    const key = idx < 0 ? part : part.slice(0, idx);
    const raw = idx < 0 ? '' : part.slice(idx + 1);
    if (params.has(key)) {
      continue;
    }
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
    params.set(key, decoded);
  }
  const rawUrl = (params.get('url') || '').trim();
  const branch = (params.get('branch') || '').trim();
  const preset = (params.get('preset') || '').trim();
  if (!rawUrl) {
    return { ok: false, error: 'Missing repository URL.' };
  }
  if (hasControlChars(rawUrl, false)) {
    return { ok: false, error: 'Invalid repository URL.' };
  }
  const url = withoutCredentials(rawUrl).trim();
  if (!isNetworkGitUrl(url)) {
    return { ok: false, error: 'Invalid repository URL.' };
  }
  if (branch && (branch.startsWith('-') || hasControlChars(branch, true))) {
    return { ok: false, error: 'Invalid branch name.' };
  }
  if (preset && nameError(preset)) {
    return { ok: false, error: 'Invalid preset name.' };
  }
  return { ok: true, url, branch, preset };
}

function inviteTarget(d, { readOrigin } = {}) {
  if (!d || d.kind === 'drafts') {
    return { ok: false, error: 'Drafts cannot be shared with an invite link.' };
  }
  let rawUrl = '';
  if (d.kind === 'managed') {
    rawUrl = d.url || '';
  } else if (d.kind === 'local') {
    rawUrl = readOrigin ? readOrigin(d) || '' : '';
    if (!rawUrl) {
      return { ok: false, error: 'has no origin remote URL to share.' };
    }
  } else {
    return { ok: false, error: 'Unsupported repository kind.' };
  }
  const url = withoutCredentials(String(rawUrl).trim()).trim();
  if (!isNetworkGitUrl(url)) {
    return { ok: false, error: 'Invite links only support network Git URLs (HTTPS, SSH, or git://).' };
  }
  return { ok: true, url, branch: '' };
}

function findConfiguredRepo(configured, normalizedUrl, { readOrigin, platform } = {}) {
  const list = Array.isArray(configured) ? configured : [];
  const managed = list.find((d) => d.kind === 'managed' && !d.duplicateOf && d.normalized === normalizedUrl);
  if (managed) {
    return managed;
  }
  for (const d of list) {
    if (d.kind !== 'local' || d.duplicateOf) {
      continue;
    }
    if (d.normalized === normalizedUrl) {
      return d;
    }
    const origin = readOrigin ? readOrigin(d) : '';
    if (origin && normalizeUrl(origin, platform) === normalizedUrl) {
      return d;
    }
  }
  return null;
}

function alreadyConfiguredMessage(existing, { label, branch = '' } = {}) {
  const name = label || (existing && existing.name) || '';
  if (existing && existing.kind === 'managed' && branch && existing.branch !== branch) {
    const current = existing.branch || 'the default branch';
    return `Team plugins: ${name} is already configured (following ${current}, not ${branch}).`;
  }
  return `Team plugins: ${name} is already configured. Pick its plugins in the Team Plugins view.`;
}

module.exports = {
  isNetworkGitUrl,
  buildInviteLink,
  parseInviteUri,
  inviteTarget,
  findConfiguredRepo,
  alreadyConfiguredMessage,
};
