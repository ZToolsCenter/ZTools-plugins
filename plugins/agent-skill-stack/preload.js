const fs = require('fs');
const path = require('path');
const { title, author, version } = require('./plugin.json');
const { copyLegacyRegistry } = require('./registry-migration.cjs');
const { parseGitHubSource, getGitHubTreeCandidates, readGitSource, displayGitSource } = require('./git-source.cjs');
const { randomUUID } = require('node:crypto');
const { createSkillUpdater, identifyTarget, fingerprint, isContentFingerprint, matchesDirectoryManifest } = require('./skill-update.cjs');
const { isBackupStoragePath } = require('./backup-paths.cjs');

/**
 * ZTools 预加载脚本 — AI-Skills管理器
 * 两步安装流程：预览 → 选择 → 安装
 */

const userHome = process.env.USERPROFILE || process.env.HOME || '/';
const SKILLS_DIR = path.join(userHome, '.ai-skills-manager');

const REGISTRY_FILE = path.join(SKILLS_DIR, 'registry.json');

// 老版本兼容路径
const OLD_SKILLS_DIR = path.join(userHome, '.gemini', 'antigravity', 'skills');
const OLD_REGISTRY_FILE = path.join(OLD_SKILLS_DIR, 'registry.json');
let MEM_REGISTRY = null; // 内存缓存
let CACHED_SKILLS = null; // 缓存的完整技能列表

// 单例模式获取注册表内容 (带写缓冲/内存同步)
async function getRawRegistry() {
  if (MEM_REGISTRY) return MEM_REGISTRY;
  ensureRegistry();
  try {
    const data = await fs.promises.readFile(REGISTRY_FILE, 'utf-8');
    MEM_REGISTRY = JSON.parse(data);
    return MEM_REGISTRY;
  } catch (error) {
    console.error("读取 registry.json 失败:", error);
    return [];
  }
}

const AGENT_CONFIGS = [
  { id: 'antigravity', name: 'Antigravity', path: '.gemini/antigravity/skills' },
  { id: 'claudecode', name: 'Claude Code', path: '.claude/skills' },
  { id: 'trae', name: 'Trae', path: '.trae/skills' },
  { id: 'traecn', name: 'Trae CN', path: '.trae-cn/skills' },
  { id: 'openclaw', name: 'OpenClaw', path: 'skills' },
  { id: 'mcpjam', name: 'MCPJam', path: '.mcpjam/skills' },
  { id: 'mistralvibe', name: 'Mistral Vibe', path: '.vibe/skills' },
  { id: 'mux', name: 'Mux', path: '.mux/skills' },
  { id: 'openhands', name: 'OpenHands', path: '.openhands/skills' },
  { id: 'pi', name: 'Pi', path: '.pi/skills' },
  { id: 'qoder', name: 'Qoder', path: '.qoder/skills' },
  { id: 'qwencode', name: 'Qwen Code', path: '.qwen/skills' },
  { id: 'roocode', name: 'Roo Code', path: '.roo/skills' },
  { id: 'windsurf', name: 'Windsurf', path: '.windsurf/skills' },
  { id: 'zencoder', name: 'Zencoder', path: '.zencoder/skills' },
  { id: 'neovate', name: 'Neovate', path: '.neovate/skills' },
  { id: 'pochi', name: 'Pochi', path: '.pochi/skills' },
  { id: 'adal', name: 'AdaL', path: '.adal/skills' },
  { id: 'crush', name: 'Crush', path: '.crush/skills' },
  { id: 'droid', name: 'Droid', path: '.factory/skills' },
  { id: 'goose', name: 'Goose', path: '.goose/skills' },
  { id: 'junie', name: 'Junie', path: '.junie/skills' },
  { id: 'iflow', name: 'iFlow CLI', path: '.iflow/skills' },
  { id: 'kilocode', name: 'Kilo Code', path: '.kilocode/skills' },
  { id: 'kiro', name: 'Kiro CLI', path: '.kiro/skills' },
  { id: 'kode', name: 'Kode', path: '.kode/skills' },
  { id: 'augment', name: 'Augment', path: '.augment/skills' },
  { id: 'ibm_bob', name: 'IBM Bob', path: '.bob/skills' },
  { id: 'codebuddy', name: 'CodeBuddy', path: '.codebuddy/skills' },
  { id: 'commandcode', name: 'Command Code', path: '.commandcode/skills' },
  { id: 'continue', name: 'Continue', path: '.continue/skills' },
  { id: 'cortexcode', name: 'Cortex Code', path: '.cortex/skills' },
  { id: 'amp', name: 'Amp', path: '.config/agents/skills' },
  { id: 'cline', name: 'Cline', path: '.config/agents/skills' },
  { id: 'codex', name: 'Codex', path: '.codex/skills' },
  { id: 'cursor', name: 'Cursor', path: '.cursor/skills' },
  { id: 'deepagents', name: 'Deep Agents', path: '.deep-agents/skills' },
  { id: 'firebender', name: 'Firebender', path: '.firebender/skills' },
  { id: 'geminicli', name: 'Gemini CLI', path: '.gemini/skills' },
  { id: 'copilot', name: 'GitHub Copilot', path: '.copilot/skills' },
  { id: 'kimicode', name: 'Kimi Code CLI', path: '.kimi/skills' },
  { id: 'opencode', name: 'OpenCode', path: '.config/opencode/skills' },
  { id: 'warp', name: 'Warp', path: '.warp/skills' }
];

const scanRoots = require('./scan-roots.cjs').createScanRoots({ dataDir: SKILLS_DIR, home: userHome });
const globalSkillsId = 'global-agents';
const pathKey = value => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);
function scanIdentity(value) {
  try { return pathKey(fs.realpathSync(value)); } catch { return pathKey(value); }
}
const managedBuiltinIds = new Set(scanRoots.getPresetDefinitions().map(preset => preset.id));
function extraScanConfigs(presets = scanRoots.getPresets()) {
  return [...presets.flatMap(preset => {
    if (!AGENT_CONFIGS.some(agent => agent.id === preset.id)) return [preset];
    if (pathKey(preset.path) === pathKey(getPathForAgent(preset.id))) return [];
    return [{ ...preset, id: `preset-${preset.id}` }];
  }), ...scanRoots.listSync()];
}
function allAgentConfigs() {
  return [...AGENT_CONFIGS, ...extraScanConfigs()];
}
function discoveryConfigs() {
  const presets = scanRoots.getPresets();
  const builtin = AGENT_CONFIGS.filter(agent => !managedBuiltinIds.has(agent.id) || presets.some(preset =>
    preset.id === agent.id && pathKey(preset.path) === pathKey(getPathForAgent(agent.id))));
  const result = [];
  const seen = new Set();
  const extras = extraScanConfigs(presets);
  for (const config of [...extras.filter(agent => agent.id === globalSkillsId), ...builtin,
    ...extras.filter(agent => agent.id !== globalSkillsId)]) {
    const base = discoveryBase(config);
    const identity = scanIdentity(base);
    if (isBackupStoragePath(base) || isBackupStoragePath(identity)) continue;
    if (seen.has(identity)) continue;
    seen.add(identity); result.push(config);
  }
  return result;
}
// 解析多 Agent 框架路径
function getPathForAgent(agentId) {
  const home = process.env.USERPROFILE || process.env.HOME || '/';
  const conf = AGENT_CONFIGS.find(a => a.id === agentId) || allAgentConfigs().find(a => a.id === agentId);
  if (conf) {
    if (agentId === 'codex' && process.env.CODEX_HOME) return path.resolve(process.env.CODEX_HOME, 'skills');
    if (agentId === 'claudecode' && process.env.CLAUDE_CONFIG_DIR) return path.resolve(process.env.CLAUDE_CONFIG_DIR, 'skills');
    return path.isAbsolute(conf.path) ? conf.path : path.join(home, ...conf.path.split('/'));
  }
  if (agentId === globalSkillsId) throw new Error('全局 Skill 目录未启用或不可用。');
  // 自定义路径安全校验：必须在用户主目录下，且不能包含路径穿越
  const resolved = path.resolve(agentId);
  if (!resolved.startsWith(home) || agentId.includes('..')) {
    throw new Error(`不安全的路径: ${agentId}`);
  }
  return resolved;
}

function discoveryBase(config) {
  return path.isAbsolute(config.path) ? config.path : getPathForAgent(config.id);
}
const registeredScanPaths = () => discoveryConfigs().map(discoveryBase);
const managedRoots = () => allAgentConfigs().map(discoveryBase);

// 确保目录和文件存在
function ensureRegistry() {
  if (!fs.existsSync(SKILLS_DIR)) {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
  }
  if (!fs.existsSync(REGISTRY_FILE)) {
    fs.writeFileSync(REGISTRY_FILE, JSON.stringify([]));
  }
}

// 保留旧注册表，且不会覆盖已有新版记录。
async function migrateLegacyData() {
  try {
    if (await copyLegacyRegistry(OLD_REGISTRY_FILE, REGISTRY_FILE)) {
      MEM_REGISTRY = null;
      CACHED_SKILLS = null;
    }
  } catch (e) {
    console.error("数据迁移过程中发生错误:", e);
  }
}

