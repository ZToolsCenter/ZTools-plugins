'use strict';

const https = require('node:https');
const { loadTrust, isCertificateError } = require('./github-tls.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline, Transform, Writable } = require('node:stream');
// Renderer globals can return numeric IDs; this module uses Timeout.refresh().
const { clearTimeout, setTimeout } = require('node:timers');
const { createGunzip } = require('node:zlib');
const { parseGitHubSource, getGitHubTreeCandidates, validateGitRef } = require('./git-source.cjs');

const MiB = 1024 * 1024;
const MAX_FILE = 10 * MiB;
const MAX_TOTAL = 100 * MiB;
const MAX_TREE = 8 * MiB;
const MAX_ENTRIES = 20000;
const MAX_SKILLS = 500;
const MAX_DEPTH = 32;
const MAX_PATH_BYTES = 1024;
const MAX_REF_CANDIDATES = 12;
const MAX_TAG_HOPS = 8;
const PUBLIC_RATE_LIMIT = 60;
const API = 'https://api.github.com';
const HEADERS = Object.freeze({
  'User-Agent': 'SkillStack', 'Accept': 'application/vnd.github+json',
  'Accept-Encoding': 'identity', 'X-GitHub-Api-Version': '2022-11-28'
});

function fail(code, message) { return Object.assign(new Error(message), { code }); }
function responseError() { return fail('INVALID_RESPONSE', 'GitHub API 返回的对象无效或与请求不一致。'); }
function unsafePath() { return fail('UNSAFE_GITHUB_PATH', '所选仓库路径包含不安全名称、重名、符号链接、子模块或其他不支持的对象。'); }
function limit(message) { return fail('DIRECTORY_LIMIT', message); }
function cancelled() { return fail('CANCELLED', '已取消 GitHub 目录操作。'); }
function check(signal) { if (signal.aborted) throw signal.reason; }

// A shared trust lookup must not prevent an individual operation from cancelling.
function waitForTrust(loader, signal) {
  check(signal);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    const finish = (callback, value) => {
      signal.removeEventListener('abort', stop);
      callback(value);
    };
    Promise.resolve().then(loader).then(value => finish(resolve, value), error => finish(reject, error));
  });
}
function isSha(value) { return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value); }
function isTree(entry) { return entry?.type === 'tree' && entry.mode === '040000'; }
function isFile(entry) { return entry?.type === 'blob' && ['100644', '100755'].includes(entry.mode); }
function namedSkill(value) { return /^skill\.md$/i.test(value); }

function safePart(part) {
  return part && Buffer.byteLength(part) <= 255 && part !== '.' && part !== '..' &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}]/u.test(part) && !/[. ]$/.test(part) &&
    !/^\.git$/i.test(part) && !/~[1-9]\d*(?:\.|$)/.test(part) &&
    !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part);
}
function safePath(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_PATH_BYTES) return false;
  const parts = value.split('/');
  return parts.length <= MAX_DEPTH && parts.every(safePart);
}

function source(input) {
  const { gitUrl } = parseGitHubSource(input);
  const match = /^https:\/\/github\.com\/([a-z0-9.-]+)\/([a-z0-9_.-]+)\.git$/i.exec(gitUrl);
  if (!match) throw fail('INVALID_URL', '目录下载只支持公开的 GitHub 仓库地址。');
  const candidates = getGitHubTreeCandidates(input);
  if (candidates && candidates.length > MAX_REF_CANDIDATES) {
    throw limit('源码链接有过多可能的分支或标签。请将引用内的斜杠编码为 %2F。');
  }
  return { gitUrl, prefix: `/repos/${match[1]}/${match[2]}`, name: match[2], candidates };
}

function isRecursiveTree(endpoint) {
  return /\/git\/trees\/[^/?]+\?recursive=1$/.test(endpoint);
}

function requestPhase(endpoint) {
  switch (/^\/repos\/[^/]+\/[^/]+\/git\/([^/]+)\//.exec(endpoint)?.[1]) {
    case 'ref': return '解析分支或标签';
    case 'tags': return '读取标签';
    case 'commits': return '读取提交';
    case 'trees': return isRecursiveTree(endpoint) ? '读取递归目录树' : '读取目录树';
    case 'blobs': return '下载文件';
    default: return '读取仓库信息';
  }
}

