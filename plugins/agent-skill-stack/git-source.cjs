'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function gitSourceError(code, message) {
  return Object.assign(new Error(message), { code });
}

function invalidSource() {
  return gitSourceError('INVALID_URL', '源码地址无效，请使用仓库 HTTP(S) 地址、GitHub owner/repo 或有效的 GitHub tree 地址。');
}

// Git forbids these characters and forms in refs. Do not turn a ref into a
// revision expression, wildcard, or flag; a branch/tag name is always literal.
function isGitRef(ref) {
  return typeof ref === 'string' && ref.length > 0 && !ref.startsWith('-') && ref !== '@' &&
    !ref.endsWith('.') && !ref.includes('..') && !ref.includes('@{') &&
    !/[\x00-\x20\x7f~^:?*\[\\]/.test(ref) &&
    ref.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

function validateGitRef(ref) {
  if (!isGitRef(ref)) throw gitSourceError('INVALID_REF', '分支或标签名称无效。');
  return ref;
}

function decodePart(part) {
  try { return decodeURIComponent(part); }
  catch { throw invalidSource(); }
}

function validPathPart(part) {
  return part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' &&
    !/[\x00-\x1f\x7f/\\:*?"<>|]/.test(part) && !/[. ]$/.test(part);
}

function parseSource(input) {
  if (typeof input !== 'string') throw invalidSource();
  const value = input.trim();
  if (!value || value.length > 4096 || /[\s\x00-\x1f\x7f\\]/.test(value)) throw invalidSource();
  const bare = /^([a-z0-9_.-]+)\/([a-z0-9_.-]+)\/*$/i.exec(value);
  let parts;
  if (bare) parts = bare.slice(1);
  else {
    // Use the raw path so WHATWG URL dot-segment normalization cannot silently
    // turn an invalid GitHub tree path into a different valid source.
    const match = /^https?:\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
    if (!match) throw invalidSource();
    let url;
    try { url = new URL(value); } catch { throw invalidSource(); }
    if (url.username || url.password || match[1].includes('@')) throw invalidSource();
    if (url.hostname !== 'github.com') return { gitUrl: value, candidates: null };
    if (!/^github\.com$/i.test(match[1])) throw invalidSource();
    parts = (match[2] || '').replace(/^\//, '').replace(/\/+$/, '').split('/');
  }
  const [owner, rawRepo, mode, ...tree] = parts;
  const repo = rawRepo?.replace(/\.git$/i, '');
  if (!/^[a-z0-9_.-]+$/i.test(owner || '') || !/^[a-z0-9_.-]+$/i.test(repo || '') ||
      [owner, repo].some(part => part === '.' || part === '..')) throw invalidSource();
  const gitUrl = `https://github.com/${owner}/${repo}.git`;
  if (mode === undefined) return { gitUrl, candidates: null };
  if (mode !== 'tree' || !tree.length) throw invalidSource();

  const partsDecoded = tree.map(decodePart);
  const [first, ...rest] = partsDecoded;
  if (!isGitRef(first) || !rest.every(validPathPart)) throw invalidSource();
  const candidates = [{ ref: first, subPath: rest.join('/') || null }];
  // An encoded slash makes the ref boundary explicit. Otherwise a slash may
  // be part of the branch/tag, and only the remote can settle the split.
  if (!first.includes('/')) {
    for (let count = 2; count <= partsDecoded.length; count++) {
      const ref = partsDecoded.slice(0, count).join('/');
      if (isGitRef(ref)) candidates.push({ ref, subPath: partsDecoded.slice(count).join('/') || null });
    }
  }
  return { gitUrl, candidates };
}

function parseGitHubSource(input) {
  const { gitUrl, candidates } = parseSource(input);
  const first = candidates?.[0];
  return { gitUrl, subPath: first?.subPath ?? null, ref: first?.ref ?? null };
}

function getGitHubTreeCandidates(input) {
  return parseSource(input).candidates;
}

function readGitSource(cloneDir, gitUrl, requestedRef = null) {
  if (requestedRef != null) validateGitRef(requestedRef);
  const gitDir = path.join(cloneDir, '.git');
  const mismatch = () => gitSourceError('REF_MISMATCH', '无法确认实际检出的分支或标签与所选源码一致。');
  let head;
  try { head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').replace(/\r?\n$/, ''); }
  catch { throw mismatch(); }
  if (head.startsWith('ref: refs/heads/')) {
    const ref = head.slice('ref: refs/heads/'.length);
    if (!isGitRef(ref) || (requestedRef != null && ref !== requestedRef)) throw mismatch();
    return { gitUrl, ref, kind: 'branch' };
  }
  // A detached HEAD is not sufficient evidence of a tag. Look up the exact
  // tag (even when packed) and peel annotated tags to their checkout commit.
  if (requestedRef == null || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw mismatch();
  try {
    const run = args => execFileSync('git', ['--git-dir', gitDir, ...args], {
      encoding: 'utf8', shell: false, windowsHide: true, timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' }
    }).trim();
    const tag = run(['show-ref', '--verify', '--hash', `refs/tags/${requestedRef}`]);
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tag) ||
        run(['rev-parse', '--verify', '--end-of-options', `${tag}^{commit}`]) !== head) throw mismatch();
  } catch { throw mismatch(); }
  return { gitUrl, ref: requestedRef, kind: 'tag' };
}

function displayGitSource({ gitUrl, ref }, skillPath) {
  const source = parseSource(gitUrl);
  if (!source.gitUrl.startsWith('https://github.com/')) return source.gitUrl;
  const base = source.gitUrl.slice(0, -'.git'.length);
  if (ref == null) return base;
  validateGitRef(ref);
  const parts = skillPath && skillPath !== '.' ? skillPath.split('/') : [];
  if (!parts.every(validPathPart)) throw invalidSource();
  return `${base}/tree/${encodeURIComponent(ref)}${parts.length ? `/${parts.map(encodeURIComponent).join('/')}` : ''}`;
}

module.exports = { parseGitHubSource, getGitHubTreeCandidates, readGitSource, displayGitSource, validateGitRef };