// 辅助函数：从 SKILL.md 提取描述 (异步版本)
async function extractDescription(skillPath) {
  const mdPath_standard = path.join(skillPath, 'SKILL.md');
  const mdPath_lower = path.join(skillPath, 'skill.md');

  const fileExistsAsync = async (p) => fs.promises.access(p).then(() => true).catch(() => false);
  let mdPath = null;
  try {
    if (await fileExistsAsync(mdPath_standard)) mdPath = mdPath_standard;
    else if (await fileExistsAsync(mdPath_lower)) mdPath = mdPath_lower;
  } catch (e) { }

  if (mdPath) {
    try {
      const readline = require('readline');
      const fileStream = fs.createReadStream(mdPath, { encoding: 'utf-8' });
      const rl = readline.createInterface({
        input: fileStream,
        crlfDelay: Infinity
      });

      let inFrontmatter = false;
      let lineCount = 0;
      let foundDescriptionMode = null;
      const block = [];
      let desc = '';

      try {
        for await (const line of rl) {
          lineCount++;
          if (lineCount > 500) break; // 防止处理超大 MD 文件导致挂起

          if (lineCount === 1 && line.match(/^---\s*$/)) {
            inFrontmatter = true;
            continue;
          }

          if (foundDescriptionMode === 'folded' || foundDescriptionMode === 'literal') {
            if (line.trim() === '') {
              block.push('');
            } else if (line.match(/^[ \t]+/)) {
              block.push(line.trim());
            } else {
              rl.close();
              desc = block.join(foundDescriptionMode === 'folded' ? ' ' : '\n').replace(/ +/g, ' ').trim();
              if (desc === '{}' || desc === '[]') return '';
              return desc;
            }
          } else if (foundDescriptionMode === 'doublequote') {
            if (line.endsWith('"')) {
              block.push(line.substring(0, line.length - 1));
              rl.close();
              desc = block.join('\n').trim();
              if (desc === '{}' || desc === '[]') return '';
              return desc;
            }
            block.push(line);
          } else if (foundDescriptionMode === 'singlequote') {
            if (line.endsWith("'")) {
              block.push(line.substring(0, line.length - 1));
              rl.close();
              desc = block.join('\n').trim();
              if (desc === '{}' || desc === '[]') return '';
              return desc;
            }
            block.push(line);
          } else {
            // foundDescriptionMode === null
            if (inFrontmatter && line.match(/^---\s*$/)) {
              inFrontmatter = false;
              break; // Stop parsing after frontmatter closure
            }

            const match = line.match(/^description:\s*(.*)/i);
            if (match) {
              desc = match[1].trim();
              if (desc === '|' || desc === '>') {
                foundDescriptionMode = desc === '>' ? 'folded' : 'literal';
              } else if (desc.startsWith('"') && !desc.endsWith('"')) {
                foundDescriptionMode = 'doublequote';
                block.push(desc.substring(1));
              } else if (desc.startsWith("'") && !desc.endsWith("'")) {
                foundDescriptionMode = 'singlequote';
                block.push(desc.substring(1));
              } else {
                if ((desc.startsWith('"') && desc.endsWith('"')) || (desc.startsWith("'") && desc.endsWith("'"))) {
                  desc = desc.substring(1, desc.length - 1);
                }
                rl.close();
                if (desc === '{}' || desc === '[]') return '';
                return desc;
              }
            }
          }
        }
      } finally {
        rl.close();
        fileStream.destroy();
      }

      if (foundDescriptionMode === 'folded' || foundDescriptionMode === 'literal') {
        desc = block.join(foundDescriptionMode === 'folded' ? ' ' : '\n').replace(/ +/g, ' ').trim();
        if (desc === '{}' || desc === '[]') return '';
        return desc;
      } else if (foundDescriptionMode === 'doublequote' || foundDescriptionMode === 'singlequote') {
        desc = block.join('\n').trim();
        if (desc === '{}' || desc === '[]') return '';
        return desc;
      }
    } catch (e) { }
  }
  return '';
}

// ========== 获取已安装列表 (异步优化与内存加速版) ==========
async function getSkillsList() {
  if (CACHED_SKILLS) {
    return CACHED_SKILLS;
  }

  const registry = await getRawRegistry();
  const actualSkills = [];
  const fileExistsAsync = async (p) => fs.promises.access(p).then(() => true).catch(() => false);

  // 1. 并发处理已在注册表中的技能
  const registryPromises = registry.map(async (skill) => {
    try {
      if (await fileExistsAsync(skill.localPath)) {
        if (isBackupStoragePath(skill.localPath) || isBackupStoragePath(await fs.promises.realpath(skill.localPath))) return null;
        const metaPath = path.join(skill.localPath, 'metadata.json');

        if (await fileExistsAsync(metaPath)) {
          try {
            const metaJson = await fs.promises.readFile(metaPath, 'utf-8');
            const meta = JSON.parse(metaJson);
            if (meta.source_url) skill.sourceUrl = meta.source_url;
            if (Object.hasOwn(meta, 'release')) skill.release = meta.release;
            if (Object.hasOwn(meta, 'source_path')) skill.sourcePath = meta.source_path;
            if (Object.hasOwn(meta, 'git_source')) skill.gitSource = meta.git_source;
            if (Object.hasOwn(meta, 'content_hash')) skill.contentHash = meta.content_hash;
            if (meta.installed_at) skill.installedAt = meta.installed_at;
            if (meta.name) skill.name = meta.name;
            // 确保描述是字符串类型
            if (meta.description && typeof meta.description === 'string') {
              skill.description = meta.description;
            } else if (meta.description && typeof meta.description === 'object') {
              skill.description = ''; // 忽略错误的对象类型
            }
          } catch (e) { }
        }

        if (!skill.description) {
          skill.description = await extractDescription(skill.localPath);
        }

        const mdPath = path.join(skill.localPath, 'SKILL.md');
        const mdExists = await fileExistsAsync(mdPath);
        const statPath = mdExists ? mdPath : skill.localPath;
        const stats = await fs.promises.stat(statPath);
        skill.updatedAt = stats.mtime.toISOString();

        return skill;
      }
    } catch (e) { }
    return null;
  });

  const processedRegistry = await Promise.all(registryPromises);
  actualSkills.push(...processedRegistry.filter(s => s !== null));

  // 2. 扫描所有 Agent 路径 (并发扫描)
  const normalize = p => p.toLowerCase().replace(/\\/g, '/');
  const registeredIdentities = new Set(actualSkills.map(skill => scanIdentity(skill.localPath)));

  const scanPromises = discoveryConfigs().map(async (agentConf) => {
    const p = discoveryBase(agentConf);
    try {
      if (!(await fileExistsAsync(p))) return [];
      const dirents = await fs.promises.readdir(p, { withFileTypes: true });

      const skillPromises = dirents.map(async (dirent) => {
        if (dirent.isDirectory()) {
          if (dirent.name.startsWith('.') || dirent.name.startsWith('_')) return null;

          const skillPath = path.join(p, dirent.name);
          const normSkillPath = normalize(skillPath);

          // 检查是否已经在 registry 中处理过
          if (!actualSkills.some(s => normalize(s.localPath) === normSkillPath) &&
            (agentConf.id !== globalSkillsId || !registeredIdentities.has(scanIdentity(skillPath)))) {
            let sourceUrl = '未注册';
            const stats = await fs.promises.stat(skillPath);
            let installedAt = stats.birthtime.toISOString();
            let name = dirent.name;
            let description = '';
            let release = null;
            let sourcePath = null;
            let gitSource = null;
            let contentHash = null;

            const metaPath = path.join(skillPath, 'metadata.json');
            const mdPath = path.join(skillPath, 'SKILL.md');
            if (agentConf.id === globalSkillsId && !(await fs.promises.lstat(mdPath).catch(() => null))?.isFile() &&
                !(await fs.promises.lstat(path.join(skillPath, 'skill.md')).catch(() => null))?.isFile()) return null;

            if (await fileExistsAsync(metaPath)) {
              try {
                const metaJson = await fs.promises.readFile(metaPath, 'utf-8');
                const meta = JSON.parse(metaJson);
                if (meta.source_url) sourceUrl = meta.source_url;
                if (meta.release) release = meta.release;
                if (meta.source_path) sourcePath = meta.source_path;
                if (meta.git_source) gitSource = meta.git_source;
                if (meta.content_hash) contentHash = meta.content_hash;
                if (meta.installed_at) installedAt = meta.installed_at;
                if (meta.name) name = meta.name;
                if (meta.description && typeof meta.description === 'string') {
                  description = meta.description;
                }
              } catch (e) { }
            }

            if (!description) {
              description = await extractDescription(skillPath);
            }

            const mdExists = await fileExistsAsync(mdPath);
            const updateStatPath = mdExists ? mdPath : skillPath;
            const updateStats = await fs.promises.stat(updateStatPath);
            const updatedAt = updateStats.mtime.toISOString();

            return {
              id: `local_${agentConf.id}_${dirent.name.toLowerCase()}`,
              name: name,
              description: description,
              agent: agentConf.id,
              localPath: skillPath,
              sourceUrl: sourceUrl,
              sourcePath,
              gitSource,
              contentHash,
              release,
              installedAt: installedAt,
              updatedAt: updatedAt
            };
          }
        }
        return null;
      });

      const results = await Promise.all(skillPromises);
      return results.filter(r => r !== null);
    } catch (e) { return []; }
  });

  const scannedResults = await Promise.all(scanPromises);
  scannedResults.forEach(res => actualSkills.push(...res));

  CACHED_SKILLS = actualSkills;

  return actualSkills;
}



const downloader = require('./download.cjs').createDownloader();

function gitCloneWithFallback(inline, ...args) {
  if (inline) return downloader.clone(...args);
  window.dispatchEvent(new CustomEvent('skill-download-state', { detail: { active: true } }));
  window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'download', state: 'start' } }));
  return downloader.clone(...args).then(result => {
    window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'download', state: 'done' } }));
    return result;
  }, error => {
    window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'download', state: 'error', error: error.message } }));
    throw error;
  }).finally(() => {
    window.dispatchEvent(new CustomEvent('skill-download-state', { detail: { active: false } }));
  });
}