function httpError(status, headers, phase) {
  if (status === 429 || (status === 403 && (headers['x-ratelimit-remaining'] === '0' || headers['retry-after']))) {
    return fail('GITHUB_RATE_LIMIT', 'GitHub 公开 API 请求已达限额，请稍后重试。');
  }
  if (status === 404) return fail('AUTH_OR_NOT_FOUND', `GitHub API 未找到资源（${phase}，HTTP 404）。`);
  if (status === 401 || status === 403) {
    return fail('AUTH_OR_NOT_FOUND', 'GitHub 仓库或资源不存在，或公开 API 暂时不允许访问。');
  }
  if (status >= 300 && status < 400) return fail('GITHUB_REDIRECT', 'GitHub 资源已重定向，请使用其当前的公开仓库地址。');
  return fail('GITHUB_API_ERROR', `GitHub API 请求失败（HTTP ${Number.isInteger(status) ? status : '未知'}）。`);
}

function requestJSON(get, endpoint, phase, signal, requestMs, maxBytes, missingOkay, ca) {
  check(signal);
  const acceptGzip = isRecursiveTree(endpoint);
  return new Promise((resolve, reject) => {
    let req;
    let res;
    let timer;
    let settled = false;
    const streams = [];
    function finish(error, value, destroy = false) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (destroy) {
        res?.destroy();
        for (const stream of streams) stream.destroy();
        req?.destroy();
      }
      if (error) reject(error); else resolve(value);
    }
    function stop() { finish(signal.reason, undefined, true); }
    function network(error) {
      const code = typeof error?.code === 'string' ? error.code : '';
      finish(isCertificateError(code) ? fail('CERTIFICATE_ERROR', '无法验证 GitHub 的 HTTPS 证书，请检查系统时间或网络代理的受信任证书。') :
        fail('NETWORK_ERROR', `无法完整读取 GitHub API 响应（${phase}），请检查网络后重试。`), undefined, true);
    }
    function resetIdle(stage) {
      clearTimeout(timer);
      timer = setTimeout(() => finish(fail('ATTEMPT_TIMEOUT', `GitHub API 请求超时（${phase}：${stage}期间未收到数据）。`), undefined, true), requestMs);
    }
    const tooLarge = () => limit(`GitHub API 响应超过大小限制（${phase}）。`);
    resetIdle('等待响应头');
    signal.addEventListener('abort', stop, { once: true });
    try {
      const headers = acceptGzip ? { ...HEADERS, 'Accept-Encoding': 'gzip' } : HEADERS;
      req = get(`${API}${endpoint}`, { headers, ca, rejectUnauthorized: true, agent: false }, response => {
        res = response;
        // The pipeline handles active response errors; also catch errors from
        // responses destroyed before a pipeline is installed (e.g. HTTP 404).
        res.on('error', () => {});
        if (settled) { res.destroy(); return; }
        const headers = res.headers || {};
        if (res.statusCode === 404 && missingOkay) { finish(null, null, true); return; }
        if (res.statusCode !== 200) { finish(httpError(res.statusCode, headers, phase), undefined, true); return; }
        const encoding = headers['content-encoding'];
        const gzip = acceptGzip && typeof encoding === 'string' && encoding.toLowerCase() === 'gzip';
        if (encoding && encoding !== 'identity' && !gzip) {
          finish(responseError(), undefined, true); return;
        }
        if (Number(headers['content-length']) > maxBytes) {
          finish(tooLarge(), undefined, true); return;
        }
        resetIdle('读取响应体');
        res.once('end', () => {
          clearTimeout(timer);
          timer = undefined;
        });

        // Progress is measured on the wire, not at the decoder. Backpressure and
        // separate byte counters bound both the transfer and JSON inflation.
        const chunks = [];
        let received = 0;
        let decoded = 0;
        let page;
        let used = 0;
        streams.push(new Transform({ transform(chunk, encoding, done) {
          received += chunk.length;
          if (received > maxBytes) { done(tooLarge()); return; }
          if (chunk.length) timer?.refresh();
          done(null, chunk);
        } }));
        if (gzip) streams.push(createGunzip());
        streams.push(new Writable({ write(chunk, encoding, done) {
          if (decoded + chunk.length > maxBytes) { done(tooLarge()); return; }
          for (let offset = 0; offset < chunk.length;) {
            if (!page || used === page.length) {
              page = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes - decoded));
              chunks.push(page);
              used = 0;
            }
            const copied = chunk.copy(page, used, offset);
            offset += copied;
            used += copied;
            decoded += copied;
          }
          done();
        } }));
        pipeline(res, ...streams, error => {
          if (settled) return;
          if (error) {
            if (error.code === 'DIRECTORY_LIMIT') finish(error, undefined, true);
            else if (typeof error.code === 'string' && error.code.startsWith('Z_')) finish(responseError(), undefined, true);
            else network(error);
            return;
          }
          try {
            const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, decoded)));
            // null is reserved for an HTTP 404 on a ref probe.
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw responseError();
            finish(null, value);
          } catch { finish(responseError(), undefined, true); }
        });
      });
      req.on('error', network);
      if (signal.aborted) stop();
      else if (settled && res?.destroyed) req.destroy();
    } catch (error) { network(error); }
  });
}

