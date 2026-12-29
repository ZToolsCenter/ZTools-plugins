'use strict';

const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const { constants } = syncFs;
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_ROOTS = 30;
const MAX_SETTINGS = 128 * 1024;
const CUSTOM_ID = /^custom-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = (code, message) => Object.assign(new Error(message), { code });

function createScanRoots({ dataDir, home, platform = process.platform, env = process.env }) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const validPath = value => typeof value === 'string' && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value) && paths.isAbsolute(value) && (platform !== 'win32' || /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value));
  if (!validPath(dataDir) || !validPath(home)) throw fail('INVALID_SCAN_CONFIG', 'Absolute data and home directories are required.');
  const settingsPath = paths.join(dataDir, 'scan-roots.json');
  const key = value => {
    const normalized = paths.normalize(value);
    const trimmed = normalized.length > paths.parse(normalized).root.length ? normalized.replace(/[\\/]+$/, '') : normalized;
    return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
  };
  const same = (a, b) => key(a) === key(b);
  const broad = value => same(value, home) || same(value, paths.parse(value).root);
  let pending = Promise.resolve();
  const serialize = operation => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };

  function getPresets() {
    const candidates = [];
    candidates.push(paths.join(home, '.config', 'mimocode', 'skills'));
    const absolutePaths = candidates.filter((candidate, index) => candidates.findIndex(other => same(candidate, other)) === index);
    return [{ id: 'mimo-global', name: 'MiMo Code', path: absolutePaths[0], absolutePaths, readonly: true, scanOnly: true }];
  }

  function getSuggestions() {
    return [{ name: 'WorkBuddy' }, { name: 'DeepSeek 客户端' }];
  }

  function parseSettings(text) {
    const parsed = JSON.parse(text);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.roots) || parsed.roots.length > MAX_ROOTS) throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
    const roots = [];
    for (const item of parsed.roots) {
      if (!item || !CUSTOM_ID.test(item.id) || typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() || Array.from(item.name).length > 60 || /[\x00-\x1f\x7f]/.test(item.name) || !validPath(item.path) || !validPath(item.realPath) || broad(item.path) || broad(item.realPath)) throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
      if (roots.some(root => root.id === item.id || same(root.realPath, item.realPath) || same(root.path, item.path))) throw fail('INVALID_SCAN_SETTINGS', 'Duplicate scan root settings.');
      roots.push({ id: item.id, name: item.name, path: item.path, realPath: item.realPath });
    }
    return roots;
  }

  function listSync() {
    let fd;
    try {
      const before = syncFs.lstatSync(settingsPath);
      if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_SETTINGS) return [];
      fd = syncFs.openSync(settingsPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = syncFs.fstatSync(fd);
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > MAX_SETTINGS) return [];
      const buffer = Buffer.alloc(MAX_SETTINGS + 1);
      let size = 0;
      while (size < buffer.length) {
        const count = syncFs.readSync(fd, buffer, size, buffer.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > MAX_SETTINGS) return [];
      return parseSettings(buffer.subarray(0, size).toString('utf8')).map(expose);
    } catch { return []; }
    finally { if (fd !== undefined) syncFs.closeSync(fd); }
  }

  async function readSettings(strict = false) {
    let handle;
    try {
      const before = await fs.lstat(settingsPath);
      if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_SETTINGS) throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
      handle = await fs.open(settingsPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > MAX_SETTINGS) throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
      const buffer = Buffer.alloc(MAX_SETTINGS + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > MAX_SETTINGS) throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
      return parseSettings(buffer.subarray(0, size).toString('utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      if (strict) throw fail('INVALID_SCAN_SETTINGS', 'Scan root settings could not be read safely.');
      return [];
    } finally {
      if (handle) await handle.close();
    }
  }

  async function save(roots) {
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    const temporary = paths.join(dataDir, `.scan-roots-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await fs.open(temporary, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ version: 1, roots }, null, 2) + '\n', 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporary, settingsPath);
    } finally {
      if (handle) await handle.close();
      await fs.rm(temporary, { force: true });
    }
  }

  const expose = root => ({ ...root, absolutePaths: [root.realPath], readonly: true, scanOnly: true });
  return {
    getPresets,
    getSuggestions,
    listSync,
    remove(id) { return this.delete(id); },
    async list() { return (await readSettings()).map(expose); },
    add(input) {
      return serialize(async () => {
        if (!input || typeof input.name !== 'string' || !input.name.trim() || Array.from(input.name.trim()).length > 60 || /[\x00-\x1f\x7f]/.test(input.name)) throw fail('INVALID_SCAN_NAME', 'Use a name of 1–60 characters.');
        if (!validPath(input.path) || broad(input.path)) throw fail('INVALID_SCAN_PATH', 'Select an absolute, specific existing folder, not the home or filesystem root.');
        let realPath;
        try {
          realPath = await fs.realpath(input.path);
          if (!(await fs.stat(realPath)).isDirectory()) throw new Error('Not a directory');
        } catch { throw fail('INVALID_SCAN_PATH', 'Select an existing directory.'); }
        let realHome = home;
        try { realHome = await fs.realpath(home); } catch {}
        if (broad(realPath) || same(realPath, realHome)) throw fail('INVALID_SCAN_PATH', 'Select a specific folder, not the home or filesystem root.');
        const roots = await readSettings(true);
        const presetPaths = getPresets().flatMap(preset => preset.absolutePaths);
        const identities = [];
        for (const preset of presetPaths) {
          identities.push(preset);
          try { identities.push(await fs.realpath(preset)); } catch {}
        }
        for (const root of roots) {
          identities.push(root.path, root.realPath);
          try { identities.push(await fs.realpath(root.path)); } catch {}
        }
        if (identities.some(existing => same(existing, input.path) || same(existing, realPath))) throw fail('DUPLICATE_SCAN_ROOT', 'This folder is already a scan root.');
        if (roots.length >= MAX_ROOTS) throw fail('SCAN_ROOT_LIMIT', 'At most 30 custom scan roots are allowed.');
        const root = { id: `custom-${randomUUID()}`, name: input.name.trim(), path: input.path, realPath };
        await save([...roots, root]);
        return expose(root);
      });
    },
    delete(id) {
      return serialize(async () => {
        if (getPresets().some(root => root.id === id)) throw fail('READONLY_SCAN_ROOT', 'Default scan roots cannot be deleted.');
        if (typeof id !== 'string' || !CUSTOM_ID.test(id)) throw fail('INVALID_SCAN_ID', 'A custom scan root ID is required.');
        const roots = await readSettings(true);
        if (!roots.some(root => root.id === id)) return false;
        await save(roots.filter(root => root.id !== id));
        return true;
      });
    }
  };
}

module.exports = { createScanRoots };