function releaseProgress(callback, inline) {
  return progress => {
    const detail = { ...progress, unit: progress.stage === 'download' ? 'bytes' : 'files' };
    if (!inline && progress.stage) window.dispatchEvent(new CustomEvent('skill-task-progress', { detail }));
    if (callback && typeof progress.text === 'string') callback(detail);
  };
}
const { createReleaseClient } = require('./release.cjs');
const releaseClient = createReleaseClient();
const directoryClient = require('./github-directory.cjs').createDirectoryClient();
const directoryJobs = new Set();
const directoryCatalogs = new Map();
const directoryCatalogTTL = 15 * 60 * 1000;

async function runDirectoryJob(label, task, onProgress, inline = false) {
  const controller = new AbortController();
  const job = { controller, inline };
  directoryJobs.add(job);
  const emit = details => { if (!inline) window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'download', label, ...details } })); };
  if (!inline && [...directoryJobs].filter(x => !x.inline).length === 1) window.dispatchEvent(new CustomEvent('skill-download-state', { detail: { active: true } }));
  emit({ state: 'start' });
  job.done = Promise.resolve().then(() => task(controller.signal, event => {
    const detail = { unit: 'files', ...event };
    emit(detail);
    if (typeof event.text === 'string') onProgress?.(detail);
  }));
  try {
    const result = await job.done;
    emit({ state: 'done' });
    return result;
  } catch (error) {
    const failure = controller.signal.aborted ? Object.assign(new Error('已取消 GitHub 操作。'), { code: 'CANCELLED' }) : error;
    emit({ state: failure.code === 'CANCELLED' ? 'done' : 'error', error: failure.message });
    throw failure;
  } finally {
    directoryJobs.delete(job);
    if (!inline && ![...directoryJobs].some(x => !x.inline)) window.dispatchEvent(new CustomEvent('skill-download-state', { detail: { active: false } }));
  }
}

async function previewDirectory(repoUrl, onProgress) {
  const catalog = await runDirectoryJob('读取 Skill 目录清单', signal => directoryClient.list(repoUrl, { signal }), onProgress);
  const choices = catalog.skills.filter(skill => skill.path !== '.');
  if (!choices.length) {
    throw new Error(catalog.skills.some(skill => skill.path === '.')
      ? '这个 Skill 位于仓库根目录，无法单独下载其子目录。可重新导入并选择作者附件，或明确选择下载整仓。'
      : '仓库中未发现可单独下载的 Skill 目录。未下载整仓。');
  }
  const catalogId = randomUUID();
  const counts = new Map();
  for (const skill of choices) {
    const key = skill.name.normalize('NFC').toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const names = new Map();
  const skills = choices.map(skill => {
    let name = counts.get(skill.name.normalize('NFC').toLowerCase()) === 1 ? skill.name : `${skill.name} · ${skill.path}`;
    while (names.has(name)) name += ' ·';
    names.set(name, skill.path);
    return { ...skill, name };
  });
  const now = Date.now();
  for (const [id, saved] of directoryCatalogs) if (saved.expires <= now) directoryCatalogs.delete(id);
  if (directoryCatalogs.size >= 8) directoryCatalogs.delete(directoryCatalogs.keys().next().value);
  directoryCatalogs.set(catalogId, { catalog, names, expires: now + directoryCatalogTTL });
  onProgress?.({ type: 'info', text: `发现 ${skills.length} 个 Skill 目录。选中后才下载文件，不下载整仓。\n` });
  return { catalogId, skills, gitUrl: catalog.gitUrl };
}

function discardDirectoryCatalog(id) { directoryCatalogs.delete(id); }

function estimateInstallFromPreview(previewData, selectedSkillNames, targetPaths) {
  const saved = previewData?.catalogId ? directoryCatalogs.get(previewData.catalogId) : null;
  if (previewData?.catalogId && (!saved || saved.expires <= Date.now())) throw new Error('目录预览已失效，请重新读取仓库。');
  return require('./install-preview.cjs').createInstallPlan(previewData, selectedSkillNames, targetPaths, {
    directoryClient, saved,
    resolveTarget(id) {
      const config = allAgentConfigs().find(agent => agent.id === id);
      return { baseDir: getPathForAgent(id), label: config?.name || '自定义目录' };
    },
    verifyDestination: verifyWritableDestination
  });
}

async function prepareDirectorySelection(id, selectedNames, onProgress) {
  const saved = directoryCatalogs.get(id);
  discardDirectoryCatalog(id);
  if (!saved || saved.expires <= Date.now()) throw new Error('目录预览已失效，请重新读取仓库。');
  if (!Array.isArray(selectedNames)) throw new Error('请选择预览结果中的 Skill。');
  const selected = [...new Set(selectedNames)].map(name => saved.names.get(name));
  if (!selected.length || selected.some(path => !path)) throw new Error('请选择预览结果中的 Skill。');
  const paths = new Set(selected);
  const names = saved.catalog.skills.filter(skill => paths.has(skill.path)).map(skill => skill.name.normalize('NFC').toLowerCase());
  if (new Set(names).size !== names.length) throw new Error('所选 Skill 中有同名目录，会写入同一个安装位置。请分开安装并选择不同目标。');
  const data = await runDirectoryJob('下载所选 Skill', (signal, progress) => directoryClient.prepare(saved.catalog, selected, progress, { signal }), onProgress);
  return { ...data, gitSource: { ...data.gitSource, downloadMode: 'directory' } };
}

async function prepareRelease(repoUrl, selection, onProgress, { inline = false, signal, previewOnly = false } = {}) {
  let stage = 'download';
  const emit = detail => { if (!inline) window.dispatchEvent(new CustomEvent('skill-task-progress', { detail })); };
  emit({ stage, state: 'start' });
  try {
    const result = await releaseClient.prepare(repoUrl, selection, progress => {
      if (progress.stage) stage = progress.stage;
      releaseProgress(onProgress, inline)(progress);
    }, { signal, previewOnly });
    emit({ stage, state: 'done' });
    return result;
  } catch (error) {
    emit({ stage, state: 'error', error: error.message });
    throw error;
  }
}
let pendingReleaseChoice = null;
let choosingSource = false;
async function previewSkills(repoUrl, onProgress) {
  if (choosingSource) throw new Error('请先完成或取消上一次下载方式选择。');
  choosingSource = true;
  try { return await chooseDownloadSource(repoUrl, onProgress); }
  finally { choosingSource = false; }
}
async function chooseDownloadSource(repoUrl, onProgress) {
  const parsed = parseGitHubSource(repoUrl);
  const canBrowse = parsed.gitUrl.startsWith('https://github.com/');
  const releaseRepo = canBrowse && !parsed.ref ? parsed.gitUrl.slice(0, -4) : null;
  let catalog;
  try { catalog = releaseRepo ? await releaseClient.list(releaseRepo) : { releases: [] }; }
  catch (error) {
    if (error.code === 'CANCELLED') throw error;
    catalog = { releases: [], error: error.message, ...(error.code === 'GITHUB_RATE_LIMIT' ? { limitedReleasesPage: `${releaseRepo}/releases` } : {}) };
  }
  const choice = await new Promise(resolve => {
    pendingReleaseChoice = resolve;
    window.dispatchEvent(new CustomEvent('skill-release-choice', { detail: { ...catalog, canBrowse } }));
  });
  if (!choice || choice.type === 'cancel') throw Object.assign(new Error('已取消下载。'), { code: 'CANCELLED' });
  if (choice.type === 'directories' && canBrowse) return previewDirectory(repoUrl, onProgress);
  if (choice.type === 'source') return previewSourceSkills(repoUrl, onProgress);
  const release = catalog.releases.find(item => choice.type === 'snapshot' ? item.source && item.tag === choice.tag
    : choice.type === 'release' && item.assets.some(asset => asset.id === choice.assetId));
  if (!releaseRepo || !release) throw new Error('下载方式已失效，请重新选择。');
  window.dispatchEvent(new CustomEvent('skill-download-state', { detail: { active: true } }));
  try { return await prepareRelease(releaseRepo, choice.type === 'snapshot' ? { kind: 'source', tag: choice.tag } : choice.assetId, onProgress); }
  finally { window.dispatchEvent(new CustomEvent('skill-download-state', { detail: { active: false } })); }
}
function resolveReleaseChoice(choice) {
  if (!pendingReleaseChoice) return;
  const resolve = pendingReleaseChoice; pendingReleaseChoice = null; resolve(choice);
}

async function downloadSkillSource(repoUrl, onProgress, locked, inline = false) {
  const { gitUrl, subPath, ref } = parseGitHubSource(repoUrl);
  const treeCandidates = locked ? null : getGitHubTreeCandidates(repoUrl);
  const tempDir = await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(), 'ai_skills_preview_'));
  const cloneDir = path.join(tempDir, 'repo');
  try {
    const resolved = await gitCloneWithFallback(inline, gitUrl, cloneDir, onProgress, {
      ref: locked ? locked.ref : ref, kind: locked?.kind, treeCandidates
    });
    const gitSource = readGitSource(cloneDir, gitUrl, resolved ? resolved.ref : locked ? locked.ref : ref);
    return { tempDir, cloneDir, gitUrl, gitSource, subPath: resolved ? resolved.subPath : subPath };
  } catch (error) {
    if (error.code !== 'PROCESS_STILL_RUNNING') cancelPreview(tempDir);
    throw error;
  }
}