function indexedTree(data, sha, recursive) {
  if (data.sha !== sha || !Array.isArray(data.tree) || typeof data.truncated !== 'boolean') throw responseError();
  if (data.truncated) throw limit('GitHub 截断了目录树，无法安全地列出完整目录。请选择更具体的 GitHub 子目录。');
  if (data.tree.length > MAX_ENTRIES) throw limit('GitHub 目录条目数量超过限制。请选择更具体的子目录。');
  const entries = new Map();
  for (const entry of data.tree) {
    if (!entry || typeof entry.path !== 'string' || !entry.path || (!recursive && entry.path.includes('/')) ||
        entries.has(entry.path) || !isSha(entry.sha) || typeof entry.mode !== 'string' || typeof entry.type !== 'string') {
      throw responseError();
    }
    entries.set(entry.path, Object.freeze({ path: entry.path, sha: entry.sha, mode: entry.mode, type: entry.type, size: entry.size }));
  }
  return entries;
}

function description(content) {
  const text = content.subarray(0, 64 * 1024).toString('utf8').replace(/^\uFEFF/, '');
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!front) return '';
  const lines = front[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^description:[ \t]*(.*?)[ \t]*$/.exec(lines[i]);
    if (!match) continue;
    let value = match[1];
    if (/^[>|][-+]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.join(value.startsWith('>') ? ' ' : '\n');
    } else if (value.length > 1 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    return value.slice(0, 4096);
  }
  return '';
}

function blob(data, entry) {
  if (data.sha !== entry.sha || data.size !== entry.size || data.encoding !== 'base64' || typeof data.content !== 'string') {
    throw responseError();
  }
  const encoded = data.content.replace(/[\r\n]/g, '');
  if (encoded.length !== Math.ceil(entry.size / 3) * 4) throw responseError();
  const content = Buffer.from(encoded, 'base64');
  if (content.length !== entry.size || content.toString('base64') !== encoded) throw responseError();
  const sha = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
  if (sha !== entry.sha) throw responseError();
  return content;
}

