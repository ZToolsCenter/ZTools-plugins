'use strict';

const https = require('node:https');
const { loadTrust, isCertificateError } = require('./github-tls.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout, clearTimeout } = require('node:timers');
const { setImmediate: yieldImmediate } = require('node:timers/promises');
const JSZip = require('./vendor/jszip.js');

const MiB = 1024 * 1024;
const MAX_ZIP = 50 * MiB;
const MAX_FILE = 10 * MiB;
const MAX_TOTAL = 100 * MiB;
const MAX_ENTRIES = 20000;
const EXTRACT_WORKERS = 4;
const PROGRESS_INTERVAL_MS = 200;
const HOSTS = new Set(['github.com', 'api.github.com', 'codeload.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
// A slow public CDN can take several minutes for a valid ZIP. Keep the
// shorter idle limit separate from a deadline shared by all redirect hops.
const RELEASE_LIMITS = { headerMs: 30000, idleMs: 45000, catalogMs: 90000, archiveMs: 20 * 60000 };

function fail(code, message) { return Object.assign(new Error(message), { code }); }
function trusted(value) {
  let url;
  try { url = new URL(value); } catch { throw fail('UNSAFE_URL', 'Invalid release download URL.'); }
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.username || url.password || (url.port && url.port !== '443')) {
    throw fail('UNSAFE_URL', 'Release downloads must use trusted GitHub HTTPS hosts.');
  }
  return url;
}
function sourceURL(value, repo) {
  const url = trusted(value);
  const prefix = url.hostname === 'api.github.com' ? `/repos/${repo}/zipball/` : url.hostname === 'codeload.github.com' ? `/${repo}/zip/` : null;
  if (!prefix || !url.pathname.startsWith(prefix) || url.pathname.length === prefix.length || url.search || url.hash) {
    throw fail('UNSAFE_URL', 'Source snapshots must use the repository GitHub ZIP endpoint.');
  }
  return url.href;
}
function progress(callback, event) {
  if (typeof callback === 'function') {
    try { callback({ type: 'info', ...event }); } catch {}
  }
}
function repository(value) {
  let url;
  try { url = new URL(value); } catch { throw fail('INVALID_REPOSITORY', 'Use a GitHub repository URL.'); }
  const match = url.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)\/?$/);
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search || url.hash || !match) {
    throw fail('INVALID_REPOSITORY', 'Use an HTTPS GitHub repository URL without credentials or query parameters.');
  }
  const owner = match[1];
  const name = match[2].replace(/\.git$/, '');
  if ([owner, name].some(part => !part || part === '.' || part === '..')) throw fail('INVALID_REPOSITORY', 'Invalid GitHub repository.');
  return `${owner}/${name}`;
}
function readResponse(url, { get, ca, signal, limit, limits, archive, onProgress }) {
  return new Promise((resolve, reject) => {
    const phase = archive ? '下载 Release ZIP' : '读取 Release 列表';
    let req, res, timer, settled = false;
    function finish(error, value, destroy = false) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (destroy) { res?.destroy(); req?.destroy(); }
      if (error) reject(error); else resolve(value);
    }
    function stop() { finish(signal.reason, undefined, true); }
    function network(error) {
      finish(isCertificateError(error?.code)
        ? fail('CERTIFICATE_ERROR', '无法验证 GitHub 的 HTTPS 证书，请检查系统时间或网络代理的受信任证书')
        : fail('NETWORK_ERROR', `${phase}时连接中断（${url.hostname}）`), undefined, true);
    }
    function arm(ms, detail) {
      clearTimeout(timer);
      timer = setTimeout(() => finish(fail('NETWORK_TIMEOUT', `${phase}超时（${url.hostname}：${detail}）`), undefined, true), ms);
    }
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    arm(limits.headerMs, '等待服务器响应');
    try {
      // The API zipball endpoint negotiates JSON before redirecting to codeload.
      const zipballAPI = url.hostname === 'api.github.com' && /^\/repos\/[^/]+\/[^/]+\/zipball\//.test(url.pathname);
      req = get(url, { ca, rejectUnauthorized: true, agent: false, headers: {
        'User-Agent': 'AI-Skills-Release-Preview', Accept: !archive || zipballAPI ? 'application/vnd.github+json' : 'application/octet-stream', 'Accept-Encoding': 'identity'
      } }, response => {
        res = response;
        res.on('error', network);
        if (settled) { res.destroy(); return; }
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          try {
            if (!res.headers.location) throw fail('REDIRECT_LIMIT', `${phase}时 GitHub 未提供重定向地址`);
            finish(null, { next: trusted(new URL(res.headers.location, url).href) }, true);
          } catch (error) { finish(error, undefined, true); }
          return;
        }
        if (res.statusCode !== 200) {
          const { statusCode, headers } = res;
          const limited = !archive && url.hostname === 'api.github.com' && (statusCode === 429 ||
            (statusCode === 403 && (headers['x-ratelimit-remaining'] === '0' || !!headers['retry-after'])));
          const error = limited ? fail('GITHUB_RATE_LIMIT', 'GitHub API 限流。可在浏览器打开 GitHub Releases，使用作者 ZIP 附件的下载直链；下载后可通过「本地 ZIP」手动导入，待限流解除后在「来源与版本」关联。')
            : fail('HTTP_ERROR', `${phase}失败（${url.hostname}，HTTP ${statusCode}）`);
          finish(error, undefined, true);
          return;
        }
        const length = Number(res.headers['content-length']);
        const total = Number.isSafeInteger(length) && length >= 0 ? length : null;
        const tooLarge = () => fail('DOWNLOAD_TOO_LARGE', `${phase}超过大小限制`);
        if (total > limit) { finish(tooLarge(), undefined, true); return; }
        const chunks = [];
        let size = 0, updatedAt = 0, reported = -1;
        function notify(knownTotal) {
          reported = size;
          progress(onProgress, { stage: 'download', current: size, total: knownTotal, unit: 'bytes',
            text: knownTotal === null ? `已接收 ${(size / MiB).toFixed(1)} MiB` : '' });
        }
        arm(limits.idleMs, '连接建立后长时间未收到数据');
        res.on('aborted', network);
        res.on('close', () => { if (!settled) network(); });
        res.on('data', chunk => {
          if (settled || !chunk.length) return;
          size += chunk.length;
          if (size > limit) { finish(tooLarge(), undefined, true); return; }
          if (total !== null && size > total) { finish(fail('SIZE_MISMATCH', `${phase}的响应长度不符`), undefined, true); return; }
          timer.refresh();
          chunks.push(chunk);
          const now = Date.now();
          if (now - updatedAt >= 200 || size === total) {
            updatedAt = now;
            notify(total);
          }
        });
        res.on('end', () => {
          if (settled) return;
          if (total !== null && size !== total) { network(); return; }
          if (size !== reported || total === null) notify(total ?? size);
          finish(null, { buffer: Buffer.concat(chunks, size) });
        });
      });
      req.on('error', network);
      if (settled && res?.destroyed) req.destroy();
    } catch (error) { network(error); }
  });
}
async function transfer(value, limit, { archive = false, onProgress, signal, get, trustLoader, limits }) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
  const deadline = setTimeout(() => controller.abort(fail('NETWORK_TIMEOUT', archive
    ? '下载 Release ZIP 超过总时限；网络较慢，请换网络或稍后重试' : '读取 Release 列表超过总时限，请稍后重试')), archive ? limits.archiveMs : limits.catalogMs);
  const active = controller.signal;
  try {
    let url = trusted(value);
    active.throwIfAborted();
    const ca = await new Promise((resolve, reject) => {
      const stop = () => reject(active.reason);
      active.addEventListener('abort', stop, { once: true });
      function finish(callback, result) { active.removeEventListener('abort', stop); callback(result); }
      Promise.resolve().then(trustLoader).then(result => finish(resolve, result), error => finish(reject, error));
    });
    for (let redirects = 0; redirects <= 5; redirects++) {
      active.throwIfAborted();
      const { next, buffer } = await readResponse(url, { get, ca, signal: active, limit, limits, archive, onProgress });
      if (buffer) return buffer;
      url = next;
    }
    throw fail('REDIRECT_LIMIT', 'GitHub 重定向次数过多');
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', cancel);
  }
}
function safeName(name) {
  if (typeof name !== 'string' || !name || /[\\:\x00-\x1f\x7f]/.test(name) || name.startsWith('/')) throw fail('UNSAFE_ARCHIVE', 'Unsafe archive path.');
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || /[<>"|?*]/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) {
    throw fail('UNSAFE_ARCHIVE', 'Unsafe Windows archive path.');
  }
  return parts.join('/');
}
function checkNames(entries) {
  const seen = new Map();
  const spellings = new Map();
  for (const entry of entries) {
    const original = safeName(entry.name);
    const parts = original.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const spelling = parts.slice(0, i).join('/');
      const key = spelling.normalize('NFC').toLowerCase();
      if (spellings.has(key) && spellings.get(key) !== spelling) throw fail('UNSAFE_ARCHIVE', 'Case-colliding archive directories.');
      spellings.set(key, spelling);
    }
    const name = original.normalize('NFC').toLowerCase();
    if (seen.has(name)) throw fail('UNSAFE_ARCHIVE', 'Duplicate or case-colliding archive paths.');
    seen.set(name, entry.dir);
  }
  for (const name of seen.keys()) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (seen.get(parts.slice(0, i).join('/')) === false) throw fail('UNSAFE_ARCHIVE', 'Archive file/directory collision.');
    }
  }
}
// JSZip normalizes paths and overwrites duplicate names, so inspect the original directory first.
function inspectDirectory(buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { end = i; break; }
  }
  if (end < 0 || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)) throw fail('UNSAFE_ARCHIVE', 'Invalid or multi-volume ZIP.');
  const invalid = () => fail('UNSAFE_ARCHIVE', 'ZIP 中央目录或 ZIP64 结构无效。');
  function uint64(offset) {
    const value = buffer.readBigUInt64LE(offset);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid();
    return Number(value);
  }
  let count = buffer.readUInt16LE(end + 10);
  let diskCount = buffer.readUInt16LE(end + 8);
  let directoryOffset = buffer.readUInt32LE(end + 16);
  let directorySize = buffer.readUInt32LE(end + 12);
  let footer = end;
  const hasZip64 = end >= 20 && buffer.readUInt32LE(end - 20) === 0x07064b50;
  if (hasZip64) {
    const locator = end - 20;
    if (buffer.readUInt32LE(locator + 4) !== 0 || buffer.readUInt32LE(locator + 16) !== 1) throw invalid();
    footer = uint64(locator + 8);
    if (footer > locator - 56 || buffer.readUInt32LE(footer) !== 0x06064b50) throw invalid();
    const recordSize = uint64(footer + 4);
    if (recordSize < 44 || recordSize !== locator - footer - 12 || buffer.readUInt32LE(footer + 16) || buffer.readUInt32LE(footer + 20)) throw invalid();
    const zip64Count = uint64(footer + 32);
    const zip64DiskCount = uint64(footer + 24);
    const zip64Size = uint64(footer + 40);
    const zip64Offset = uint64(footer + 48);
    if ((count !== 0xffff && count !== zip64Count) || (diskCount !== 0xffff && diskCount !== zip64DiskCount) ||
        (directorySize !== 0xffffffff && directorySize !== zip64Size) || (directoryOffset !== 0xffffffff && directoryOffset !== zip64Offset)) throw invalid();
    count = zip64Count;
    diskCount = zip64DiskCount;
    directorySize = zip64Size;
    directoryOffset = zip64Offset;
  } else if (count === 0xffff || diskCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw invalid();
  if (count > MAX_ENTRIES) throw fail('ARCHIVE_LIMIT', `ZIP 文件条目数量超过 ${MAX_ENTRIES} 个的限制。`);
  let cursor = directoryOffset;
  const directoryEnd = cursor + directorySize;
  if (!Number.isSafeInteger(directoryEnd) || directoryEnd > footer || diskCount !== count) throw invalid();
  function signature(start, stop) {
    return stop - start >= 6 && buffer.readUInt32LE(start) === 0x05054b50 && buffer.readUInt16LE(start + 4) === stop - start - 6;
  }
  if (directoryEnd !== footer && !signature(directoryEnd, footer)) throw invalid();
  const entries = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > directoryEnd || buffer.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    let size = buffer.readUInt32LE(cursor + 24);
    let compressed = buffer.readUInt32LE(cursor + 20);
    let localOffset = buffer.readUInt32LE(cursor + 42);
    let disk = buffer.readUInt16LE(cursor + 34);
    const flags = buffer.readUInt16LE(cursor + 8);
    const mode = buffer.readUInt32LE(cursor + 38) >>> 16;
    const length = buffer.readUInt16LE(cursor + 28);
    const next = cursor + 46 + length + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
    if (next > directoryEnd) throw invalid();
    const extraStart = cursor + 46 + length;
    const extraEnd = extraStart + buffer.readUInt16LE(cursor + 30);
    let zip64 = -1;
    let zip64End = -1;
    for (let extra = extraStart; extra < extraEnd;) {
      if (extra + 4 > extraEnd) throw invalid();
      const extraNext = extra + 4 + buffer.readUInt16LE(extra + 2);
      if (extraNext > extraEnd) throw invalid();
      if (buffer.readUInt16LE(extra) === 1) {
        if (zip64 !== -1) throw invalid();
        zip64 = extra + 4;
        zip64End = extraNext;
      }
      extra = extraNext;
    }
    function extraValue(bytes) {
      if (zip64 < 0 || zip64 + bytes > zip64End) throw invalid();
      const value = bytes === 8 ? uint64(zip64) : buffer.readUInt32LE(zip64);
      zip64 += bytes;
      return value;
    }
    if (size === 0xffffffff) size = extraValue(8);
    if (compressed === 0xffffffff) compressed = extraValue(8);
    if (localOffset === 0xffffffff) localOffset = extraValue(8);
    if (disk === 0xffff) disk = extraValue(4);
    if (disk || localOffset > directoryOffset - 30 || buffer.readUInt32LE(localOffset) !== 0x04034b50 || compressed > directoryOffset - localOffset - 30) throw invalid();
    if (flags & 1 || (mode & 0xf000) === 0xa000 || ((mode & 0xf000) && ![0x4000, 0x8000].includes(mode & 0xf000))) throw fail('UNSAFE_ARCHIVE', 'Encrypted or special archive entries are unsupported.');
    total += size;
    if (size > MAX_FILE || total > MAX_TOTAL) throw fail('ARCHIVE_LIMIT', 'Archive extraction size limit exceeded.');
    const name = buffer.subarray(cursor + 46, cursor + 46 + length).toString('utf8');
    entries.push({ name, dir: name.endsWith('/'), size });
    cursor = next;
  }
  if (cursor !== directoryEnd) throw fail('UNSAFE_ARCHIVE', 'Invalid ZIP directory length.');
  checkNames(entries);
  const sizes = new Map(entries.map(entry => [entry.name, entry.size]));
  if (footer !== end || directoryEnd !== end) {
    // JSZip treats unrecognized footer bytes as a prepended offset when EOCD fields are not sentinels.
    const classicEnd = Buffer.from(buffer.subarray(end));
    classicEnd.writeUInt16LE(count, 8);
    classicEnd.writeUInt16LE(count, 10);
    classicEnd.writeUInt32LE(directorySize, 12);
    classicEnd.writeUInt32LE(directoryOffset, 16);
    return { buffer: Buffer.concat([buffer.subarray(0, directoryEnd), classicEnd]), sizes };
  }
  return { buffer, sizes };
}
function inflate(entry, declaredSize, signal) {
  checkCancelled(signal);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const stream = entry.internalStream('nodebuffer');
    function finish(error) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) {
        stream.pause();
        chunks.length = 0;
        reject(error);
      } else resolve(Buffer.concat(chunks));
    }
    const abort = () => finish(cancelled());
    stream.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_FILE || size > declaredSize) finish(fail('ARCHIVE_LIMIT', 'Decompressed entry exceeds its declared size.'));
      else chunks.push(chunk);
    });
    stream.on('error', finish);
    stream.on('end', () => finish(size === declaredSize ? null : fail('UNSAFE_ARCHIVE', 'Archive entry size mismatch.')));
    signal.addEventListener('abort', abort, { once: true });
    stream.resume();
  });
}
function metadata(text, fallback) {
  const values = {};
  const front = text.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (front) {
    const lines = front[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(/^(name|description):\s*(.*?)\s*$/);
      if (!match) continue;
      let value = match[2];
      if (/^[>|][-+]?$/.test(value)) {
        const block = [];
        while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) block.push(lines[++i].trim());
        value = block.join(value.startsWith('>') ? ' ' : '\n');
      } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      values[match[1]] = value;
    }
  }
  return { name: values.name || fallback, description: values.description || '' };
}
const cancelled = () => fail('CANCELLED', '已取消 Release 下载、预览或解压。');
function checkCancelled(signal) { if (signal.aborted) throw cancelled(); }
async function inspectArchive(buffer, { name = 'local-skill', onProgress, signal = new AbortController().signal } = {}) {
  checkCancelled(signal);
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_ZIP) throw fail('DOWNLOAD_TOO_LARGE', 'Invalid or oversized release download.');
  progress(onProgress, { stage: 'preview', text: '正在校验 ZIP 并查找 Skill 目录，暂不解压其他文件…' });
  await yieldImmediate();
  checkCancelled(signal);
  const { buffer: normalized, sizes } = inspectDirectory(buffer);
  const zip = await JSZip.loadAsync(normalized, { createFolders: false });
  checkCancelled(signal);
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ENTRIES) throw fail('ARCHIVE_LIMIT', `ZIP 文件条目数量超过 ${MAX_ENTRIES} 个的限制。`);
  checkNames(entries);
  let total = 0;
  for (const entry of entries) {
    safeName(entry.unsafeOriginalName || entry.name);
    if ((Number(entry.unixPermissions) & 0xf000) === 0xa000) throw fail('UNSAFE_ARCHIVE', 'Archive symlinks are forbidden.');
    if (!entry.dir) {
      const size = sizes.get(entry.unsafeOriginalName || entry.name);
      const loadedSize = entry._data && entry._data.uncompressedSize;
      if (loadedSize !== size && !(size === 0 && loadedSize === undefined)) throw fail('UNSAFE_ARCHIVE', 'Archive entry size mismatch.');
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE || (total += size) > MAX_TOTAL) throw fail('ARCHIVE_LIMIT', 'Archive extraction size limit exceeded.');
    }
  }
  const files = entries.filter(e => !e.dir);
  const first = files[0] && files[0].name.split('/')[0];
  const strip = first && files.every(e => e.name.startsWith(first + '/')) && entries.every(e => e.name === first + '/' || e.name.startsWith(first + '/')) ? first + '/' : '';
  const indexed = files.map(entry => ({ entry, relative: entry.name.slice(strip.length), size: sizes.get(entry.unsafeOriginalName || entry.name) }));
  const skills = [];
  let reportedAt = performance.now();
  for (const { entry, relative, size } of indexed) {
    const parts = relative.split('/');
    if (!/^skill\.md$/i.test(parts.at(-1)) || parts.slice(0, -1).some(p => ['.git', 'node_modules'].includes(p.toLowerCase()))) continue;
    checkCancelled(signal);
    const content = await inflate(entry, size, signal);
    const skillPath = parts.slice(0, -1).join('/') || '.';
    skills.push({ ...metadata(content.toString('utf8'), skillPath === '.' ? name : parts.at(-2)), path: skillPath });
    const now = performance.now();
    if (now - reportedAt >= PROGRESS_INTERVAL_MS) {
      reportedAt = now;
      progress(onProgress, { stage: 'preview', text: `已读取 ${skills.length} 份 Skill 说明，尚未写入文件。` });
      await yieldImmediate();
    }
  }
  checkCancelled(signal);
  if (!skills.length) throw fail('NO_SKILLS', 'No SKILL.md packages found in the release ZIP.');
  const skillPaths = new Set(skills.map(skill => skill.path));
  return {
    skills,
    async extract(paths, options = {}) {
      if (paths !== null && (!Array.isArray(paths) || !paths.length || paths.some(item => !skillPaths.has(item)))) {
        throw fail('SKILL_SOURCE_PATH_UNAVAILABLE', '请选择 ZIP 预览中列出的 Skill 目录。');
      }
      const selected = paths === null ? skillPaths : new Set(paths);
      const chosen = paths === null || selected.has('.') ? indexed : indexed.filter(({ relative }) => {
        // Match ancestor directories exactly instead of matching a filename prefix.
        for (let slash = relative.indexOf('/'); slash !== -1; slash = relative.indexOf('/', slash + 1)) {
          if (selected.has(relative.slice(0, slash))) return true;
        }
        return false;
      });
      return extractFiles(chosen, skills.filter(skill => selected.has(skill.path)), options);
    }
  };
}