// ========== 第一步：预览仓库中的 Skills 列表 ==========
async function previewSourceSkills(repoUrl, onProgress) {
  const data = await downloadSkillSource(repoUrl, onProgress);
  const { tempDir, cloneDir, gitUrl, subPath } = data;
  try {
    let skills = [];

    // 1. 如果指定了子路径
    if (subPath) {
      const targetDir = path.join(cloneDir, ...subPath.split('/'));
      if (fs.existsSync(targetDir) && (fs.existsSync(path.join(targetDir, 'SKILL.md')) || fs.existsSync(path.join(targetDir, 'skill.md')))) {
        skills.push({ name: path.basename(targetDir), path: subPath });
      } else if (fs.existsSync(targetDir) && fs.statSync(targetDir).isDirectory()) {
        const subDirs = fs.readdirSync(targetDir, { withFileTypes: true });
        for (const d of subDirs) {
          if (d.isDirectory() && (fs.existsSync(path.join(targetDir, d.name, 'SKILL.md')) || fs.existsSync(path.join(targetDir, d.name, 'skill.md')))) {
            skills.push({ name: d.name, path: `${subPath}/${d.name}` });
          }
        }
      }
      if (!skills.length) throw new Error('指定的仓库路径中未找到 Skill；不会改用其他路径。');
    }

    // 2. 默认路径
    if (skills.length === 0) {
      const skillsSubDir = path.join(cloneDir, 'skills');
      if (fs.existsSync(skillsSubDir) && fs.statSync(skillsSubDir).isDirectory()) {
        const subDirs = fs.readdirSync(skillsSubDir, { withFileTypes: true });
        for (const d of subDirs) {
          if (d.isDirectory() && (fs.existsSync(path.join(skillsSubDir, d.name, 'SKILL.md')) || fs.existsSync(path.join(skillsSubDir, d.name, 'skill.md')))) {
            skills.push({ name: d.name, path: `skills/${d.name}` });
          }
        }
      }
      if (skills.length === 0 && (fs.existsSync(path.join(cloneDir, 'SKILL.md')) || fs.existsSync(path.join(cloneDir, 'skill.md')))) {
        skills.push({ name: path.basename(gitUrl, '.git'), path: '.' });
      }
    }

    // 3. 递归深度搜索
    if (skills.length === 0) {
      if (onProgress) onProgress({ type: 'info', text: `[搜索] 标准结构未匹配，启动深度检索...\n` });
      function recursiveSearch(dir, relPath, depth = 0) {
        if (depth > 10) return; // 限制搜索深度，防止超大仓库导致挂起
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            // 跳过无效和巨大的隐藏文件夹，但必须允许 .claude 等 Agent 特定文件夹
            if (entry.name === '.git' || entry.name === 'node_modules') continue;
            const full = path.join(dir, entry.name);
            const currentRel = relPath ? `${relPath}/${entry.name}` : entry.name;
            if (fs.existsSync(path.join(full, 'SKILL.md')) || fs.existsSync(path.join(full, 'skill.md'))) {
              skills.push({ name: entry.name, path: currentRel });
            } else {
              recursiveSearch(full, currentRel, depth + 1);
            }
          }
        }
      }
      recursiveSearch(cloneDir, '');
    }

    if (skills.length === 0) {
      throw new Error("同步失败：在该仓库中未发现任何 SKILL.md 文件。请确认地址是否正确。");
    }

    // 4. 为发现的每个技能补充描述
    const resolvedSkills = await Promise.all(skills.map(async (s) => {
      const sp = s.path === '.' ? cloneDir : path.join(cloneDir, ...s.path.split('/'));
      const description = await extractDescription(sp);
      return { ...s, description };
    }));
    if (onProgress) onProgress({ type: 'info', text: `[成功] 发现 ${resolvedSkills.length} 个技能: ${resolvedSkills.map(s => s.name).join(', ')}\n` });
    return { ...data, skills: resolvedSkills };
  } catch (err) {
    cancelPreview(tempDir);
    throw err;
  }
}

// ========== 第二步：安装技能 ==========
async function installFromPreview(previewData, selectedSkillNames, targetPaths, repoUrl, onProgress, keepTemp = false) {
  return installSelected(previewData, selectedSkillNames, targetPaths, repoUrl, onProgress, keepTemp);
}

async function installSelected(previewData, selectedSkillNames, targetPaths, repoUrl, onProgress, keepTemp = false, confirmedPlan = null) {
  const assertDestinationPlan = async () => {
    if (!confirmedPlan) return;
    const current = await estimateInstallFromPreview(previewData, selectedSkillNames, targetPaths);
    if (JSON.stringify(current.destinations) !== JSON.stringify(confirmedPlan.destinations)) {
      throw new Error('安装目标或备份状态已变化，请重新预览并确认。未改动目标文件。');
    }
  };
  if (previewData.catalogId) {
    await assertDestinationPlan();
    const downloaded = await prepareDirectorySelection(previewData.catalogId, selectedSkillNames, onProgress);
    return installSelected(downloaded, downloaded.skills.map(skill => skill.name), targetPaths, repoUrl, onProgress, keepTemp, confirmedPlan);
  }
  const { tempDir, cloneDir, skills } = previewData;
  window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'install', state: 'start' } }));

  try {
    await assertDestinationPlan();
    const selectedSkills = skills.filter(s => selectedSkillNames.includes(s.name));

    if (selectedSkills.length === 0) {
      throw new Error("未选择任何待安装技能");
    }

    ensureRegistry();
    let destinationIndex = 0;
    for (const skill of selectedSkills) {
      const sourcePath = skill.path === '.' ? cloneDir : path.join(cloneDir, ...skill.path.split('/'));
      const skillSpecificUrl = previewData.local ? '本地/未托管' : previewData.gitSource ? displayGitSource(previewData.gitSource, skill.path) : repoUrl;
      const originPath = previewData.local ? null : skill.path;
      const identity = previewData.directoryKeys?.get(skill.path);
      const gitSource = identity ? { ...previewData.gitSource, directoryKey: identity.key, treeSha: identity.treeSha } : previewData.gitSource || null;

      for (const tp of targetPaths) {
        const baseDir = getPathForAgent(tp);

        // 安全过滤：防止路径穿越
        const safeName = path.basename(skill.name);
        if (!safeName || safeName === "." || safeName === "..") continue;
        const finalDir = path.join(baseDir, safeName);
        const destination = await verifyWritableDestination(baseDir, safeName);
        window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'install', state: 'start', label: skill.name } }));
        const expected = confirmedPlan?.destinations[destinationIndex++];
        const registry = readWritableRegistry();
        const targetIndex = registry.findIndex(r => path.relative(r.localPath, finalDir) === '');
        const previous = registry[targetIndex];
        const now = new Date().toISOString();
        const newEntry = {
          id: previous?.id ?? randomUUID(),
          name: skill.name,
          description: (typeof skill.description === 'string' ? skill.description : '') || '',
          localPath: finalDir,
          sourceUrl: previewData.release ? previewData.gitUrl : skillSpecificUrl,
          release: previewData.release || null,
          localImport: previewData.local || null,
          sourcePath: originPath,
          gitSource,
          installedAt: now,
          updatedAt: now
        };
        const installed = await require('./install.cjs').installFolderAsync(sourcePath, baseDir, safeName, {
          expectedDestination: expected?.destination ?? destination,
          expectedBackup: expected?.willBackup,
          beforeSwap: async () => {
            if (pathKey(getPathForAgent(tp)) !== pathKey(baseDir) ||
              pathKey(await verifyWritableDestination(baseDir, safeName)) !== pathKey(destination)) {
              throw new Error('安装目标已变化，未替换。');
            }
          },
          onProgress: progress => {
            window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { ...progress, label: skill.name } }));
          },
          prepareStage: async stage => {
            newEntry.contentHash = await fingerprint(stage);
            await fs.promises.writeFile(path.join(stage, 'metadata.json'), JSON.stringify({
              name: newEntry.name, description: newEntry.description, source_url: newEntry.sourceUrl, installed_at: now,
              type: previewData.local ? 'local' : previewData.release ? 'release' : 'git', local_import: newEntry.localImport,
              source_path: originPath, git_source: gitSource, content_hash: newEntry.contentHash, release: newEntry.release
            }, null, 2));
          },
          commit: () => {
            if (targetIndex >= 0) registry[targetIndex] = newEntry; else registry.push(newEntry);
            saveUpdateRegistry(registry);
          }
        });
        CACHED_SKILLS = null;
        await reportBackup(installed, previous?.contentHash, onProgress);
        if (onProgress) onProgress({ type: 'info', text: `✓ 已安装 [${skill.name}] 到 ${baseDir}\n` });
      }
    }

    if (!keepTemp && tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (e) { }
    }
    window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'install', state: 'done' } }));
    return true;
  } catch (err) {
    window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: { stage: 'install', state: 'error', error: err.message } }));
    if (!keepTemp && tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (e) { }
    }
    throw err;
  }
}

// ========== 取消预览，清理临时目录 ==========
function cancelPreview(tempDir) {
  if (tempDir) {
    fs.rm(tempDir, { recursive: true, force: true }, () => { });
  }
}

// ========== 手动更新：单项和批量共用同一条路径 ==========
const needsAssociation = () => Object.assign(new Error('无法确认 GitHub 分支、标签或 Skill 路径，请在该技能的「检查更新」入口指定来源。'), { code: 'UPDATE_SOURCE_REQUIRED' });