function createDirectoryClient({ get = https.get, trustLoader = loadTrust, requestMs = 15000, totalMs = 120000, tempRoot = os.tmpdir() } = {}) {
  if (typeof get !== 'function' || typeof trustLoader !== 'function' || ![requestMs, totalMs].every(value => Number.isSafeInteger(value) && value > 0 && value < 2 ** 31)) {
    throw new TypeError('GitHub 目录请求配置无效。');
  }
  const snapshots = new WeakMap();

  async function run(external, operation) {
    const controller = new AbortController();
    const signal = controller.signal;
    const stop = () => controller.abort(cancelled());
    if (external?.aborted) stop();
    else external?.addEventListener('abort', stop, { once: true });
    let phase;
    const timer = setTimeout(() => controller.abort(fail('TOTAL_TIMEOUT',
      `GitHub 目录操作超过总时间限制${phase ? `（${phase}）` : ''}。`)), totalMs);
    let trust;
    const read = async (endpoint, maxBytes = MiB, missingOkay = false) => {
      check(signal);
      try {
        if (trust === undefined) {
          phase = '加载 HTTPS 证书';
          trust = await waitForTrust(trustLoader, signal);
        }
        phase = requestPhase(endpoint);
        return await requestJSON(get, endpoint, phase, signal, requestMs, maxBytes, missingOkay, trust);
      } finally { phase = undefined; }
    };
    try {
      check(signal);
      return await operation(read, signal);
    } finally {
      clearTimeout(timer);
      external?.removeEventListener('abort', stop);
    }
  }

  async function list(repoUrl, { signal, locked, skillPath, knownTree, onProgress } = {}) {
    return run(signal, async (read, active) => {
      const repo = source(repoUrl);
      if (skillPath !== undefined && skillPath !== '.' && !safePath(skillPath)) throw unsafePath();
      if (locked && (!['branch', 'tag'].includes(locked.kind) || source(locked.gitUrl).gitUrl.toLowerCase() !== repo.gitUrl.toLowerCase())) {
        throw fail('REF_MISMATCH', '更新来源与已记录的仓库、分支或标签不一致。');
      }
      const report = text => onProgress?.({ stage: 'list', type: 'info', text });
      report('正在读取公开仓库信息…');
      const info = await read(repo.prefix);
      if (info.private !== false || (info.visibility != null && info.visibility !== 'public')) {
        throw fail('AUTH_OR_NOT_FOUND', '目录下载仅支持不需要凭据的公开 GitHub 仓库。');
      }

      async function lookup(ref, kind, subPath) {
        validateGitRef(ref);
        const namespace = kind === 'branch' ? 'heads' : 'tags';
        const resolved = await read(`${repo.prefix}/git/ref/${namespace}/${ref.split('/').map(encodeURIComponent).join('/')}`, MiB, true);
        if (resolved === null) return null;
        if (resolved.ref !== `refs/${namespace}/${ref}` || !isSha(resolved.object?.sha) ||
            (resolved.object.type !== 'commit' && !(kind === 'tag' && resolved.object.type === 'tag'))) throw responseError();
        return { ref, kind, subPath, object: resolved.object };
      }

      report('正在确认分支或标签…');
      let resolved;
      if (locked) resolved = await lookup(locked.ref, locked.kind, null);
      else if (!repo.candidates) resolved = await lookup(info.default_branch, 'branch', null);
      else {
        for (const { ref, subPath } of repo.candidates) {
          for (const kind of ['branch', 'tag']) {
            const match = await lookup(ref, kind, subPath);
            if (!match) continue;
            if (resolved) throw fail('AMBIGUOUS_REF', resolved.ref === match.ref ?
              'GitHub 仓库有同名分支和标签，链接未能指定唯一来源。' : 'GitHub 链接匹配多个引用，请将引用内的斜杠编码为 %2F。');
            resolved = match;
          }
        }
      }
      if (!resolved) throw fail('REF_NOT_FOUND', 'GitHub 仓库中找不到指定的分支或标签。');
      let object = resolved.object;
      const visited = new Set();
      while (object.type === 'tag') {
        if (visited.size === MAX_TAG_HOPS || visited.has(object.sha)) throw responseError();
        visited.add(object.sha);
        const tag = await read(`${repo.prefix}/git/tags/${object.sha}`);
        if (tag.sha !== object.sha || !isSha(tag.object?.sha) || !['commit', 'tag'].includes(tag.object.type)) throw responseError();
        object = tag.object;
      }
      const commit = await read(`${repo.prefix}/git/commits/${object.sha}`);
      if (commit.sha !== object.sha || !isSha(commit.tree?.sha)) throw responseError();
      const scope = skillPath === undefined ? resolved.subPath || '.' : skillPath;
      if (scope !== '.' && !safePath(scope)) throw unsafePath();
      if (resolved.subPath && skillPath !== undefined && scope !== resolved.subPath && !scope.startsWith(`${resolved.subPath}/`)) throw unsafePath();

      async function tree(sha, recursive = false) {
        return indexedTree(await read(`${repo.prefix}/git/trees/${sha}${recursive ? '?recursive=1' : ''}`, MAX_TREE), sha, recursive);
      }
      let treeSha = commit.tree.sha;
      if (scope !== '.') {
        for (const part of scope.split('/')) {
          const entry = (await tree(treeSha)).get(part);
          if (!entry) throw fail('PATH_NOT_FOUND', 'GitHub 仓库中找不到指定的目录。');
          if (!isTree(entry)) throw unsafePath();
          treeSha = entry.sha;
        }
      }
      // Only a previously validated, exact Skill scope can skip the recursive listing.
      if (locked && skillPath !== undefined && isSha(knownTree) && treeSha === knownTree) return { unchangedTree: true };
      report('正在读取 GitHub 目录树；大型仓库可能需要多等一会儿…');
      const entries = await tree(treeSha, true);
      const markers = new Map();
      for (const entry of entries.values()) {
        if (!isFile(entry) || !namedSkill(path.posix.basename(entry.path))) continue;
        const absolute = scope === '.' ? entry.path : `${scope}/${entry.path}`;
        if (!safePath(absolute)) continue;
        const relative = path.posix.dirname(entry.path);
        if (skillPath !== undefined && relative !== '.') continue;
        const dir = path.posix.dirname(absolute);
        if (dir.split('/').some(part => part.toLowerCase() === 'node_modules')) continue;
        for (let parent = relative; parent !== '.'; parent = path.posix.dirname(parent)) {
          if (!isTree(entries.get(parent))) throw responseError();
        }
        // A non-root package owns its descendants. To select a nested package
        // on its own, list that specific directory instead of its parent.
        if (!markers.has(dir)) markers.set(dir, entry.path);
      }
      if (!markers.size) throw fail('NO_SKILLS', '指定的 GitHub 目录中找不到 SKILL.md；不会改用其他路径。');
      for (const dir of markers.keys()) {
        for (let parent = path.posix.dirname(dir); parent !== '.'; parent = path.posix.dirname(parent)) {
          if (markers.has(parent)) { markers.delete(dir); break; }
        }
      }
      if (markers.size > MAX_SKILLS) throw limit('发现的 Skill 数量超过限制，请使用更具体的子目录。');
      const skills = [...markers.keys()].sort().map(dir => {
        const name = dir === '.' ? repo.name : path.posix.basename(dir);
        if (!safePart(name) || /^\.skill-(?:install|backup)-/i.test(name)) throw unsafePath();
        return Object.freeze({ name, path: dir, description: '' });
      });
      const gitSource = Object.freeze({ gitUrl: repo.gitUrl, ref: resolved.ref, kind: resolved.kind });
      const catalog = Object.freeze({ gitUrl: repo.gitUrl, gitSource, skills: Object.freeze(skills) });
      check(active);
      snapshots.set(catalog, { prefix: repo.prefix, scope, treeSha, entries, markers });
      return catalog;
    });
  }

  function plan(catalog, selectedPaths, allowRepositoryRoot) {
    const snapshot = snapshots.get(catalog);
    if (!snapshot) throw fail('INVALID_CATALOG', 'GitHub 目录预览已失效，请重新查询。');
    if (!Array.isArray(selectedPaths) || !selectedPaths.length || selectedPaths.length > snapshot.markers.size) {
      throw fail('INVALID_SELECTION', '请选择预览中列出的一个或多个 Skill。');
    }
    const selected = new Set();
    for (const item of selectedPaths) {
      if (!snapshot.markers.has(item) || selected.has(item)) throw fail('INVALID_SELECTION', '所选 Skill 不在预览中，或被重复选择。');
      selected.add(item);
    }
    if (selected.has('.') && allowRepositoryRoot !== true) {
      throw fail('ROOT_SKILL_REQUIRES_CONFIRMATION', '仓库根目录 Skill 包含整个仓库的文件，必须单独确认。');
    }

    const { scope, entries } = snapshot;
    const selectedDirs = [...selected].map(dir => dir === scope ? '.' : scope === '.' ? dir : dir.slice(scope.length + 1));
    const names = new Map();
    const files = [];
    const dirs = new Set();
    let totalBytes = 0;
    function register(name, directory) {
      if (!safePath(name)) throw unsafePath();
      const key = name.normalize('NFC').toUpperCase().normalize('NFC');
      const known = names.get(key);
      if (known && (known.name !== name || known.directory !== directory)) throw unsafePath();
      if (known) return;
      names.set(key, { name, directory });
      if (directory) dirs.add(name);
      const parent = path.posix.dirname(name);
      if (parent !== '.') register(parent, true);
    }
    for (const entry of entries.values()) {
      if (!selectedDirs.some(dir => dir === '.' || entry.path === dir || entry.path.startsWith(`${dir}/`))) continue;
      const absolute = scope === '.' ? entry.path : `${scope}/${entry.path}`;
      if (!safePath(absolute) || (!isTree(entry) && !isFile(entry))) throw unsafePath();
      const parent = path.posix.dirname(entry.path);
      if (parent !== '.' && !isTree(entries.get(parent))) throw responseError();
      if (isTree(entry)) { register(absolute, true); continue; }
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_FILE || (totalBytes += entry.size) > MAX_TOTAL) {
        throw limit('所选 Skill 的单文件或总大小超过限制。');
      }
      register(absolute, false);
      files.push({ entry, absolute });
    }
    return { snapshot, selected, files, dirs, totalBytes };
  }

  function estimate(catalog, selectedPaths, { allowRepositoryRoot = false } = {}) {
    const { selected, files, totalBytes } = plan(catalog, selectedPaths, allowRepositoryRoot);
    return { skillCount: selected.size, fileCount: files.length, totalBytes };
  }

  function identify(catalog, selectedPath, { allowRepositoryRoot = false } = {}) {
    const { files, dirs } = plan(catalog, [selectedPath], allowRepositoryRoot);
    const relative = name => selectedPath === '.' ? name : name.slice(selectedPath.length + 1);
    const included = name => name && !name.split('/').some(part => part.toLowerCase() === '.git') && name.toLowerCase() !== 'metadata.json' && !name.toLowerCase().startsWith('metadata.json/');
    const manifest = [...dirs].filter(name => name !== selectedPath && included(relative(name))).map(name => [relative(name), 'dir']);
    for (const { entry, absolute } of files) {
      const name = relative(absolute);
      if (included(name)) manifest.push([name, 'blob', entry.size, entry.sha]);
    }
    manifest.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const snapshot = snapshots.get(catalog);
    const scopedPath = snapshot.scope === '.' ? selectedPath : selectedPath.slice(snapshot.scope.length + 1);
    const treeSha = selectedPath === snapshot.scope ? snapshot.treeSha : snapshot.entries.get(scopedPath)?.sha;
    return { key: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), manifest, treeSha };
  }

  async function prepare(catalog, selectedPaths, onProgress, { signal, allowRepositoryRoot = false } = {}) {
    return run(signal, async (read, active) => {
      const { snapshot, selected, files, dirs, totalBytes } = plan(catalog, selectedPaths, allowRepositoryRoot);
      const { prefix } = snapshot;
      const uniqueBlobs = new Set(files.map(file => file.entry.sha)).size;
      if (uniqueBlobs > PUBLIC_RATE_LIMIT) {
        throw fail('DIRECTORY_DOWNLOAD_LIMIT', `需要下载 ${uniqueBlobs} 个不同文件，超过 GitHub 公开 API 每小时 ${PUBLIC_RATE_LIMIT} 次请求的额度。不会自动改下整仓；请优先使用作者发布的安装包。`);
      }
      const byMarker = new Map([...selected].map(dir => [snapshot.markers.get(dir), dir]));
      const descriptions = new Map();
      let current = 0;
      let bytes = 0;
      function progress() {
        if (typeof onProgress !== 'function') return;
        try {
          onProgress({ stage: 'download', type: 'info', current, total: files.length, bytes, totalBytes,
            text: `[GitHub 目录] ${current}/${files.length} 个所选文件\n` });
        } catch { /* Reporting must not interrupt staging or cleanup. */ }
      }

      const tempDir = await fs.mkdtemp(path.join(tempRoot, 'ai_skills_preview_'));
      const cloneDir = path.join(tempDir, 'repo');
      const destination = relative => path.join(cloneDir, ...relative.split('/'));
      try {
        check(active);
        await fs.mkdir(cloneDir, { mode: 0o700 });
        for (const dir of dirs) {
          check(active);
          await fs.mkdir(destination(dir), { recursive: true, mode: 0o700 });
        }
        // Group identical blobs so each SHA requires at most one request, without retaining
        // more than a single decoded blob in the staging loop.
        files.sort((left, right) => left.entry.sha.localeCompare(right.entry.sha));
        let lastSha;
        let content;
        progress();
        for (const { entry, absolute } of files) {
          check(active);
          if (entry.sha !== lastSha) {
            const max = Math.ceil(entry.size / 3) * 4 + Math.ceil(entry.size / 40) * 2 + 16384;
            content = blob(await read(`${prefix}/git/blobs/${entry.sha}`, max), entry);
            lastSha = entry.sha;
          } else if (entry.size !== content.length) throw responseError();
          check(active);
          await fs.writeFile(destination(absolute), content, { flag: 'wx', mode: entry.mode === '100755' ? 0o700 : 0o600 });
          if (byMarker.has(entry.path)) descriptions.set(byMarker.get(entry.path), description(content));
          bytes += content.length;
          current++;
          progress();
        }
        check(active);
        const skills = catalog.skills.filter(skill => selected.has(skill.path)).map(skill => ({ ...skill, description: descriptions.get(skill.path) || '' }));
        const directoryKeys = new Map();
        for (const skill of skills) {
          const { key, treeSha } = identify(catalog, skill.path, { allowRepositoryRoot });
          directoryKeys.set(skill.path, { key, treeSha });
        }
        return { tempDir, cloneDir, skills, gitUrl: catalog.gitUrl, gitSource: catalog.gitSource, directoryKeys };
      } catch (error) {
        try { await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); }
        catch { /* Do not mask the primary staging error. */ }
        throw error;
      }
    });
  }

  return { list, estimate, prepare, identify };
}

module.exports = { createDirectoryClient };