async function extractFiles(files, skills, { onProgress, signal = new AbortController().signal } = {}) {
  checkCancelled(signal);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai_skills_preview_'));
  const cloneDir = path.join(tempDir, 'repo');
  try {
    await fs.mkdir(cloneDir);
    const directories = new Map([[cloneDir, Promise.resolve()]]);
    async function ensureDirectory(parts) {
      let dir = cloneDir;
      for (const part of parts) {
        checkCancelled(signal);
        const parent = directories.get(dir);
        dir = path.join(dir, part);
        if (!directories.has(dir)) {
          const nextDir = dir;
          // Some Windows Electron builds hang when recursive mkdir walks a
          // missing Unicode parent. Each parent here is created explicitly.
          directories.set(dir, parent.then(() => {
            checkCancelled(signal);
            return fs.mkdir(nextDir);
          }));
        }
        await directories.get(dir);
      }
      return dir;
    }
    let next = 0, extracted = 0, failed = false;
    let reportedAt = performance.now();
    function report() {
      progress(onProgress, { stage: 'extract', current: extracted, total: files.length, text: `正在解压 ZIP：${extracted}/${files.length} 个文件` });
    }
    report();
    await yieldImmediate();
    async function worker() {
      try {
        while (!failed && next < files.length) {
          checkCancelled(signal);
          const { entry, relative, size } = files[next++];
          const parts = relative.split('/');
          const file = parts.pop();
          const content = await inflate(entry, size, signal);
          if (failed) return;
          checkCancelled(signal);
          const dir = await ensureDirectory(parts);
          if (failed) return;
          checkCancelled(signal);
          await fs.writeFile(path.join(dir, file), content, { flag: 'wx', mode: 0o600, signal });
          if (failed) return;
          checkCancelled(signal);
          extracted++;
          const now = performance.now();
          if (now - reportedAt >= PROGRESS_INTERVAL_MS || extracted === files.length) {
            reportedAt = now;
            report();
          }
        }
      } catch (error) {
        failed = true;
        throw error;
      }
    }
    // Do not remove the temporary tree until every pending writer has settled.
    const settled = await Promise.allSettled(Array.from({ length: Math.min(EXTRACT_WORKERS, files.length) }, worker));
    const rejection = settled.find(result => result.status === 'rejected');
    if (rejection) throw rejection.reason;
    checkCancelled(signal);
    return { tempDir, cloneDir, skills, gitUrl: '' };
  } catch (error) {
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch (cleanupError) {
      progress(onProgress, { text: `[警告] 临时目录清理失败，请稍后手动删除: ${tempDir}\n` });
    }
    checkCancelled(signal);
    throw error;
  }
}
async function prepareArchive(buffer, options) {
  return (await inspectArchive(buffer, options)).extract(null, options);
}
function createReleaseClient({ get = https.get, trustLoader = loadTrust, limits: overrides, requestJSON, download } = {}) {
  const limits = { ...RELEASE_LIMITS, ...overrides };
  requestJSON ??= async (url, { signal }) => JSON.parse((await transfer(url, 5 * MiB, { signal, get, trustLoader, limits })).toString('utf8'));
  download ??= (url, onProgress, { signal }) => transfer(url, MAX_ZIP, { archive: true, signal, onProgress, get, trustLoader, limits });
  const jobs = new Set();
  function run(operation, signal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
    const job = { controller, done: null };
    jobs.add(job);
    job.done = Promise.resolve().then(() => operation(controller.signal)).catch(error => {
      checkCancelled(controller.signal);
      throw error;
    }).finally(() => { signal?.removeEventListener('abort', cancel); jobs.delete(job); });
    return job.done;
  }
  async function fetchReleases(repoUrl, signal) {
    const repo = repository(repoUrl);
    checkCancelled(signal);
    const data = await requestJSON(`https://api.github.com/repos/${repo}/releases?per_page=10`, { signal });
    checkCancelled(signal);
    if (!Array.isArray(data)) throw fail('INVALID_RESPONSE', 'Invalid GitHub releases response.');
    return { repo, releases: data.slice(0, 10).filter(r => !r.draft && !r.prerelease).map(r => ({
      tag: r.tag_name, name: r.name || r.tag_name,
      ...(r.zipball_url ? { source: { tag: r.tag_name, name: 'Source code (ZIP)', size: null, url: sourceURL(r.zipball_url, repo) } } : {}),
      assets: (Array.isArray(r.assets) ? r.assets : []).filter(a => Number.isSafeInteger(a.id) && a.id > 0 && typeof a.name === 'string' && /\.zip$/i.test(a.name) && Number.isSafeInteger(a.size) && a.size > 0 && a.size <= MAX_ZIP).map(a => ({ id: a.id, name: a.name, size: a.size, url: trusted(a.browser_download_url).href, digest: a.digest }))
    })) };
  }
  async function list(repoUrl, signal) {
    return fetchReleases(repoUrl, signal);
  }
  async function prepare(repoUrl, selection, onProgress, signal, previewOnly) {
    const result = await fetchReleases(repoUrl, signal);
    const isSource = selection && typeof selection === 'object' && selection.kind === 'source' && typeof selection.tag === 'string';
    const assetId = selection && typeof selection === 'object' && selection.kind === 'asset' ? selection.assetId : selection;
    if (!isSource && !Number.isSafeInteger(assetId)) throw fail('UNKNOWN_ASSET', 'Select a release ZIP asset or source snapshot.');
    const release = result.releases.find(r => isSource ? r.tag === selection.tag && r.source : r.assets.some(a => a.id === assetId));
    const asset = release && (isSource ? release.source : release.assets.find(a => a.id === assetId));
    if (!asset) throw fail('UNKNOWN_ASSET', 'Selected ZIP asset or source snapshot is not available in the latest releases.');
    const buffer = await download(trusted(asset.url).href, onProgress, { signal });
    checkCancelled(signal);
    if (!Buffer.isBuffer(buffer) || buffer.length > MAX_ZIP) throw fail('DOWNLOAD_TOO_LARGE', 'Invalid or oversized release download.');
    if (!isSource && buffer.length !== asset.size) throw fail('SIZE_MISMATCH', 'Release download size does not match GitHub metadata.');
    if (!isSource && asset.digest) {
      if (!/^sha256:[a-f0-9]{64}$/i.test(asset.digest) || crypto.createHash('sha256').update(buffer).digest('hex') !== asset.digest.slice(7).toLowerCase()) throw fail('DIGEST_MISMATCH', 'Release SHA-256 verification failed.');
    }
    const archiveOptions = { name: result.repo.split('/')[1], onProgress, signal };
    const prepared = await (previewOnly ? inspectArchive : prepareArchive)(buffer, archiveOptions);
    return { ...prepared, gitUrl: `https://github.com/${result.repo}`, release: { kind: isSource ? 'source' : 'asset', repo: result.repo, tag: release.tag, assetId: isSource ? null : asset.id, assetName: asset.name,
      ...(!isSource && asset.digest ? { digest: asset.digest } : {}) } };
  }
  return {
    list: repoUrl => run(signal => list(repoUrl, signal)),
    prepare: (repoUrl, assetId, onProgress, { signal, previewOnly = false } = {}) => run(active => prepare(repoUrl, assetId, onProgress, active, previewOnly), signal),
    cancelAll: async () => {
      const active = [...jobs];
      for (const job of active) job.controller.abort();
      return Promise.allSettled(active.map(job => job.done));
    }
  };
}

