'use strict';

const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const { constants } = syncFs;
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isBackupStoragePath } = require('./backup-paths.cjs');

const MAX_ROOTS = 30;
const MAX_SETTINGS = 128 * 1024;
const CUSTOM_ID = /^custom-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = (code, message) => Object.assign(new Error(message), { code });
const validName = value => typeof value === 'string' && !!value.trim() && Array.from(value.trim()).length <= 60 && !/[\x00-\x1f\x7f]/.test(value);
const emptyState = () => ({ roots: [], disabledPresets: [], presetNames: {} });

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

  function readStateSync() {
    let fd;
    try {
      const before = syncFs.lstatSync(settingsPath);
      if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_SETTINGS) return emptyState();
      fd = syncFs.openSync(settingsPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = syncFs.fstatSync(fd);
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > MAX_SETTINGS) return emptyState();
      const buffer = Buffer.alloc(MAX_SETTINGS + 1);
      let size = 0;
      while (size < buffer.length) {
        const count = syncFs.readSync(fd, buffer, size, buffer.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > MAX_SETTINGS) return emptyState();
      return parseSettings(buffer.subarray(0, size).toString('utf8'));
    } catch { return emptyState(); }
    finally { if (fd !== undefined) syncFs.closeSync(fd); }
  }

  function isDirectorySync(value) {
    try { return syncFs.statSync(value).isDirectory(); } catch { return false; }
  }

  function getPresets(state = readStateSync()) {
    const disabled = new Set(state.disabledPresets);
    const result = [];
    let actualHome = home;
    try { actualHome = syncFs.realpathSync(home); } catch {}
    for (const definition of suggestionPaths()) {
      if (!isDirectorySync(definition.path) || disabled.has(definition.id)) continue;
      let realPath = definition.path;
      try { realPath = syncFs.realpathSync(definition.path); } catch {}
      if (broad(definition.path) || broad(realPath) || same(realPath, actualHome)) continue;
      const absolutePaths = [definition.path];
      if (!same(definition.path, realPath)) absolutePaths.push(realPath);
      result.push({ id: definition.id, name: state.presetNames[definition.id] ?? definition.name, path: definition.path, absolutePaths,
        removable: true });
    }
    return result;
  }

  function suggestionPaths() {
    function userConfig(override, ...fallback) {
      const raw = env[override];
      const expanded = raw === '~' ? home : typeof raw === 'string' && /^~[\\/]/.test(raw) ? paths.join(home, raw.slice(2)) : raw;
      return validPath(expanded) ? expanded : paths.join(home, ...fallback);
    }

    const candidates = [
      // DSH's filesystem provider documents user-dsh and user-agents, not profile-local skills.
      { id: 'deepseek-harness', name: 'DeepSeek Harness', path: paths.join(userConfig('DSH_HOME', '.dsh'), 'skills') },
      { id: 'codex', name: 'Codex', path: paths.join(userConfig('CODEX_HOME', '.codex'), 'skills') },
      { id: 'claudecode', name: 'Claude Code', path: paths.join(userConfig('CLAUDE_CONFIG_DIR', '.claude'), 'skills') },
      { id: 'opencode', name: 'OpenCode', path: paths.join(userConfig('XDG_CONFIG_HOME', '.config'), 'opencode', 'skills') },
      { id: 'global-agents', name: '全局 Skill（共享）', path: paths.join(home, '.agents', 'skills') }
    ];
    const dshAgents = paths.join(userConfig('DSH_AGENTS_HOME', '.agents'), 'skills');
    if (!same(dshAgents, candidates.at(-1).path)) candidates.push({ id: 'dsh-shared', name: 'Harness 共享 Skill', path: dshAgents });
    return candidates;
  }

  function sharesAliasedLocation(preset, resolved, activePresets) {
    return !same(preset.path, resolved) && activePresets.some(other => other.id !== preset.id && other.absolutePaths.some(value => same(value, resolved)));
  }

  async function getSuggestions(registeredPaths = []) {
    const identity = async value => {
      try { return await fs.realpath(value); } catch { return value; }
    };
    const state = await readSettings();
    const activePresets = getPresets(state);
    const enabledIds = new Set(activePresets.map(root => root.id));
    const disabledIds = new Set(state.disabledPresets);
    const knownPaths = [...new Set([...registeredPaths, ...activePresets.flatMap(root => root.absolutePaths),
      ...state.roots.flatMap(root => [root.path, root.realPath])].filter(validPath))];
    // When paths are linked to a common library, do not offer to scan it twice.
    const [actualHome, actualPaths] = await Promise.all([identity(home), Promise.all(knownPaths.map(identity))]);
    const configured = new Set([...knownPaths, ...actualPaths].map(key));
    return Promise.all(suggestionPaths().map(async item => {
      const actual = await identity(item.path);
      let available = false;
      try {
        available = !broad(item.path) && !broad(actual) && !same(actual, actualHome) && (await fs.stat(actual)).isDirectory();
      } catch {}
      const disabled = disabledIds.has(item.id);
      const scanned = configured.has(key(item.path)) || configured.has(key(actual));
      const active = enabledIds.has(item.id);
      return { ...item, name: state.presetNames[item.id] ?? item.name, available, active,
        renameBlocked: active && sharesAliasedLocation(item, actual, activePresets),
        configured: active || (!disabled && scanned), disabled, scannedByAnother: disabled && scanned };
    }));
  }

  function parseSettings(text) {
    const parsed = JSON.parse(text);
    if (!parsed || ![1, 2].includes(parsed.version) || !Array.isArray(parsed.roots) || parsed.roots.length > MAX_ROOTS
      || (parsed.version === 2 && (!Array.isArray(parsed.disabledPresets) || parsed.disabledPresets.length > 64))) {
      throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
    }
    const roots = [];
    for (const item of parsed.roots) {
      if (!item || !CUSTOM_ID.test(item.id) || !validName(item.name) || item.name !== item.name.trim() || !validPath(item.path) || !validPath(item.realPath) || broad(item.path) || broad(item.realPath)) throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
      if (roots.some(root => root.id === item.id || same(root.realPath, item.realPath) || same(root.path, item.path))) throw fail('INVALID_SCAN_SETTINGS', 'Duplicate scan root settings.');
      roots.push({ id: item.id, name: item.name, path: item.path, realPath: item.realPath });
    }
    const disabledPresets = parsed.version === 2 ? parsed.disabledPresets.filter(id => typeof id === 'string' && /^[a-z0-9-]{1,64}$/.test(id)) : [];
    const names = parsed.version === 2 ? parsed.presetNames : undefined;
    if (names !== undefined && (!names || typeof names !== 'object' || Array.isArray(names) || Object.keys(names).length > 64 ||
      Object.entries(names).some(([id, name]) => !/^[a-z0-9-]{1,64}$/.test(id) || !validName(name) || name.trim() !== name))) {
      throw fail('INVALID_SCAN_SETTINGS', 'Invalid scan root settings.');
    }
    const knownIds = new Set([...suggestionPaths().map(item => item.id), 'dsh-shared']);
    const presetNames = Object.fromEntries(Object.entries(names ?? {}).filter(([id]) => knownIds.has(id)));
    return { roots, disabledPresets: [...new Set(disabledPresets)], presetNames };
  }

  function listSync() {
    return readStateSync().roots.map(expose);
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
      if (error.code === 'ENOENT') return emptyState();
      if (strict) throw fail('INVALID_SCAN_SETTINGS', 'Scan root settings could not be read safely.');
      return emptyState();
    } finally {
      if (handle) await handle.close();
    }
  }

  async function save({ roots, disabledPresets, presetNames }) {
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    const temporary = paths.join(dataDir, `.scan-roots-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await fs.open(temporary, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ version: 2, roots, disabledPresets: [...new Set(disabledPresets)],
        ...(Object.keys(presetNames).length ? { presetNames } : {}) }, null, 2) + '\n', 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporary, settingsPath);
    } finally {
      if (handle) await handle.close();
      await fs.rm(temporary, { force: true });
    }
  }

  const expose = root => ({ ...root, absolutePaths: [root.realPath] });
  return {
    getPresets,
    getPresetDefinitions: suggestionPaths,
    getSuggestions,
    listSync,
    remove(id) { return this.delete(id); },
    async list() { return (await readSettings()).roots.map(expose); },
    add(input) {
      return serialize(async () => {
        if (!input || !validName(input.name)) throw fail('INVALID_SCAN_NAME', 'Use a name of 1–60 characters.');
        const name = input.name.trim();
        if (!validPath(input.path) || broad(input.path)) throw fail('INVALID_SCAN_PATH', 'Select an absolute, specific existing folder, not the home or filesystem root.');
        const definitions = suggestionPaths();
        const preset = input.presetId === undefined ? undefined : definitions.find(item => item.id === input.presetId && same(item.path, input.path));
        if (input.presetId !== undefined && !preset) {
          throw fail('INVALID_SCAN_PRESET', '预设目录已变化，请重新打开扫描目录后再选择。');
        }
        let realPath;
        try {
          realPath = await fs.realpath(input.path);
          if (!(await fs.stat(realPath)).isDirectory()) throw new Error('Not a directory');
        } catch { throw fail('INVALID_SCAN_PATH', 'Select an existing directory.'); }
        let realHome = home;
        try { realHome = await fs.realpath(home); } catch {}
        if (broad(realPath) || same(realPath, realHome)) throw fail('INVALID_SCAN_PATH', 'Select a specific folder, not the home or filesystem root.');
        if (isBackupStoragePath(input.path) || isBackupStoragePath(realPath)) {
          throw fail('INVALID_SCAN_PATH', 'SkillStack 备份目录不能作为扫描目录。');
        }
        const state = await readSettings(true);
        const roots = state.roots;
        const activePresets = getPresets(state);
        // An exact preset path can change its name, not the name of another
        // enabled preset reached through a junction or symlink.
        const target = preset || activePresets.find(item => same(item.path, input.path));
        if (target) {
          const definition = definitions.find(item => item.id === target.id);
          const active = activePresets.find(item => item.id === target.id);
          if (active && sharesAliasedLocation(active, realPath, activePresets)) throw fail('DUPLICATE_SCAN_ROOT', '此路径与其他预设指向同一目录，请修改实际目录对应的预设名称。');
          if (active?.name === name) throw fail('DUPLICATE_SCAN_ROOT', '此目录已在扫描，名称未更改。');
          if (!active && !state.disabledPresets.includes(target.id)) throw fail('INVALID_SCAN_PATH', 'Select an existing directory.');
          const disabledPresets = state.disabledPresets.filter(id => id !== target.id);
          const presetNames = { ...state.presetNames };
          if (name === definition.name) delete presetNames[target.id];
          else presetNames[target.id] = name;
          const next = { ...state, disabledPresets, presetNames };
          const savedPreset = getPresets(next).find(item => item.id === target.id);
          if (!savedPreset) throw fail('INVALID_SCAN_PATH', 'Select an existing directory.');
          await save(next);
          return { ...savedPreset, preset: true, renamed: Boolean(active) };
        }
        const presetPaths = activePresets.flatMap(preset => preset.absolutePaths);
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
        const root = { id: `custom-${randomUUID()}`, name, path: input.path, realPath };
        await save({ ...state, roots: [...roots, root] });
        return expose(root);
      });
    },
    delete(id) {
      return serialize(async () => {
        const preset = suggestionPaths().find(item => item.id === id);
        if (preset) {
          const state = await readSettings(true);
          if (!isDirectorySync(preset.path)) return false;
          if (!state.disabledPresets.includes(id)) await save({ ...state, disabledPresets: [...state.disabledPresets, id] });
          return true;
        }
        if (typeof id !== 'string' || !CUSTOM_ID.test(id)) throw fail('INVALID_SCAN_ID', 'A custom scan root ID is required.');
        const state = await readSettings(true);
        const roots = state.roots;
        if (!roots.some(root => root.id === id)) return false;
        await save({ ...state, roots: roots.filter(root => root.id !== id) });
        return true;
      });
    }
  };
}

module.exports = { createScanRoots };