function releaseRepository(value) {
  if (typeof value !== 'string') throw new Error('请输入 GitHub 仓库链接。');
  const input = value.trim();
  const releasePage = /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/releases(?:\/tag\/[^?#\s]+)?\/?$/i.exec(input);
  const { gitUrl } = parseGitHubSource(releasePage?.[1] || input);
  if (!gitUrl.startsWith('https://github.com/')) throw new Error('Release 来源必须是 GitHub 仓库。');
  return gitUrl.slice(0, -4);
}

async function listSkillReleaseOptions(repo) {
  const catalog = await releaseClient.list(releaseRepository(repo));
  return { repo: catalog.repo, releases: catalog.releases.map(item => ({
    tag: item.tag, name: item.name, hasSourceZip: !!item.source,
    assets: item.assets.map(({ id, name, size }) => ({ id, name, size }))
  })) };
}

const releasePreviews = new Map();
const previewTTL = 10 * 60 * 1000;
const releaseTimers = require('node:timers');
const releasePreviewSource = skill => JSON.stringify([skill.localPath, skill.sourceUrl, skill.sourcePath,
  skill.release, skill.gitSource, skill.contentHash, skill.associationPending]);
function takeReleasePreview(token) {
  const record = releasePreviews.get(token);
  if (!record) return;
  releasePreviews.delete(token);
  releaseTimers.clearTimeout(record.timer);
  return record;
}

async function cleanReleaseStage(data) {
  if (data?.tempDir) await fs.promises.rm(data.tempDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }).catch(error => {
    console.warn('Release preview cleanup failed:', error.message);
  });
}

async function cancelSkillRelease(token) { takeReleasePreview(token); }

async function previewSkillRelease(skillPath, repo, assetId, onProgress, signal) {
  if (!Number.isSafeInteger(assetId) || assetId <= 0) throw new Error('请选择一个作者发布的 ZIP 附件。');
  const skill = (await getFreshSkills()).find(item => item.localPath === skillPath);
  if (!skill) throw new Error('找不到该技能记录，请刷新后重试。');
  const target = await identifyTarget(skill, managedRoots, { allowRedirect: true });
  const originalSource = releasePreviewSource(skill);
  const archive = await prepareRelease(releaseRepository(repo), assetId, onProgress, { inline: true, signal, previewOnly: true });
  if (archive.release.kind !== 'asset' || archive.release.assetId !== assetId) throw new Error('发行包已变化，请重新选择。');
  if (signal?.aborted) throw Object.assign(new Error('已取消 Release 下载或预览。'), { code: 'CANCELLED' });
  const token = randomUUID();
  // A live preview retains its verified ZIP in memory until use, cancellation or expiry.
  while (releasePreviews.size >= 2) takeReleasePreview(releasePreviews.keys().next().value);
  const timer = releaseTimers.setTimeout(() => { takeReleasePreview(token); }, previewTTL);
  timer.unref();
  releasePreviews.set(token, { skillId: skill.id, originalSource, target, archive, timer });
  return { token, release: { tag: archive.release.tag, assetName: archive.release.assetName }, skills: archive.skills.map(({ path, name }) => ({ path, name })) };
}

async function applySkillRelease(token, sourcePath, onProgress, signal) {
  const selectedRelease = takeReleasePreview(token);
  if (!selectedRelease) throw new Error('发行包预览已失效，请重新选择 ZIP。');
  const { archive, target } = selectedRelease;
  let data;
  const checkpoint = () => {
    if (signal?.aborted) throw Object.assign(new Error('已取消解压。'), { code: 'CANCELLED' });
  };
  async function verifySource() {
    checkpoint();
    const skill = (await getFreshSkills()).find(item => item.id === selectedRelease.skillId);
    checkpoint();
    if (!skill || releasePreviewSource(skill) !== selectedRelease.originalSource) throw new Error('技能记录或更新来源已变化，请重新选择发行包。');
  }
  try {
    if (!archive.skills.some(item => item.path === sourcePath)) throw new Error('请从已下载的 ZIP 中选择 Skill。');
    await verifySource();
    const report = releaseProgress(onProgress, true);
    data = await archive.extract([sourcePath], { onProgress: report, signal });
    checkpoint();
    // Preparing isolated files can stall on the filesystem. Only comparison and mutation own the queue.
    return await serializeMutation(async () => {
      await verifySource();
      report({ type: 'info', stage: 'compare', text: '解压完成，正在比较所选 Skill 内容…' });
      checkpoint();
      return updater.update(selectedRelease.skillId, onProgress, { inline: true,
        selectedRelease: { target, sourcePath, data: { ...data, release: archive.release, gitUrl: archive.gitUrl } } });
    });
  } finally { await cleanReleaseStage(data); }
}

async function getUpdateSource(skill, previews, onProgress, targetPath, inline, { useGit, batch }) {
  if (!skill.sourcePath) throw needsAssociation();
  const git = skill.gitSource;
  if (!skill.sourceUrl || (!skill.release && (!git?.ref || !['branch', 'tag'].includes(git.kind) || !git.gitUrl))) throw needsAssociation();
  const onGitHub = !skill.release && parseGitHubSource(git.gitUrl).gitUrl.startsWith('https://github.com/');
  const byDirectory = onGitHub && skill.sourcePath !== '.';
  const hasBaseline = isContentFingerprint(skill.contentHash);
  const report = (stage, text) => onProgress?.({ stage, type: 'info', text: `${text}\n` });
  if (batch && skill.release) return { choice: { status: 'skipped', reason: 'Release 需要手动选择 ZIP。请单独检查更新。' } };
  if ((!useGit || skill.release) && !batch && (skill.release || onGitHub)) {
    const suggestedRepo = releaseRepository(skill.release ? skill.sourceUrl : git.gitUrl);
    report('check', '正在读取 GitHub Release 列表，尚未下载技能文件…');
    let catalog = null;
    let reason;
    let errorCode;
    try {
      catalog = await listSkillReleaseOptions(suggestedRepo);
      if (skill.release && (typeof skill.release.repo !== 'string' || catalog.repo.toLowerCase() !== skill.release.repo.toLowerCase())) throw needsAssociation();
    } catch (error) {
      if (['CANCELLED', 'UPDATE_SOURCE_REQUIRED'].includes(error.code)) throw error;
      errorCode = error.code;
      reason = errorCode === 'GITHUB_RATE_LIMIT' ? error.message : `无法读取 Release 列表：${error.message}`;
    }
    return { choice: { status: 'release-choice', skillId: skill.id, skillPath: skill.localPath, suggestedRepo, catalog, allowGit: onGitHub, reason, errorCode } };
  }
  const key = JSON.stringify(['git', git.gitUrl, git.ref, git.kind, onGitHub ? skill.sourcePath : null]);
  let catalog;
  let identity;
  if (onGitHub) {
    try {
      report('check', '正在读取 GitHub 上的 Skill 文件清单…');
      catalog = await runDirectoryJob('检查 Skill 目录', (signal, progress) => directoryClient.list(git.gitUrl, {
        signal, locked: git, skillPath: skill.sourcePath, knownTree: hasBaseline ? git.treeSha : undefined, onProgress: progress
      }), onProgress, inline);
      if (catalog.unchangedTree) return { current: true };
      identity = directoryClient.identify(catalog, skill.sourcePath, { allowRepositoryRoot: !byDirectory });
      report('check', '正在比对文件清单，不下载技能文件…');
      if ((hasBaseline && git.directoryKey === identity.key) || await matchesDirectoryManifest(targetPath, identity.manifest)) return { current: true };
    } catch (error) {
      if (['REF_NOT_FOUND', 'REF_MISMATCH', 'PATH_NOT_FOUND', 'NO_SKILLS'].includes(error.code)) {
        throw Object.assign(new Error('记录的分支、标签或 Skill 目录已不可用，请重新指定更新来源。'), { code: 'UPDATE_SOURCE_REQUIRED', cause: error });
      }
      // Root directories can be intentionally installed from a clone even when too large for the directory API.
      if (byDirectory || error.code !== 'DIRECTORY_LIMIT') throw error;
    }
  }
  if (!previews.has(key)) {
    previews.set(key, (async () => {
        if (!byDirectory && await window.skillStackFeedback?.confirmAction({
          title: '下载整仓以更新 Skill？',
          message: '该来源不能按子目录下载。继续会下载仓库当前版本的全部文件。',
          details: [{ label: '仓库', value: git.gitUrl }, { label: '技能', value: skill.name }],
          confirmLabel: '下载整仓'
        }) !== true) throw Object.assign(new Error('已取消整仓下载。'), { code: 'SOURCE_DOWNLOAD_DECLINED' });
        if (byDirectory) {
          try {
            report('download', '文件清单与本地记录不匹配，正在下载所选 Skill 核对内容…');
            const data = await runDirectoryJob('更新所选 Skill 目录', (signal, progress) =>
              directoryClient.prepare(catalog, [skill.sourcePath], progress, { signal }), onProgress, inline);
            return { ...data, gitSource: { ...data.gitSource, downloadMode: 'directory', directoryKey: identity.key, treeSha: identity.treeSha } };
          } catch (error) {
            if (['REF_NOT_FOUND', 'REF_MISMATCH', 'PATH_NOT_FOUND', 'NO_SKILLS'].includes(error.code)) {
              throw Object.assign(new Error('记录的分支、标签或 Skill 目录已不可用，请重新指定更新来源。'), { code: 'UPDATE_SOURCE_REQUIRED', cause: error });
            }
            if (error.code !== 'DIRECTORY_DOWNLOAD_LIMIT') throw error;
            if (await window.skillStackFeedback?.confirmAction({
              title: '该 Skill 文件太多，改用 Git 下载整仓？',
              message: `${error.message} 若继续，将用 Git 下载同一分支或标签的完整仓库，只检查原 Skill 目录，不安装其他内容。`,
              details: [{ label: '仓库', value: git.gitUrl }, { label: 'Skill 目录', value: skill.sourcePath }],
              confirmLabel: '用 Git 下载整仓'
            }) !== true) throw Object.assign(new Error('未授权下载整仓，已跳过；本地文件未修改。'), { code: 'SOURCE_DOWNLOAD_DECLINED' });
          }
        }
        try {
          report('download', '正在下载仓库，以核对 Skill 内容…');
          const data = await downloadSkillSource(git.gitUrl, onProgress && (event => onProgress({ stage: 'download', ...event })), git, inline);
          return identity ? { ...data, expectedDirectoryIdentity: identity } : data;
        }
        catch (error) {
          if (error.code === 'REF_NOT_FOUND' || error.code === 'REF_MISMATCH') {
            throw Object.assign(new Error('记录的分支或标签不再可用，请为该技能重新指定更新来源。', { cause: error }), { code: 'UPDATE_SOURCE_REQUIRED' });
          }
          throw error;
        }
    })());
  }
  return previews.get(key);
}

function saveUpdateRegistry(registry) {
  const temporary = path.join(SKILLS_DIR, `.registry-update-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(registry, null, 2), { flag: 'wx' });
    fs.renameSync(temporary, REGISTRY_FILE);
    MEM_REGISTRY = registry;
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* Do not mask write failures. */ }
  }
}

function readWritableRegistry() {
  ensureRegistry();
  const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  if (!Array.isArray(registry)) throw new Error('技能注册记录无效，未保存。');
  return registry;
}

let mutationQueue = Promise.resolve();
function serializeMutation(work) {
  const result = mutationQueue.then(work);
  mutationQueue = result.catch(() => {});
  return result;
}

async function getFreshSkills() {
  CACHED_SKILLS = null;
  MEM_REGISTRY = null;
  return getSkillsList();
}

function getTrashItem() {
  try {
    const { shell } = require('electron');
    return typeof shell?.trashItem === 'function' ? shell.trashItem.bind(shell) : null;
  } catch { return null; }
}

const backupRetention = require('./backup-retention.cjs').createBackupRetention({ managedRoots, getTrashItem });
async function reportBackup(installed, baseline, onProgress) {
  if (!installed.backupPath) return;
  const backup = await backupRetention.recordAndTrim(installed, baseline);
  if (!onProgress) return;
  const label = backup.kind === 'ordinary' ? '普通备份' : backup.kind === 'local' ? '本地修改备份（不会自动清理）' : '未验证备份（不会自动清理）';
  const text = `${label}：${installed.backupPath}\n${backup.recycled ? `已将 ${backup.recycled} 份较早的普通备份移入回收站。\n` : ''}${backup.warning ? backup.warning + '\n' : ''}`;
  try { onProgress({ stage: 'install', type: 'info', text }); } catch { /* The installation has already committed. */ }
}

const recovery = require('./skill-recovery.cjs').createSkillRecovery({
  getSkills: getFreshSkills, managedRoots, describe: extractDescription,
  readRegistry: readWritableRegistry, writeRegistry: saveUpdateRegistry,
  invalidate: () => { CACHED_SKILLS = null; },
  getTrashItem: () => {
    const trash = getTrashItem();
    if (!trash) return null;
    return require('./windows-recycle.cjs').withWindowsRecycleFallback(trash);
  },
  confirmUndo: ({ name, localPath, targetPath, backupPath, changesSource, currentSource, backupSource }) => window.skillStackFeedback?.confirmAction({
    title: '恢复此 Skill 的上一版？',
    message: '将用备份替换当前版本，并保留当前文件的副本。' + (changesSource ? ' 也会恢复备份中的来源关联，替换当前来源设置。' : ''),
    details: [{ label: '技能', value: name }, { label: '原路径', value: localPath }, { label: '实际目录', value: targetPath }, { label: '上一版备份', value: backupPath },
      ...(changesSource ? [{ label: '当前来源', value: currentSource }, { label: '备份来源', value: backupSource }] : [])],
    confirmLabel: '恢复上一版'
  }),
  confirmUninstallRedirect: ({ name, localPath, targetPath }) => window.skillStackFeedback?.confirmAction({
    title: '将实际目录移入回收站？',
    message: 'Skill 通过父目录联接访问。只会移走下方的 Skill 目录，不会移除联接、整个技能库或旧备份。若其他工具共用此 Skill，也将无法从原位置读取它。',
    details: [{ label: '技能', value: name }, { label: '入口路径', value: localPath }, { label: '实际目录', value: targetPath }],
    confirmLabel: '移入回收站', danger: true
  }),
  confirmPermanent: ({ name, targetPath }) => window.skillStackFeedback?.confirmAction({
    title: '回收站不可用，仍要永久删除？',
    message: '此 Skill 未能移入回收站。永久删除无法撤销，和普通卸载不同。',
    details: [{ label: '技能', value: name }, { label: '实际目录', value: targetPath }],
    confirmLabel: '永久删除', danger: true
  })
});

async function uninstallSkill(id) {
  try { return await recovery.uninstall(id); }
  catch (error) {
    if (error.code !== 'TRASH_UNAVAILABLE') throw error;
    // A failed or uncertain recycle attempt never triggers permanent deletion.
    return recovery.uninstall(id, { permanent: true });
  }
}

async function replaceForUpdate({ skill, data, source, sourcePath, targetPath, contentHash, backupBaseline, verify, verifyContents, onProgress, inline }) {
  const base = path.dirname(targetPath);
  const folder = path.basename(targetPath);
  const description = await extractDescription(source);
  const installedAt = skill.installedAt || new Date().toISOString();
  const updatedAt = new Date().toISOString();
  const release = data.release || null;
  const sourceUrl = release ? `https://github.com/${release.repo}` : skill.sourceUrl;
  const identity = data.expectedDirectoryIdentity;
  let gitSource = data.gitSource || null;
  // A Git checkout can transform files or race with a moving branch. Only reuse
  // the API identity after verifying the actual files from the checkout.
  if (gitSource && identity && await matchesDirectoryManifest(source, identity.manifest)) {
    gitSource = { ...gitSource, directoryKey: identity.key, treeSha: identity.treeSha };
  }
  const name = skill.name || folder;
  const metadata = { name, description, source_url: sourceUrl, installed_at: installedAt,
    type: release ? 'release' : 'git', local_import: null, source_path: sourcePath, git_source: gitSource, content_hash: contentHash, release };
  const emit = detail => {
    const event = { stage: 'install', label: name, unit: 'files', ...detail };
    if (!inline) window.dispatchEvent(new CustomEvent('skill-task-progress', { detail: event }));
    else onProgress?.({ ...event, text: Number.isInteger(event.current) ? `正在复制文件：${event.current}/${event.total}` : undefined });
  };
  emit({ state: 'start' });
  try {
    const installed = await require('./install.cjs').installFolderAsync(source, base, folder, {
      updateOnly: true,
      expectedDestination: targetPath,
      beforeSwap: verify,
      beforeReplace: verifyContents,
      onProgress: emit,
      prepareStage: stage => fs.promises.writeFile(path.join(stage, 'metadata.json'), JSON.stringify(metadata, null, 2), { flag: 'wx' }),
      commit: () => {
        const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
        if (!Array.isArray(registry)) throw new Error('技能注册记录无效，未更新。');
        const index = registry.findIndex(item => item.id === skill.id && path.relative(item.localPath, skill.localPath) === '');
        if (index < 0 && registry.some(item => item.id === skill.id || path.relative(item.localPath, skill.localPath) === '')) {
          throw new Error('技能注册记录已变化，请刷新后重试。');
        }
        const entry = { ...skill, name, description, sourceUrl, sourcePath, release, gitSource, contentHash, localImport: null, associationPending: false, installedAt, updatedAt };
        if (index < 0) registry.push(entry); else registry[index] = entry;
        saveUpdateRegistry(registry);
      }
    });
    CACHED_SKILLS = null;
    await reportBackup(installed, backupBaseline, onProgress);
    emit({ state: 'done' });
    return installed;
  } catch (error) {
    CACHED_SKILLS = null;
    emit({ state: 'error', error: error.message });
    throw error;
  }
}

const updater = createSkillUpdater({
  getSkills: getFreshSkills, managedRoots, getSource: getUpdateSource, replace: replaceForUpdate, cleanup: cancelPreview,
  confirmRedirect: details => window.skillStackFeedback?.confirmRedirect(details),
  confirmLocalChanges: details => window.skillStackFeedback?.confirmLocalChanges?.(details),
  confirmRelease: ({ skill, target, data, sourcePath, needsApproval, hasBaseline, identical }) => window.skillStackFeedback?.confirmAction({
    title: identical ? '保存所选 Release 来源？' : '用所选 Release 替换此 Skill？',
    message: identical ? '文件内容相同，只保存所选来源，不替换技能文件、不创建备份。' :
      (needsApproval ? (hasBaseline ? '检测到本地修改。' : '没有已安装版本的校验记录，无法判断本地是否修改过。') + ' ' : '') +
      '会先备份现有版本，再替换实际目录。请核对所选版本，手动选择较旧的包可能降级。' +
      (target.redirected ? ' 此 Skill 通过链接访问，共用该目录的其他工具也会看到更新。' : ''),
    details: [{ label: 'Skill', value: skill.name }, { label: '仓库', value: data.release.repo },
      ...(skill.release?.tag ? [{ label: '当前 Release', value: skill.release.tag }] : []),
      { label: '所选 Release', value: data.release.tag }, { label: 'ZIP 附件', value: data.release.assetName },
      { label: '包内 Skill', value: sourcePath === '.' ? '包内根目录' : sourcePath },
      { label: '入口路径', value: skill.localPath }, { label: '实际目录', value: target.real }],
    confirmLabel: identical ? '保存来源' : '备份并替换'
  }),
  recordRelease: ({ skill, data, sourcePath, target, contentHash, verifyContents }) => associations.recordRelease(skill, target, {
    sourceUrl: `https://github.com/${data.release.repo}`, release: data.release, sourcePath, gitSource: null, contentHash, localImport: null
  }, verifyContents)
});
async function updateSkill(id, onProgress, options) {
  try { return await updater.update(id, onProgress, { inline: options?.inline === true, useGit: options?.useGit === true }); }
  catch (error) {
    if (error.code !== 'UPDATE_SOURCE_REQUIRED') throw error;
    const skill = (await getSkillsList()).find(item => item.id === id);
    if (!skill) throw error;
    let suggestedRepo = '';
    try {
      suggestedRepo = releaseRepository(skill.sourceUrl);
    } catch { /* Legacy records may not have a usable GitHub link. */ }
    return { status: 'source-required', skillPath: skill.localPath, suggestedRepo, reason: error.message };
  }
}
const batchUpdateSkills = updater.batch;

// ========== 批量删除技能 ==========
async function batchDeleteSkills(skillIds) {
  const results = { success: [], failed: [], skipped: [] };
  const skills = new Map((await getFreshSkills()).map(skill => [skill.id, skill.name]));
  for (const id of new Set(skillIds)) {
    try {
      const result = await recovery.uninstall(id);
      if (result.status === 'cancelled') { results.skipped.push({ id, name: skills.get(id), error: '已取消卸载。' }); continue; }
      results.success.push(id);
    } catch (err) {
      const group = ['SCAN_ROOT_PROTECTED', 'TRASH_UNAVAILABLE'].includes(err.code) ? 'skipped' : 'failed';
      results[group].push({ id, name: skills.get(id), error: err.message });
    }
  }
  return results;
}

// ========== Shell 辅助 ==========
function openLocalPath(localPath) {
  if (!localPath) return;

  try {
    const { shell } = require('electron');
    if (shell && shell.showItemInFolder) {
      shell.showItemInFolder(localPath);
      return;
    }
  } catch (e) { }

  const { spawn } = require('child_process');
  const platform = process.platform;

  try {
    if (platform === 'win32') {
      spawn('explorer', [localPath.replace(/\//g, '\\')], { detached: true, stdio: 'ignore' }).unref();
    } else if (platform === 'darwin') {
      spawn('open', [localPath], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [localPath], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) {
    console.error('openLocalPath failed:', e);
  }
}

function openUrl(url) {
  if (!url) return;

  // 优先尝试使用 electron 的 shell API (最直接、最安全的系统原生调用)
  try {
    const { shell } = require('electron');
    if (shell && shell.openExternal) {
      shell.openExternal(url);
      return;
    }
  } catch (e) { }

  const { spawn } = require('child_process');
  const platform = process.platform;

  try {
    // 统一的安全过滤：仅允许合规的 http/https URL
    if (!/^https?:\/\/[^\s"&|^<>]+$/.test(url)) return;

    if (platform === 'win32') {
      // 使用 explorer 彻底避免 cmd /c 执行带来的命令注入和转义问题
      spawn('explorer', [url], { detached: true, stdio: 'ignore' }).unref();
    } else if (platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) {
    console.error('openUrl failed:', e);
  }
}

// ========== 导出技能配置（不含源文件） ==========
async function exportSkillsConfig() {
  const allSkills = await getSkillsList();

  function detectAgent(localPath) {
    if (!localPath) return 'antigravity';
    const lp = localPath.toLowerCase().replace(/\\/g, '/');

    // 优先匹配具体配置的路径
    for (const agent of AGENT_CONFIGS) {
      if (lp.includes(agent.path.toLowerCase())) return agent.id;
    }

    // 兜底逻辑：如果包含 /skills 且没有具体 ID 匹配，视作 OpenClaw
    if (lp.endsWith('/skills') || lp.includes('/skills/')) return 'openclaw';

    return 'antigravity';
  }

  // 按仓库分组
  const repoGroups = new Map();
  const unmanaged = [];

  for (const skill of allSkills) {
    const agent = detectAgent(skill.localPath);
    if (!skill.sourceUrl || skill.sourceUrl === '本地/未托管') {
      unmanaged.push({ name: skill.name, agent });
      continue;
    }
    // 提取仓库主地址
    const m = skill.sourceUrl.match(/(https:\/\/github\.com\/[^/]+\/[^/]+)/);
    const repoUrl = m ? m[1] : skill.sourceUrl;
    const key = repoUrl;

    if (!repoGroups.has(key)) {
      repoGroups.set(key, { url: repoUrl, skills: [], targets: new Set() });
    }
    const g = repoGroups.get(key);
    if (!g.skills.includes(skill.name)) g.skills.push(skill.name);
    g.targets.add(agent);
  }

  const config = {
    version: 1,
    exportedAt: new Date().toISOString(),
    description: "AI-Skills管理器 配置清单 — 仅包含安装信息，不含源文件",
    repositories: Array.from(repoGroups.values()).map(g => ({
      url: g.url,
      skills: g.skills,
      targets: Array.from(g.targets)
    })),
    unmanaged: unmanaged
  };

  return JSON.stringify(config, null, 2);
}

// ========== 导入技能配置 ==========
async function importSkillsConfig(configJson, onProgress) {
  let config;
  try {
    config = JSON.parse(configJson);
  } catch (e) {
    throw new Error("配置文件格式无效：不是合法的 JSON");
  }
  if (!config.version || !config.repositories) {
    throw new Error("配置文件格式无效：缺少 version 或 repositories 字段");
  }

  const results = { success: [], failed: [], skipped: [] };
  const total = config.repositories.length;

  const CONCURRENCY = 2;
  for (let i = 0; i < total; i += CONCURRENCY) {
    const chunk = config.repositories.slice(i, i + CONCURRENCY);
    await Promise.all(chunk.map(async (repo) => {
      if (onProgress) onProgress({ type: 'batch', text: `[导入] 正在处理仓库: ${repo.url}\n` });

      try {
        const previewData = await previewSkills(repo.url, onProgress);
        const availableNames = previewData.skills.map(s => s.name);
        // 只安装配置中指定的 AND 仓库中实际存在的
        const toInstall = repo.skills.filter(name => availableNames.includes(name));
        const skippedNames = repo.skills.filter(name => !availableNames.includes(name));

        if (toInstall.length > 0) {
          const targets = repo.targets || ['antigravity'];
          await installFromPreview(previewData, toInstall, targets, repo.url, onProgress);
          results.success.push(...toInstall.map(n => ({ name: n, repo: repo.url })));
        }
        if (skippedNames.length > 0) {
          results.skipped.push(...skippedNames.map(n => ({ name: n, repo: repo.url, reason: '仓库中不存在' })));
        }

        cancelPreview(previewData.tempDir);
      } catch (err) {
        results.failed.push({ repo: repo.url, error: err.message });
        if (onProgress) onProgress({ type: 'batch', text: `[导入] ✗ ${repo.url} 失败: ${err.message}\n` });
      }
    }));
  }

  if (config.unmanaged && config.unmanaged.length > 0) {
    results.skipped.push(...config.unmanaged.map(s => ({ name: s.name, reason: '本地/未托管，需手动处理' })));
  }

  return results;
}

// 保存文件对话框辅助
function saveFileDialog(content, targetPath) {
  const os = require('os');
  const home = os.homedir();
  let filePath = targetPath;

  // 如果不是绝对路径，则当作文件名并拼接到 Desktop
  if (!path.isAbsolute(targetPath)) {
    const safeName = path.basename(targetPath);
    filePath = path.join(home, 'Desktop', safeName);
    if (!fs.existsSync(path.dirname(filePath))) {
      filePath = path.join(home, safeName);
    }
    if (!fs.existsSync(path.dirname(filePath))) {
      filePath = path.join(SKILLS_DIR, safeName);
    }
  }

  // 确保父目录存在
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(filePath, content, 'utf-8');

  // 保存后自动打开所在文件夹并选中
  try {
    const { spawn } = require('child_process');
    const platform = process.platform;
    const absPath = path.resolve(filePath);

    if (platform === 'win32') {
      const winPath = absPath.replace(/\//g, '\\');
      spawn('explorer', ['/select,', winPath], { detached: true, stdio: 'ignore' }).unref();
    } else if (platform === 'darwin') {
      spawn('open', ['-R', absPath], { detached: true, stdio: 'ignore' }).unref();
    } else {
      // Linux 下通常只能打开目录
      spawn('xdg-open', [path.dirname(absPath)], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) {
    console.error('Failed to open file manager:', e);
  }

  return filePath;
}

// 选择保存路径
function selectSavePath() {
  const host = window.ztools || window.utools;
  if (!host?.showSaveDialog) throw new Error('当前宿主不支持保存对话框，请在新版 ZTools 中打开插件');
  return host.showSaveDialog({
    title: '选择导出位置',
    defaultPath: 'skillstack-backup.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
}

async function verifyWritableDestination(baseDir, safeName) {
  const contains = (a, b) => {
    const relative = path.relative(a, b);
    return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  };
  // Resolve the nearest existing ancestor, so a missing base inside a linked root is checked too.
  async function resolveFuture(value) {
    try { return await fs.promises.realpath(value); }
    catch (error) {
      const parent = path.dirname(value);
      if (error.code !== 'ENOENT' || parent === value) throw error;
      return path.join(await resolveFuture(parent), path.basename(value));
    }
  }
  const requested = path.join(baseDir, safeName);
  const destination = path.join(await resolveFuture(baseDir), safeName);
  if (isBackupStoragePath(requested) || isBackupStoragePath(destination)) throw new Error('不能将 Skill 安装或分发到备份目录。');
  for (const root of managedRoots()) {
    const realRoot = scanIdentity(root);
    if ([root, realRoot].some(value => [requested, destination].some(target => contains(target, value)))) {
      throw new Error('安装或分发不能覆盖扫描根目录，也不能覆盖包含扫描根目录的文件夹。');
    }
  }
  return destination;
}

// ========== 分发技能到其他 Agent ==========
async function distributeSkill(skillId, targetAgents) {
  const matches = (await getFreshSkills()).filter(item => item.id === skillId);
  if (matches.length > 1) throw new Error('存在重复的 Skill 登记编号，未执行分发。');
  const [skill] = matches;
  if (!skill) throw new Error("找不到该技能记录");
  const source = await identifyTarget(skill, managedRoots, { allowRedirect: true });
  for (const agent of targetAgents) {
    const config = allAgentConfigs().find(item => item.id === agent);
    if (!config) throw new Error('未知目录不能作为分发目标');
    const baseDir = getPathForAgent(agent);

    // 安全过滤：防止路径穿越
    const safeName = path.basename(skill.name);
    if (!safeName || safeName !== skill.name || safeName === "." || safeName === "..") throw new Error('Skill 名称无效，未执行分发。');
    const expectedDestination = await verifyWritableDestination(baseDir, safeName);
    const finalDir = path.join(baseDir, safeName);
    if (path.relative(expectedDestination, source.real) === '') continue;
    const registry = readWritableRegistry();
    const index = registry.findIndex(r => path.relative(r.localPath, finalDir) === '');
    const previous = registry[index];
    const entry = { id: previous?.id ?? `${skill.name}_${agent}_${Date.now()}`, name: skill.name, description: skill.description,
      localPath: finalDir, agent, sourceUrl: skill.sourceUrl, sourcePath: skill.sourcePath, gitSource: skill.gitSource,
      release: skill.release || null, localImport: skill.localImport, contentHash: skill.contentHash,
      associationPending: skill.associationPending, installedAt: skill.installedAt, updatedAt: new Date().toISOString() };
    const installed = await require('./install.cjs').installFolderAsync(skill.localPath, baseDir, safeName, {
      expectedDestination,
      beforeSwap: async () => {
        const current = await identifyTarget(skill, managedRoots, { allowRedirect: true });
        if (path.relative(current.real, source.real) || current.dev !== source.dev || current.ino !== source.ino ||
          pathKey(getPathForAgent(agent)) !== pathKey(baseDir) ||
          path.relative(await verifyWritableDestination(baseDir, safeName), expectedDestination)) throw new Error('Skill 来源或分发目标已变化，未替换。');
      },
      commit: () => {
        if (index >= 0) registry[index] = entry; else registry.push(entry);
        saveUpdateRegistry(registry);
      }
    });
    await reportBackup(installed, previous?.contentHash);
  }
  CACHED_SKILLS = null; // 废弃缓存
  return true;
}

function getSupportedAgents() {
  const presets = scanRoots.getPresets();
  const extras = extraScanConfigs(presets);
  const global = extras.find(agent => agent.id === globalSkillsId);
  const globalIdentity = global && scanIdentity(global.path);
  // Keep the shared directory under its canonical label when a preset aliases it.
  const remaining = extras.filter(agent => agent.id !== globalSkillsId &&
    !(global && scanIdentity(agent.path) === globalIdentity));
  return [...(global ? [global] : []), ...AGENT_CONFIGS, ...remaining].map(agent => {
    const base = discoveryBase(agent);
    const preset = presets.find(root => root.id === agent.id && pathKey(root.path) === pathKey(base));
    const absolutePaths = [base];
    try { const real = fs.realpathSync(base); if (!absolutePaths.includes(real)) absolutePaths.push(real); } catch {}
    return { ...agent, name: preset ? preset.name : agent.name, absolutePaths };
  });
}

const associations = require('./association.cjs').createAssociations({
  getSkills: getFreshSkills,
  previewRepo: (repo, onProgress) => runDirectoryJob('验证 GitHub Skill 目录', (signal, progress) => directoryClient.list(repo, {
    signal, onProgress: progress
  }), onProgress, !!onProgress),
  checkWritable: skill => identifyTarget(skill, managedRoots, { allowRedirect: true }),
  confirmRedirect: details => window.skillStackFeedback?.confirmRedirect({ ...details, sourceOnly: true }),
  loadRegistry: readWritableRegistry,
  saveRegistry: saveUpdateRegistry,
  invalidate: () => { CACHED_SKILLS = null; },
  cleanup: async dir => { try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); } catch {} }
});
// 挂载
async function chooseImportPath(options) {
  const host = window.ztools || window.utools;
  if (!host?.showOpenDialog) throw new Error('当前宿主不支持文件选择，请在 ZTools 中打开插件');
  const result = await host.showOpenDialog(options);
  return Array.isArray(result) ? result[0] : result?.filePaths?.[0];
}
window.preloadAPI = {
  pluginMetadata: Object.freeze({ title, author, version }),
  listScanRoots: () => {
    return [...scanRoots.getPresets().map(root => ({ ...root, preset: true })),
      ...scanRoots.listSync().map(root => ({ ...root, preset: false }))];
  },
  listScanRootPresets: () => scanRoots.getSuggestions(registeredScanPaths()),
  // A custom read-only root can deliberately protect a built-in writable path.
  addScanRoot: async value => { const result = await scanRoots.add(value); CACHED_SKILLS = null; return result; },
  removeScanRoot: async id => {
    const removed = await scanRoots.remove(id);
    CACHED_SKILLS = null;
    return removed;
  },
  chooseScanRoot: () => chooseImportPath({ title: '选择 AI 工具的 Skill 目录', properties: ['openDirectory'] }),
  previewAssociation: (skillPath, repo, onProgress) => associations.preview(skillPath, repo, onProgress),
  commitAssociation: (token, selectedPath) => serializeMutation(() => associations.commit(token, selectedPath)),
  unlinkAssociation: skillPath => serializeMutation(() => associations.unlink(skillPath)),
  listSkillReleaseOptions,
  previewSkillRelease,
  applySkillRelease,
  cancelSkillRelease,
  getUndoInfo: id => recovery.getUndoInfo(id),
  undoSkillUpdate: id => serializeMutation(() => recovery.undo(id)),
  getCodexPath: () => path.join(process.env.CODEX_HOME || path.join(require('os').homedir(), '.codex'), 'skills'),
  chooseImportTarget: () => chooseImportPath({ title: '选择安装目标目录', properties: ['openDirectory', 'createDirectory'] }),
  chooseLocalImport: async (kind) => {
    if (!['zip', 'folder'].includes(kind)) throw new Error('不支持的导入类型');
    const selected = await chooseImportPath(kind === 'zip' ? { title: '选择 Skill ZIP', properties: ['openFile'], filters: [{ name: 'Skill ZIP', extensions: ['zip'] }] } : { title: '选择 Skill 文件夹', properties: ['openDirectory'] });
    if (!selected) return null;
    const importer = require('./local-import.cjs');
    return kind === 'zip' ? importer.previewZip(selected) : importer.previewFolder(selected);
  },
  readSkillDocs: async (skillPath) => {
    const skills = await getSkillsList();
    const normalize = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
    const skill = skills.find(s => normalize(s.localPath) === normalize(skillPath));
    if (!skill) throw new Error('此目录不在当前 Skill 库中，请刷新列表后重试');
    return require('./docs.cjs').readDocs(skill.localPath);
  },
  resolveReleaseChoice,
  discardDirectoryCatalog,
  estimateInstallFromPreview,
  cancelDownloads: () => {
    resolveReleaseChoice({ type: 'cancel' });
    const jobs = [...directoryJobs];
    for (const job of jobs) job.controller.abort();
    return Promise.all([downloader.cancelAll(), releaseClient.cancelAll(), Promise.allSettled(jobs.map(job => job.done))]);
  },
  getSkillsList, getSupportedAgents, previewSkills, cancelPreview,
  installFromPreview: (...args) => serializeMutation(() => installFromPreview(...args)),
  installConfirmedPreview: (preview, names, targets, repo, plan, progress) => serializeMutation(() => installSelected(preview, names, targets, repo, progress, false, plan)),
  distributeSkill: (...args) => serializeMutation(() => distributeSkill(...args)),
  openLocalPath, openUrl, selectSavePath,
  uninstallSkill: id => serializeMutation(() => uninstallSkill(id)),
  updateSkill: (...args) => serializeMutation(() => updateSkill(...args)),
  batchUpdateSkills: (...args) => serializeMutation(() => batchUpdateSkills(...args)),
  batchDeleteSkills: ids => serializeMutation(() => batchDeleteSkills(ids)),
  exportSkillsConfig, importSkillsConfig: (...args) => serializeMutation(() => importSkillsConfig(...args)), saveFileDialog, migrateLegacyData,
  refreshRegistry: async () => {
    CACHED_SKILLS = null;
    ensureRegistry();
    return await getSkillsList();
  }
};