function parseVersion(tag) {
  if (typeof tag !== 'string') return null;
  const match = /^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(tag);
  if (!match || match[0] !== tag) return null;
  const prerelease = match[4]?.split('.') || [];
  if (prerelease.some(id => /^0[0-9]+$/.test(id))) return null;
  return { core: match.slice(1, 4), prerelease };
}

function compareText(a, b) { return a === b ? 0 : a < b ? -1 : 1; }
function compareNumber(a, b) { return a.length - b.length || compareText(a, b); }

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    const diff = compareNumber(a.core[i], b.core[i]);
    if (diff) return diff;
  }
  const left = a.prerelease;
  const right = b.prerelease;
  if (!left.length || !right.length) return right.length - left.length;
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const leftNumber = /^[0-9]+$/.test(left[i]);
    const rightNumber = /^[0-9]+$/.test(right[i]);
    const diff = leftNumber !== rightNumber ? (leftNumber ? -1 : 1) :
      leftNumber ? compareNumber(left[i], right[i]) : compareText(left[i], right[i]);
    if (diff) return diff;
  }
  return left.length - right.length;
}

function selectReleaseUpdate(catalog, installedRelease) {
  const latest = catalog?.releases?.[0];
  if (!latest) throw fail('NO_STABLE_RELEASE', '未找到可用于更新的稳定 Release。');
  if (!installedRelease || !['source', 'asset'].includes(installedRelease.kind)) {
    throw fail('INVALID_RELEASE_SOURCE', '已安装的 Release 来源类型不明确，已停止更新。');
  }
  const { tag, kind, assetName } = installedRelease;
  if (typeof tag !== 'string' || !tag || typeof latest.tag !== 'string' || !latest.tag) {
    throw fail('UNCERTAIN_RELEASE_TAG', '缺少已安装或最新稳定 Release 的标签，无法确认更新版本。');
  }
  // Exact tag identity can still have changed bytes; the caller compares the prepared content.
  if (latest.tag !== tag) {
    const installedVersion = parseVersion(tag);
    const latestVersion = parseVersion(latest.tag);
    const order = installedVersion && latestVersion ? compareVersions(latestVersion, installedVersion) : null;
    if (order === null || order === 0) {
      throw fail('UNCERTAIN_RELEASE_TAG', `无法确认最新稳定 Release 标签「${latest.tag}」比已安装标签「${tag}」更新，已停止更新。`);
    }
    if (order < 0) {
      throw fail('RELEASE_DOWNGRADE', `最新稳定 Release「${latest.tag}」低于已安装版本「${tag}」，已阻止降级。`);
    }
  }
  if (kind === 'source') {
    if (!latest.source) throw fail('RELEASE_ASSET_UNAVAILABLE', `最新稳定 Release「${latest.tag}」没有源码 ZIP 快照，已停止更新。`);
    return { selection: { kind: 'source', tag: latest.tag } };
  }
  if (typeof assetName !== 'string' || !assetName) {
    throw fail('INVALID_RELEASE_SOURCE', '缺少已安装的 Release 附件文件名，无法查找同名附件。');
  }
  const matches = (latest.assets || []).filter(asset => asset.name === assetName);
  if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id) || matches[0].id <= 0) {
    throw fail('RELEASE_ASSET_UNAVAILABLE', `最新稳定 Release「${latest.tag}」没有唯一可用的同名 ZIP 附件「${assetName}」，已停止更新。`);
  }
  return { selection: matches[0].id };
}

module.exports = { createReleaseClient, inspectArchive, prepareArchive, selectReleaseUpdate };
