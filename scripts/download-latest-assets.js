#!/usr/bin/env node
import * as asar from '@electron/asar';
import extractZip from 'extract-zip';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import timers from 'node:timers/promises';
import { execSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  constants as zlibConstants,
  createBrotliCompress,
  createBrotliDecompress,
} from 'node:zlib';

const DIST_DIR = 'dist';
const PLUGINS_JSON_FILE_NAME = 'plugins.json';
const LEGACY_ZPX_PLUGINS_JSON_FILE_NAME = 'plugins-zpx.json';
const PUBLIC_ASSET_BASE_URL = 'https://ztools.zosen.link';
const ZTOOLS_SERVER_URL = process.env.ZTOOLS_SERVER_URL || 'https://z.zosen.link';
const ZTOOLS_SERVER_TOKEN = process.env.ZTOOLS_SERVER_TOKEN || '';
const BASE64_IMAGE_OUTPUT_DIR = join(DIST_DIR, 'images', 'logo');
const BASE64_IMAGE_PUBLIC_PATH = 'images/logo';
const DOWNLOAD_MAX_ATTEMPTS = 5;
const DOWNLOAD_RETRY_DELAY_MS = 2000;
const DEFAULT_DOWNLOAD_CONCURRENCY = 8;
const DEFAULT_CONVERT_CONCURRENCY = 6;
const DEFAULT_UV_THREADPOOL_SIZE = 8;
const DOWNLOAD_CONCURRENCY = parseConcurrency(process.env.DOWNLOAD_CONCURRENCY, DEFAULT_DOWNLOAD_CONCURRENCY);
const CONVERT_CONCURRENCY = parseConcurrency(process.env.CONVERT_CONCURRENCY, DEFAULT_CONVERT_CONCURRENCY);
const UV_THREADPOOL_SIZE = parseConcurrency(process.env.UV_THREADPOOL_SIZE, DEFAULT_UV_THREADPOOL_SIZE);
const MIB = 1024 * 1024;
// 2026-12-12 22:56 EdgeOne 构建中，1–4 MiB 且转换超过 1 秒的插件耗时（毫秒）。
const CONVERSION_BASELINE = new Map(Object.entries(
  JSON.parse(readFileSync(new URL('./zip-conversion-baseline.json', import.meta.url), 'utf8')),
));
const GITHUB_RELEASE_ASSET_URL_PATTERN = /^https:\/\/github\.com\/ZToolsCenter\/ZTools-plugins\/releases\/download\/[^/]+\/([^/?#]+)([?#].*)?$/;
const BASE64_IMAGE_DATA_URL_PATTERN = /^data:(image\/[a-z0-9.+-]+(?:;[^,]*)*);base64,([\s\S]+)$/i;
const RELEASE_METADATA_FILES = ['plugins.json'];

function printUsage() {
  console.log(`
用法:
  npm run download:latest-assets
  node scripts/download-latest-assets.js

说明:
  获取当前 GitHub 仓库最新 release 的元数据，并按 plugins.json 增量整理 dist 目录。
  未变更插件只下载上一版 EdgeOne 的 ZIP；所有 ZIP 在本地生成 ZPX，logo 从 main manifest 的 base64 生成 PNG。
  会将 JSON 中的 base64 图片转换为图片文件放入 dist/images/logo，
  并替换为 EdgeOne 静态访问地址。
  首批同时下载大包和历史转换较慢的中等包，后续按体积降序下载，保留清单原有顺序。
  DOWNLOAD_CONCURRENCY 控制 ZIP 下载并发数，默认 ${DEFAULT_DOWNLOAD_CONCURRENCY}。
  CONVERT_CONCURRENCY 控制 ZPX 转换并发数，默认 ${DEFAULT_CONVERT_CONCURRENCY}。
  UV_THREADPOOL_SIZE 控制构建进程的 libuv 线程数，默认 ${DEFAULT_UV_THREADPOOL_SIZE}。
  如果存在 ZTOOLS_SERVER_TOKEN，会在最后把 dist/plugins.json 同步到 ZTools 平台。
  仓库信息优先读取 GITHUB_REPOSITORY=owner/repo，否则从 git remote origin 解析。
`);
}

function parseConcurrency(value, fallback) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : fallback;
}

// 构建容器的 CPU 时间配额可能小于进程可见的逻辑核数。
export function getLinuxCpuCapacity(cores, read = readFileSync) {
  function readLimit(path) {
    try {
      return read(`/sys/fs/cgroup/${path}`, 'utf8').trim();
    } catch {
      return '';
    }
  }

  let [quota, period] = readLimit('cpu.max').split(/\s+/);
  if (!quota) {
    // 兼容使用 cgroup v1 的构建环境。
    for (const dir of ['cpu', 'cpu,cpuacct']) {
      quota = readLimit(`${dir}/cpu.cfs_quota_us`);
      if (quota) {
        period = readLimit(`${dir}/cpu.cfs_period_us`);
        break;
      }
    }
  }
  const limit = Number(quota) / Number(period);
  return Number.isFinite(limit) && limit > 0 ? Math.min(cores, limit) : cores;
}

function cpuTimeMs() {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

export function formatCpuUsage(cpuMs, elapsedMs, cores) {
  if (elapsedMs <= 0) return '无任务';
  const usedCores = cpuMs / elapsedMs;
  return `${(usedCores / cores * 100).toFixed(1)}%（平均占用 ${usedCores.toFixed(2)} 核）`;
}

function getRepoInfo() {
  const repository = process.env.GITHUB_REPOSITORY || '';

  if (repository) {
    const [owner, repo] = repository.split('/');
    if (owner && repo) {
      return { owner, repo };
    }
  }

  try {
    const remote = execSync('git remote get-url origin', { encoding: 'utf-8' }).trim();
    const match = remote.match(/github\.com[:/](.+?)\/(.+?)(\.git)?$/);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  } catch (error) {
    console.error(`无法获取 git remote 信息: ${error.message}`);
  }

  throw new Error('无法确定 GitHub 仓库信息，请设置 GITHUB_REPOSITORY=owner/repo 或配置 git remote origin');
}

async function removeFileIfExists(filePath) {
  if (!existsSync(filePath)) {
    return;
  }

  try {
    await unlink(filePath);
  } catch (error) {
    console.warn(`删除未完成文件失败: ${filePath} - ${error.message}`);
  }
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ztools-plugins-assets-downloader',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub API 请求失败: ${response.status} ${response.statusText} ${body}`);
  }

  return response.json();
}

async function downloadFile(url, destPath, signal) {
  const response = await fetch(url, {
    signal,
    headers: {
      'User-Agent': 'ztools-plugins-assets-downloader',
    },
  });

  if (!response.ok) {
    throw new Error(`下载失败: ${response.status} ${response.statusText}`);
  }

  if (!response.body) {
    throw new Error('下载失败: 响应内容为空');
  }

  const output = createWriteStream(destPath);
  await pipeline(Readable.fromWeb(response.body), output, { signal });
  return output.bytesWritten;
}

async function downloadFileWithRetry(url, destPath, fileName, { signal, stats } = {}) {
  let lastError;

  for (let attempt = 1; attempt <= DOWNLOAD_MAX_ATTEMPTS; attempt++) {
    try {
      if (attempt > 1) {
        if (stats) stats.retries++;
        console.log(`  重试 ${attempt}/${DOWNLOAD_MAX_ATTEMPTS}: ${fileName}`);
      }

      return await downloadFile(url, destPath, signal);
    } catch (error) {
      lastError = error;
      await removeFileIfExists(destPath);
      signal?.throwIfAborted();

      if (attempt < DOWNLOAD_MAX_ATTEMPTS) {
        console.warn(`  第 ${attempt}/${DOWNLOAD_MAX_ATTEMPTS} 次下载失败: ${fileName} - ${error.message}，${DOWNLOAD_RETRY_DELAY_MS / 1000} 秒后重试...`);
        await timers.setTimeout(DOWNLOAD_RETRY_DELAY_MS, undefined, { signal });
      }
    }
  }

  throw new Error(`${fileName} 下载 ${DOWNLOAD_MAX_ATTEMPTS} 次仍失败: ${lastError.message}`);
}

/**
 * 获取插件条目实际使用的下载地址字段。
 * @param {Record<string, unknown>} plugin 插件市场条目
 * @returns {string | null} 下载地址字段名；未声明时返回 null
 */
function getDownloadUrlKey(plugin) {
  for (const key of ['downloadUrl', 'downloadURL', 'download_url']) {
    if (typeof plugin[key] === 'string' && plugin[key].trim()) {
      return key;
    }
  }

  return null;
}

/**
 * 从下载地址中提取 ZIP 文件名。
 * @param {string} downloadUrl 插件下载地址
 * @returns {string} ZIP 文件名
 */
function getZipFileName(downloadUrl) {
  let fileName;

  try {
    fileName = basename(decodeURIComponent(new URL(downloadUrl).pathname));
  } catch {
    throw new Error(`无效的插件下载地址: ${downloadUrl}`);
  }

  if (!fileName.toLowerCase().endsWith('.zip')) {
    throw new Error(`插件下载地址不是 ZIP: ${downloadUrl}`);
  }

  return fileName;
}

/**
 * 收集 plugins.json 引用的 ZIP 及对应插件条目。
 * @param {unknown} pluginsJson 插件市场清单
 * @returns {Map<string, Array<Record<string, unknown>>>} ZIP 文件名到插件条目的映射
 */
export function collectReferencedZipAssets(pluginsJson) {
  const referencedAssets = new Map();

  for (const plugin of extractPluginsList(pluginsJson)) {
    const downloadUrlKey = getDownloadUrlKey(plugin);
    if (!downloadUrlKey) {
      throw new Error(`插件 ${normalizeString(plugin.name) || '<unknown>'} 缺少下载地址`);
    }

    const fileName = getZipFileName(plugin[downloadUrlKey]);
    const references = referencedAssets.get(fileName) || [];
    references.push(plugin);
    referencedAssets.set(fileName, references);
  }

  return referencedAssets;
}

function normalizePluginName(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function getAssetPathFromUrl(url) {
  try {
    const pathname = new URL(url).pathname.replace(/^\/+/, '');
    if (!pathname || pathname.includes('..')) {
      return null;
    }
    return pathname;
  } catch {
    return null;
  }
}

function getPreviousAssetUrl(plugin, key) {
  return typeof plugin?.[key] === 'string' && plugin[key].trim()
    ? plugin[key].trim()
    : null;
}

function validateManifestLogo(plugin) {
  const logo = plugin?.logo;
  if (logo === undefined || logo === null || !String(logo).trim()) {
    return;
  }

  if (!BASE64_IMAGE_DATA_URL_PATTERN.test(String(logo))) {
    throw new Error(`插件 ${normalizeString(plugin.name) || '<unknown>'} 的 logo 不是 Base64 图片，无法执行 ZIP-only 资产构建`);
  }
}

/**
 * 根据 main manifest 和上一版 EdgeOne manifest 规划资产来源。
 * 缺少 sourceDownloadUrl 的旧 manifest 会进入迁移模式，确保不会误复用旧资产。
 */
export function buildAssetPlan(currentPluginsJson, previousPluginsJson) {
  const currentPlugins = extractPluginsList(currentPluginsJson);
  const previousPlugins = previousPluginsJson ? extractPluginsList(previousPluginsJson) : [];
  const previousByName = new Map(previousPlugins.map(plugin => [normalizePluginName(plugin.name), plugin]));
  const changedPlugins = [];
  const reusedPlugins = [];
  const entries = [];

  for (const plugin of currentPlugins) {
    validateManifestLogo(plugin);
    const downloadUrlKey = getDownloadUrlKey(plugin);
    if (!downloadUrlKey) {
      throw new Error(`插件 ${normalizeString(plugin.name) || '<unknown>'} 缺少下载地址`);
    }

    const sourceDownloadUrl = plugin[downloadUrlKey].trim();
    const zipFileName = getZipFileName(sourceDownloadUrl);
    const zpxFileName = zipFileName.replace(/\.zip$/i, '.zpx');
    const previous = previousByName.get(normalizePluginName(plugin.name));
    const previousSource = getPreviousAssetUrl(previous, 'sourceDownloadUrl');
    const previousZipUrl = getPreviousAssetUrl(previous, 'downloadUrl');
    let previousZipFileName = null;
    try {
      previousZipFileName = previousSource ? getZipFileName(previousSource) : null;
    } catch {
      previousZipFileName = null;
    }
    const sameSource = Boolean(
      previous
      && previousSource
      && previousSource === sourceDownloadUrl
      && normalizeString(previous.version) === normalizeString(plugin.version)
      && previousZipFileName === zipFileName,
    );

    const entry = {
      ...plugin,
      sourceDownloadUrl,
      downloadUrl: `${PUBLIC_ASSET_BASE_URL}/${zipFileName}`,
      zpxDownloadUrl: `${PUBLIC_ASSET_BASE_URL}/${zpxFileName}`,
    };

    if (sameSource && previousZipUrl) {
      reusedPlugins.push({ current: plugin, previous, entry, zipFileName, zpxFileName });
    } else {
      changedPlugins.push({ current: plugin, previous, entry, zipFileName, zpxFileName });
    }

    entries.push(entry);
  }

  return { entries, changedPlugins, reusedPlugins };
}

/**
 * 读取并校验插件目录根部的 plugin.json。
 * @param {string} sourceDir 插件目录
 * @returns {Promise<Record<string, unknown>>} 解析后的插件配置
 */
async function readPluginConfig(sourceDir) {
  const pluginJsonPath = join(sourceDir, 'plugin.json');
  if (!existsSync(pluginJsonPath)) {
    throw new Error('ZIP 根目录缺少 plugin.json');
  }

  const pluginConfig = JSON.parse(await readFile(pluginJsonPath, 'utf-8'));
  if (!pluginConfig || typeof pluginConfig !== 'object' || Array.isArray(pluginConfig)) {
    throw new Error('plugin.json 必须是对象');
  }

  return pluginConfig;
}

/**
 * 校验包内插件身份与市场条目一致。
 * @param {Record<string, unknown>} pluginConfig 包内 plugin.json
 * @param {Array<Record<string, unknown>>} references 引用该包的市场条目
 * @param {string} packageName 用于错误信息的包名
 * @returns {void}
 */
function validatePluginIdentity(pluginConfig, references, packageName) {
  const actualName = normalizeString(pluginConfig.name);
  const actualVersion = normalizeString(pluginConfig.version);

  for (const plugin of references) {
    const expectedName = normalizeString(plugin.name);
    const expectedVersion = normalizeString(plugin.version);

    if (expectedName && actualName !== expectedName) {
      throw new Error(`${packageName} 的插件名不一致: ${actualName} !== ${expectedName}`);
    }
    if (expectedVersion && actualVersion !== expectedVersion) {
      throw new Error(`${packageName} 的插件版本不一致: ${actualVersion} !== ${expectedVersion}`);
    }
  }
}

/**
 * 验证 ZPX 可以解压为 ASAR，并读取根部 plugin.json。
 * @param {string} zpxPath 待验证的 ZPX 路径
 * @param {string} workDir 验证临时目录
 * @param {Array<Record<string, unknown>>} references 引用该包的市场条目
 * @returns {Promise<Record<string, unknown>>} ZPX 内的插件配置
 */
async function validateZpx(zpxPath, workDir, references) {
  const validationAsarPath = join(workDir, 'validation.asar');

  // 实际执行 Brotli 解压，避免只生成了扩展名正确但内容损坏的文件。
  await pipeline(
    createReadStream(zpxPath),
    createBrotliDecompress(),
    createWriteStream(validationAsarPath),
  );

  try {
    const files = asar.listPackage(validationAsarPath);
    if (!files.some(file => file.replace(/^\/+/, '') === 'plugin.json')) {
      throw new Error(`${basename(zpxPath)} 内缺少 plugin.json`);
    }

    const pluginConfig = JSON.parse(asar.extractFile(validationAsarPath, 'plugin.json').toString('utf-8'));
    validatePluginIdentity(pluginConfig, references, basename(zpxPath));
    return pluginConfig;
  } finally {
    asar.uncache(validationAsarPath);
  }
}

/**
 * 将插件目录打包为 Brotli 压缩的 ZPX。
 * @param {string} sourceDir 插件源目录
 * @param {string} outputPath ZPX 输出路径
 * @param {Array<Record<string, unknown>>} references 引用该包的市场条目
 * @returns {Promise<{fileName: string, size: number, pluginConfig: Record<string, unknown>}>} ZPX 产物信息
 */
export async function packDirectoryAsZpx(sourceDir, outputPath, references = []) {
  const resolvedOutputPath = resolve(outputPath);
  const workDir = await mkdtemp(join(tmpdir(), 'ztools-zpx-'));
  const temporaryAsarPath = join(workDir, 'plugin.asar');
  const temporaryZpxPath = join(
    dirname(resolvedOutputPath),
    `.${basename(resolvedOutputPath)}.${process.pid}-${Date.now()}.tmp`,
  );

  await mkdir(dirname(resolvedOutputPath), { recursive: true });
  await removeFileIfExists(temporaryZpxPath);

  try {
    const pluginConfig = await readPluginConfig(sourceDir);
    validatePluginIdentity(pluginConfig, references, basename(outputPath));

    // ZPX 固定为“标准 ASAR + Brotli”，unpack 在客户端安装阶段处理。
    const asarOutput = await asar.createPackage(sourceDir, temporaryAsarPath);
    // createPackage 在调用 end() 后就返回，等写入完成再读取，避免压缩到截断的 ASAR。
    await finished(asarOutput);
    await pipeline(
      createReadStream(temporaryAsarPath),
      createBrotliCompress({
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
      }),
      createWriteStream(temporaryZpxPath),
    );

    await validateZpx(temporaryZpxPath, workDir, references);

    // 只在完整验证后替换正式产物，避免部署不完整的 ZPX。
    await removeFileIfExists(resolvedOutputPath);
    await rename(temporaryZpxPath, resolvedOutputPath);
    const outputStats = await stat(resolvedOutputPath);
    return {
      fileName: basename(resolvedOutputPath),
      size: outputStats.size,
      pluginConfig,
    };
  } finally {
    await removeFileIfExists(temporaryZpxPath);
    await rm(workDir, { recursive: true, force: true });
  }
}

async function convertZipAsset(zipFileName, references, distDir) {
  const zipPath = join(distDir, zipFileName);
  if (!existsSync(zipPath)) {
    throw new Error(`plugins.json 引用的 ZIP 不存在: ${zipFileName}`);
  }

  const extractedDir = await mkdtemp(join(tmpdir(), 'ztools-zip-'));
  const zpxFileName = zipFileName.replace(/\.zip$/i, '.zpx');
  const zpxPath = join(distDir, zpxFileName);

  try {
    console.log(`转换: ${zipFileName} → ${zpxFileName}`);
    await extractZip(zipPath, { dir: resolve(extractedDir) });
    const result = await packDirectoryAsZpx(extractedDir, zpxPath, references);
    console.log(`✓ 转换完成: ${zpxFileName} (${(result.size / 1024).toFixed(2)} KB)`);
    return result;
  } catch (error) {
    await removeFileIfExists(zpxPath);
    throw new Error(`${zipFileName} 转换失败: ${error.message}`);
  } finally {
    await rm(extractedDir, { recursive: true, force: true });
  }
}

// 保留从已有 ZIP 目录独立转换的入口。
export async function convertReferencedZipAssets(pluginsJson, distDir = DIST_DIR) {
  const convertedAssets = new Map();
  for (const [zipFileName, references] of collectReferencedZipAssets(pluginsJson)) {
    convertedAssets.set(zipFileName, await convertZipAsset(zipFileName, references, distDir));
  }
  return convertedAssets;
}

/**
 * 在插件清单中补充 ZPX 下载地址。
 * @param {unknown} pluginsJson 已更新为 CDN 地址的插件清单
 * @param {Map<string, {fileName: string, size: number}>} convertedAssets ZIP 到 ZPX 产物的映射
 * @returns {unknown} 同时包含 ZIP 和 ZPX 下载地址的新清单
 */
export function addZpxDownloadUrls(pluginsJson, convertedAssets) {
  const updatedPluginsJson = structuredClone(pluginsJson);

  for (const plugin of extractPluginsList(updatedPluginsJson)) {
    const downloadUrlKey = getDownloadUrlKey(plugin);
    if (!downloadUrlKey) {
      throw new Error(`插件 ${normalizeString(plugin.name) || '<unknown>'} 缺少下载地址`);
    }

    const zipFileName = getZipFileName(plugin[downloadUrlKey]);
    const convertedAsset = convertedAssets.get(zipFileName);
    if (!convertedAsset) {
      throw new Error(`插件 ${normalizeString(plugin.name) || '<unknown>'} 缺少 ZPX 产物`);
    }

    // 保留 ZIP 地址和大小语义，只增加新版客户端使用的 ZPX 地址。
    plugin.zpxDownloadUrl = `${PUBLIC_ASSET_BASE_URL}/${convertedAsset.fileName}`;
  }

  return updatedPluginsJson;
}

function rewriteReleaseAssetUrls(value) {
  if (typeof value === 'string') {
    const match = value.match(GITHUB_RELEASE_ASSET_URL_PATTERN);
    if (!match) {
      return {
        value,
        changedCount: 0,
      };
    }

    return {
      value: `${PUBLIC_ASSET_BASE_URL}/${match[1]}`,
      changedCount: 1,
    };
  }

  if (Array.isArray(value)) {
    let changedCount = 0;
    const nextValue = value.map((item) => {
      const result = rewriteReleaseAssetUrls(item);
      changedCount += result.changedCount;
      return result.value;
    });

    return {
      value: nextValue,
      changedCount,
    };
  }

  if (value && typeof value === 'object') {
    let changedCount = 0;
    const nextValue = {};

    for (const [key, item] of Object.entries(value)) {
      const result = rewriteReleaseAssetUrls(item);
      changedCount += result.changedCount;
      nextValue[key] = result.value;
    }

    return {
      value: nextValue,
      changedCount,
    };
  }

  return {
    value,
    changedCount: 0,
  };
}

function getImageExtension(contentType) {
  const mimeType = contentType.toLowerCase().split(';')[0];
  const subtype = mimeType.slice('image/'.length);

  if (subtype === 'jpeg' || subtype === 'pjpeg') return 'jpg';
  if (subtype === 'svg+xml') return 'svg';
  if (subtype === 'x-icon' || subtype === 'vnd.microsoft.icon') return 'ico';

  const normalizedSubtype = subtype
    .replace(/\+xml$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return normalizedSubtype || 'img';
}

function getPublicAssetUrl(relativePath) {
  return `${PUBLIC_ASSET_BASE_URL}/${relativePath}`;
}

function sanitizeFileNamePart(value) {
  return String(value)
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function getPluginNameFileNamePart(value) {
  return String(value).trim();
}

function getPluginImageContext(value, parentContext) {
  const nextContext = { ...parentContext };

  if (typeof value.name === 'string' && value.name.trim()) {
    nextContext.name = value.name;
  }

  if (value.version !== undefined && value.version !== null && String(value.version).trim()) {
    nextContext.version = String(value.version);
  }

  return nextContext;
}

function getImageFileName(imageBuffer, extension, imageContext) {
  const hash = createHash('sha256').update(imageBuffer).digest('hex');
  const pluginName = imageContext.name ? getPluginNameFileNamePart(imageContext.name) : '';
  const pluginVersion = imageContext.version ? sanitizeFileNamePart(imageContext.version) : '';

  if (pluginName && pluginVersion) {
    return {
      fileName: `${pluginName}-${pluginVersion}.${extension}`,
      hash,
    };
  }

  return {
    fileName: `image-${hash.slice(0, 16)}.${extension}`,
    hash,
  };
}

async function writeBase64ImageFile(dataUrl, convertedImages, imageContext) {
  const match = dataUrl.match(BASE64_IMAGE_DATA_URL_PATTERN);
  if (!match) {
    return null;
  }

  const [, contentType, base64Payload] = match;
  const imageBuffer = Buffer.from(base64Payload.replace(/\s/g, ''), 'base64');

  if (imageBuffer.length === 0) {
    throw new Error('发现空的 base64 图片内容');
  }

  const extension = getImageExtension(contentType);
  const { fileName, hash } = getImageFileName(imageBuffer, extension, imageContext);
  const relativePath = `${BASE64_IMAGE_PUBLIC_PATH}/${fileName}`;

  const convertedImage = convertedImages.get(fileName);
  if (convertedImage) {
    if (convertedImage.hash !== hash) {
      throw new Error(`图片文件名冲突: ${fileName}`);
    }

    return convertedImage.url;
  }

  if (!convertedImages.has(fileName)) {
    await mkdir(BASE64_IMAGE_OUTPUT_DIR, { recursive: true });
    await writeFile(join(BASE64_IMAGE_OUTPUT_DIR, fileName), imageBuffer);
    convertedImages.set(fileName, {
      hash,
      url: getPublicAssetUrl(relativePath),
    });
  }

  return convertedImages.get(fileName).url;
}

async function rewriteBase64ImageUrls(value, convertedImages, imageContext = {}) {
  if (typeof value === 'string') {
    const imageUrl = await writeBase64ImageFile(value, convertedImages, imageContext);
    return {
      value: imageUrl || value,
      changedCount: imageUrl ? 1 : 0,
    };
  }

  if (Array.isArray(value)) {
    let changedCount = 0;
    const nextValue = [];

    for (const item of value) {
      const result = await rewriteBase64ImageUrls(item, convertedImages, imageContext);
      changedCount += result.changedCount;
      nextValue.push(result.value);
    }

    return {
      value: nextValue,
      changedCount,
    };
  }

  if (value && typeof value === 'object') {
    let changedCount = 0;
    const nextValue = {};
    const nextContext = getPluginImageContext(value, imageContext);

    for (const [key, item] of Object.entries(value)) {
      const result = await rewriteBase64ImageUrls(item, convertedImages, nextContext);
      changedCount += result.changedCount;
      nextValue[key] = result.value;
    }

    return {
      value: nextValue,
      changedCount,
    };
  }

  return {
    value,
    changedCount: 0,
  };
}

/**
 * 读取 dist 中的插件市场清单。
 * @param {string} distDir Release 资产目录
 * @returns {Promise<unknown>} 解析后的 plugins.json
 */
async function readPluginsJson(distDir = DIST_DIR) {
  const pluginsJsonPath = join(distDir, PLUGINS_JSON_FILE_NAME);

  if (!existsSync(pluginsJsonPath)) {
    throw new Error(`未找到 ${pluginsJsonPath}`);
  }

  return JSON.parse(await readFile(pluginsJsonPath, 'utf-8'));
}

async function fetchPreviousEdgeManifest() {
  const manifestUrl = `${PUBLIC_ASSET_BASE_URL}/${PLUGINS_JSON_FILE_NAME}?cacheBust=${Date.now()}`;
  const response = await fetch(manifestUrl, {
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
      'User-Agent': 'ztools-plugins-assets-downloader',
    },
  });

  if (response.status === 404) {
    console.warn('EdgeOne 尚无历史 plugins.json，将执行首次全量迁移');
    return null;
  }

  if (!response.ok) {
    throw new Error(`读取 EdgeOne 历史 plugins.json 失败: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

async function downloadReleaseMetadata(latestRelease) {
  const assetsByName = new Map(latestRelease.assets.map(asset => [asset.name, asset]));
  const missing = [];

  for (const fileName of RELEASE_METADATA_FILES) {
    const asset = assetsByName.get(fileName);
    if (!asset) {
      missing.push(fileName);
      continue;
    }

    const destPath = join(DIST_DIR, fileName);
    console.log(`下载元数据: ${fileName}`);
    await downloadFileWithRetry(asset.browser_download_url, destPath, fileName);
  }

  if (missing.length > 0) {
    throw new Error(`最新 release 缺少必要元数据: ${missing.join(', ')}`);
  }
}

export function resolvePlannedAssetPath(url, fallbackFileName, preserveUrlPath = true) {
  return preserveUrlPath
    ? (getAssetPathFromUrl(url) || fallbackFileName)
    : fallbackFileName;
}

/**
 * 以固定并发数执行独立任务，并保持结果与输入顺序一致。
 * 下载任务使用流式写入，限制并发可以提高吞吐，同时避免触发网络限流。
 */
export async function runWithConcurrency(items, task, concurrency = DOWNLOAD_CONCURRENCY) {
  if (items.length === 0) {
    return [];
  }

  const requestedConcurrency = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const limit = Math.max(1, Math.min(items.length, requestedConcurrency));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function consume() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;

      if (index >= items.length) {
        return;
      }

      results[index] = await task(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => consume()));
  return results;
}

// 多个平台条目可能指向同一个包。只调度一次，但转换时仍校验每一条引用。
export function buildZipTasks(plan, downloadConcurrency = DOWNLOAD_CONCURRENCY) {
  const reusedUrls = new Map(plan.reusedPlugins.map(item => [item.zipFileName, item.previous.downloadUrl]));
  const outputs = new Set();
  const tasks = [];
  for (const [zipFileName, references] of collectReferencedZipAssets(plan.entries)) {
    const { sourceDownloadUrl, zpxDownloadUrl } = references[0];
    if (references.some(entry => entry.sourceDownloadUrl !== sourceDownloadUrl)) {
      throw new Error(`同名 ZIP 指向不同的 Release 来源: ${zipFileName}`);
    }
    // 例如 demo.zip 和 demo.ZIP 都会生成 demo.zpx，不能让两个任务并发覆盖。
    if (outputs.has(zpxDownloadUrl)) {
      throw new Error(`多个 ZIP 指向同一 ZPX: ${zpxDownloadUrl}`);
    }
    outputs.add(zpxDownloadUrl);
    tasks.push({
      zipFileName,
      references,
      sourceDownloadUrl,
      previousUrl: reusedUrls.get(zipFileName),
      size: Math.max(...references.map(entry => normalizeSize(entry.size))),
    });
  }
  tasks.sort((a, b) => b.size - a.size);
  if (downloadConcurrency <= 1 || tasks.length <= downloadConcurrency) return tasks;

  // 第一批至少一半的名额留给最大包。中等包先到，转换无需等全部大包下完。
  const largeCount = Math.ceil(downloadConcurrency / 2);
  const remaining = tasks.slice(largeCount);
  const cost = task => CONVERSION_BASELINE.get(task.references[0].name) ?? 0;
  const early = new Set(remaining
    .filter(task => task.size >= MIB && task.size <= 4 * MIB)
    .sort((a, b) => cost(b) - cost(a) || a.size - b.size)
    .slice(0, downloadConcurrency - largeCount));

  // 候选不足时让后续大包补位，未提前的任务保持原来的大小顺序。
  return [...tasks.slice(0, largeCount), ...early, ...remaining.filter(task => !early.has(task))];
}

/**
 * 下载任务只负责把已落盘的 ZIP 交给转换队列，转换耗时不占用下载名额。
 * 队列暂时为空时消费者退出，下次下载完成时按需补充。
 */
export async function runAssetPipeline(tasks, {
  download,
  convert,
  downloadConcurrency = DOWNLOAD_CONCURRENCY,
  convertConcurrency = CONVERT_CONCURRENCY,
}) {
  if (!Number.isSafeInteger(convertConcurrency) || convertConcurrency < 1) {
    throw new RangeError('转换并发数必须是正整数');
  }
  const controller = new AbortController();
  const { signal } = controller;
  const ready = [];
  const workers = [];
  let active = 0;
  let peakQueueSize = 0;
  const startedAt = performance.now();
  let firstConversionAt;
  let conversionMs = 0;
  let busySince;
  let busyMs = 0;
  let busyCpuSince;
  let busyCpuMs = 0;

  async function consumeReady() {
    const now = performance.now();
    firstConversionAt ??= now;
    // CPU 计时覆盖整个进程，只在转换任务数从 0 变为 1 时开始，避免并发重复计数。
    if (active === 0) {
      busySince = now;
      busyCpuSince = cpuTimeMs();
    }
    active++;
    try {
      while (ready.length && !signal.aborted) {
        await convert(ready.shift());
      }
    } catch (error) {
      controller.abort(error);
    } finally {
      const finishedAt = performance.now();
      conversionMs = finishedAt - firstConversionAt;
      active--;
      if (active === 0) {
        busyMs += finishedAt - busySince;
        busyCpuMs += cpuTimeMs() - busyCpuSince;
      }
    }
  }

  await runWithConcurrency(tasks, async task => {
    if (signal.aborted) return;
    try {
      await download(task, signal);
      if (signal.aborted) return;
      ready.push(task);
      if (active < convertConcurrency) workers.push(consumeReady());
      peakQueueSize = Math.max(peakQueueSize, ready.length);
    } catch (error) {
      controller.abort(error);
    }
  }, downloadConcurrency);

  // 只累计下载仍在进行且至少有一个转换任务活跃的时间，排除空队列等待。
  const downloadsFinishedAt = performance.now();
  const overlapMs = busyMs + (active ? downloadsFinishedAt - busySince : 0);
  // 失败也要等已经启动的转换执行完 finally，避免退出时留下临时目录。
  await Promise.all(workers);
  signal.throwIfAborted();

  return {
    downloadMs: tasks.length ? downloadsFinishedAt - startedAt : 0,
    conversionMs,
    conversionActiveMs: busyMs,
    conversionCpuMs: busyCpuMs,
    firstConversionWaitMs: firstConversionAt === undefined ? 0 : firstConversionAt - startedAt,
    conversionTailMs: Math.max(0, (firstConversionAt ?? 0) + conversionMs - downloadsFinishedAt),
    peakQueueSize,
    overlapMs,
  };
}

async function downloadZip(task, distDir, signal, stats) {
  const { zipFileName, previousUrl, sourceDownloadUrl } = task;
  // GitHub Release 的路径包含 tag，ZIP 与 ZPX 都应放在 dist 根目录。
  const destination = join(distDir, zipFileName);
  if (previousUrl) {
    try {
      const bytes = await downloadFileWithRetry(previousUrl, destination, zipFileName, { signal, stats });
      console.log(`✓ 下载复用 ZIP: ${zipFileName}`);
      return bytes;
    } catch (error) {
      signal.throwIfAborted();
      stats.fallbacks++;
      console.warn(`下载复用 ZIP ${zipFileName} 失败，将从 main Release 下载: ${error.message}`);
    }
  }

  console.log(`下载 Release ZIP: ${zipFileName}`);
  return downloadFileWithRetry(sourceDownloadUrl, destination, zipFileName, { signal, stats });
}

export async function downloadAndConvertAssets(plan, distDir = DIST_DIR) {
  const tasks = buildZipTasks(plan);
  const convertedAssets = new Map();
  const stats = { zipBytes: 0, zpxBytes: 0, retries: 0, fallbacks: 0 };
  console.log(`开始处理 ${tasks.length} 个 ZIP，下载并发 ${DOWNLOAD_CONCURRENCY}，转换并发 ${CONVERT_CONCURRENCY}，UV 线程池 ${UV_THREADPOOL_SIZE}`);
  if (tasks.length) {
    console.log(`首批下载: ${tasks.slice(0, DOWNLOAD_CONCURRENCY).map(task => task.zipFileName).join(', ')}`);
  }

  const timing = await runAssetPipeline(tasks, {
    async download(task, signal) {
      const bytes = await downloadZip(task, distDir, signal, stats);
      stats.zipBytes += bytes;
    },
    async convert({ zipFileName, references }) {
      const result = await convertZipAsset(zipFileName, references, distDir);
      convertedAssets.set(zipFileName, result);
      stats.zpxBytes += result.size;
    },
  });

  const reused = tasks.filter(task => task.previousUrl).length - stats.fallbacks;
  console.log(`ZIP 处理完成: ${tasks.length - reused} 个 main Release ZIP，${reused} 个 EdgeOne ZIP`);
  return { convertedAssets, stats: { ...stats, ...timing } };
}

export function validateDistAssets(pluginsJson, distDir = DIST_DIR) {
  for (const plugin of extractPluginsList(pluginsJson)) {
    const downloadUrlKey = getDownloadUrlKey(plugin);
    if (!downloadUrlKey) {
      throw new Error(`插件 ${normalizeString(plugin.name) || '<unknown>'} 缺少 ZIP 下载地址`);
    }

    const zipPath = join(distDir, getAssetPathFromUrl(plugin[downloadUrlKey]) || getZipFileName(plugin[downloadUrlKey]));
    const zpxPath = join(distDir, getAssetPathFromUrl(plugin.zpxDownloadUrl) || getZipFileName(plugin[downloadUrlKey]).replace(/\.zip$/i, '.zpx'));
    if (!existsSync(zipPath)) {
      throw new Error(`最终 dist 缺少插件 ZIP: ${basename(zipPath)}`);
    }
    if (!existsSync(zpxPath)) {
      throw new Error(`最终 dist 缺少插件 ZPX: ${basename(zpxPath)}`);
    }

    if (typeof plugin.logo === 'string' && plugin.logo.startsWith(PUBLIC_ASSET_BASE_URL)) {
      const logoPath = getAssetPathFromUrl(plugin.logo);
      if (!logoPath || !existsSync(join(distDir, logoPath))) {
        throw new Error(`最终 dist 缺少插件 logo: ${plugin.name || '<unknown>'}`);
      }
    }
  }
}

/**
 * 将原清单中的 GitHub Release 地址改为 EdgeOne ZIP 地址。
 * @returns {Promise<void>} 更新完成后结束的 Promise
 */
async function updatePluginsJsonDownloadUrls() {
  const pluginsJsonPath = join(DIST_DIR, PLUGINS_JSON_FILE_NAME);

  if (!existsSync(pluginsJsonPath)) {
    console.warn(`未找到 ${pluginsJsonPath}，跳过下载地址更新`);
    return;
  }

  const pluginsJson = JSON.parse(await readFile(pluginsJsonPath, 'utf-8'));
  const { value: updatedPluginsJson, changedCount } = rewriteReleaseAssetUrls(pluginsJson);

  await writeFile(
    pluginsJsonPath,
    `${JSON.stringify(updatedPluginsJson, null, 2)}\n`,
    'utf-8',
  );

  console.log(`✓ 已更新 plugins.json 中 ${changedCount} 个 GitHub Release 下载地址`);
}

/**
 * 将 ZPX 下载地址写入原插件清单，并删除历史双清单产物。
 * @param {Map<string, {fileName: string, size: number}>} convertedAssets ZIP 到 ZPX 产物的映射
 * @param {string} distDir Release 资产目录
 * @returns {Promise<void>} 原清单更新和历史文件清理完成后结束的 Promise
 */
export async function addZpxDownloadUrlsToPluginsJson(convertedAssets, distDir = DIST_DIR) {
  const pluginsJson = await readPluginsJson(distDir);
  const updatedPluginsJson = addZpxDownloadUrls(pluginsJson, convertedAssets);
  const pluginsJsonPath = join(distDir, PLUGINS_JSON_FILE_NAME);
  const legacyPluginsJsonPath = join(distDir, LEGACY_ZPX_PLUGINS_JSON_FILE_NAME);

  await writeFile(pluginsJsonPath, `${JSON.stringify(updatedPluginsJson, null, 2)}\n`, 'utf-8');
  // 增量构建可能残留旧文件，必须显式清理，确保只发布一份市场清单。
  await removeFileIfExists(legacyPluginsJsonPath);
  console.log(`✓ 已在 ${pluginsJsonPath} 中写入 ZPX 下载地址`);
}

async function getJsonFiles(dir) {
  if (!existsSync(dir)) {
    return [];
  }

  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...await getJsonFiles(entryPath));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith('.json')) {
      files.push(entryPath);
    }
  }

  return files;
}

async function updateBase64ImagesInJsonFiles() {
  const jsonFiles = await getJsonFiles(DIST_DIR);

  if (jsonFiles.length === 0) {
    console.warn(`未找到 ${DIST_DIR} 目录下的 JSON 文件，跳过 base64 图片转换`);
    return;
  }

  const convertedImages = new Map();
  let changedFileCount = 0;
  let changedImageCount = 0;

  for (const jsonFile of jsonFiles) {
    const json = JSON.parse(await readFile(jsonFile, 'utf-8'));
    const { value: updatedJson, changedCount } = await rewriteBase64ImageUrls(json, convertedImages);

    if (changedCount === 0) {
      continue;
    }

    await writeFile(
      jsonFile,
      `${JSON.stringify(updatedJson, null, 2)}\n`,
      'utf-8',
    );

    changedFileCount += 1;
    changedImageCount += changedCount;
  }

  console.log(`✓ 已转换 ${changedImageCount} 个 base64 图片，生成 ${convertedImages.size} 个 EdgeOne 静态图片文件，更新 ${changedFileCount} 个 JSON 文件`);
}

function normalizeString(value) {
  if (value === undefined || value === null) {
    return '';
  }

  return String(value).trim();
}

function normalizeNullableString(value) {
  const normalized = normalizeString(value);
  return normalized || null;
}

function normalizeSize(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) {
    return 0;
  }

  return Math.trunc(size);
}

function extractPluginsList(pluginsJson) {
  if (Array.isArray(pluginsJson)) {
    return pluginsJson;
  }

  if (pluginsJson && Array.isArray(pluginsJson.plugins)) {
    return pluginsJson.plugins;
  }

  throw new Error('plugins.json 格式不正确，期望为插件数组或包含 plugins 数组的对象');
}

/**
 * 将市场插件条目规范为服务端第三方导入结构。
 * @param {Record<string, unknown>} plugin 插件市场条目
 * @returns {Record<string, unknown>} 可发送给服务端的插件数据
 */
export function normalizePluginForServer(plugin) {
  return {
    title: normalizeString(plugin.title),
    description: normalizeString(plugin.description),
    version: normalizeString(plugin.version),
    author: normalizeString(plugin.author),
    logo: normalizeString(plugin.logo),
    name: normalizeString(plugin.name),
    homepage: normalizeNullableString(plugin.homepage),
    platform: normalizePlatform(plugin.platform),
    downloadUrl: normalizeString(plugin.downloadUrl || plugin.downloadURL || plugin.download_url),
    zpxDownloadUrl: normalizeString(plugin.zpxDownloadUrl),
    size: normalizeSize(plugin.size),
  };
}

function normalizePlatform(platform) {
  if (!Array.isArray(platform)) {
    return [];
  }

  return [...new Set(platform.map(normalizeString).filter(Boolean))];
}

function getThirdPartyPluginsEndpoint() {
  return `${ZTOOLS_SERVER_URL.replace(/\/+$/, '')}/api/third-party/plugins`;
}

async function syncPluginsToZToolsServer() {
  if (!ZTOOLS_SERVER_TOKEN) {
    console.warn('未设置 ZTOOLS_SERVER_TOKEN，跳过同步 ZTools 平台插件数据');
    return;
  }

  const pluginsJsonPath = join(DIST_DIR, PLUGINS_JSON_FILE_NAME);
  if (!existsSync(pluginsJsonPath)) {
    console.warn(`未找到 ${pluginsJsonPath}，跳过同步 ZTools 平台插件数据`);
    return;
  }

  const pluginsJson = JSON.parse(await readFile(pluginsJsonPath, 'utf-8'));
  const plugins = extractPluginsList(pluginsJson).map(normalizePluginForServer);
  const endpoint = getThirdPartyPluginsEndpoint();

  console.log(`同步 ${plugins.length} 个插件到 ZTools 平台...`);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ZTOOLS_SERVER_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'ztools-plugins-assets-downloader',
    },
    body: JSON.stringify(plugins),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`同步 ZTools 平台插件数据失败: ${response.status} ${response.statusText} ${body}`);
  }

  const result = await response.json();
  console.log(`✓ 已同步 ZTools 平台插件数据: total=${result.total}, created=${result.created}, updated=${result.updated}`);
}

function printBuildStats(plan, zipCount, stats) {
  const seconds = ms => `${(ms / 1000).toFixed(2)}s`;
  const mib = bytes => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  const parallelism = availableParallelism();
  const cores = process.platform === 'linux' ? getLinuxCpuCapacity(parallelism) : parallelism;
  console.log(`
========== 构建性能统计 ==========
插件总数: ${plan.entries.length}（变更/新增 ${plan.changedPlugins.length}，计划复用 ${plan.reusedPlugins.length}）
去重后 ZIP 数量: ${zipCount}
下载并发: ${DOWNLOAD_CONCURRENCY}，转换并发: ${CONVERT_CONCURRENCY}，UV 线程池: ${UV_THREADPOOL_SIZE}
ZIP 下载总量: ${mib(stats.zipBytes)}，ZPX 产物总量: ${mib(stats.zpxBytes)}
清单准备耗时: ${seconds(stats.prepareMs)}
下载阶段跨度: ${seconds(stats.downloadMs)}
首次转换等待时间: ${seconds(stats.firstConversionWaitMs)}
转换阶段跨度: ${seconds(stats.conversionMs)}（任务活跃 ${seconds(stats.conversionActiveMs)}）
下载完成后转换耗时: ${seconds(stats.conversionTailMs)}，转换队列最大积压: ${stats.peakQueueSize}
下载转换重叠: ${seconds(stats.overlapMs)}
下载及转换总耗时: ${seconds(stats.pipelineMs)}
图标处理耗时: ${seconds(stats.logoMs)}
平台同步耗时: ${ZTOOLS_SERVER_TOKEN ? seconds(stats.syncMs) : '已跳过'}
ZIP 下载重试: ${stats.retries} 次，GitHub 回退: ${stats.fallbacks} 次
可用 CPU（估算）: ${cores} 核
构建进程平均 CPU 利用率: ${formatCpuUsage(stats.totalCpuMs, stats.totalMs, cores)}
转换活跃时进程平均 CPU 利用率（含并行下载）: ${formatCpuUsage(stats.conversionCpuMs, stats.conversionActiveMs, cores)}
进程峰值内存: ${mib(process.resourceUsage().maxRSS * 1024)}
总构建耗时: ${seconds(stats.totalMs)}
==================================`);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    printUsage();
    return;
  }

  const startedAt = performance.now();
  const startedCpuMs = cpuTimeMs();
  const { owner, repo } = getRepoInfo();
  const latestReleaseUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;

  console.log(`仓库: ${owner}/${repo}`);
  console.log('获取最新 release...');

  const latestRelease = await fetchJson(latestReleaseUrl);

  console.log(`找到最新 release: ${latestRelease.tag_name}`);
  console.log(`资产数量: ${latestRelease.assets.length}`);

  // 先读取上一版清单，再清空 dist，避免删除插件或旧版本文件残留到静态部署。
  const previousPluginsJson = await fetchPreviousEdgeManifest();
  await rm(DIST_DIR, { recursive: true, force: true });
  await mkdir(DIST_DIR, { recursive: true });
  await downloadReleaseMetadata(latestRelease);

  const mainPluginsJson = await readPluginsJson();
  const plan = buildAssetPlan(mainPluginsJson, previousPluginsJson);
  console.log(`资产计划: ${plan.changedPlugins.length} 个变更/新增，${plan.reusedPlugins.length} 个复用`);

  const preparedAt = performance.now();
  const { convertedAssets, stats } = await downloadAndConvertAssets(plan);
  const assetsFinishedAt = performance.now();
  const edgePluginsJson = addZpxDownloadUrls(plan.entries, convertedAssets);

  const pluginsJsonPath = join(DIST_DIR, PLUGINS_JSON_FILE_NAME);
  await writeFile(pluginsJsonPath, `${JSON.stringify(edgePluginsJson, null, 2)}\n`, 'utf-8');
  const logoStartedAt = performance.now();
  await updateBase64ImagesInJsonFiles();
  const logoMs = performance.now() - logoStartedAt;
  const finalPluginsJson = await readPluginsJson();
  validateDistAssets(finalPluginsJson);
  const validatedAt = performance.now();
  await syncPluginsToZToolsServer();

  const finishedAt = performance.now();
  printBuildStats(plan, convertedAssets.size, {
    ...stats,
    prepareMs: preparedAt - startedAt,
    pipelineMs: assetsFinishedAt - preparedAt,
    logoMs,
    syncMs: finishedAt - validatedAt,
    totalMs: finishedAt - startedAt,
    totalCpuMs: cpuTimeMs() - startedCpuMs,
  });
  console.log(`\n✓ 增量资产已整理到 ${DIST_DIR}，共 ${extractPluginsList(finalPluginsJson).length} 个插件`);
}

const isMainModule = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule && process.env.UV_THREADPOOL_SIZE !== String(UV_THREADPOOL_SIZE)) {
  // 加载 ES 模块时 libuv 可能已经初始化。用启动环境传值，覆盖两个 npm 命令及直接运行。
  const child = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
    env: { ...process.env, UV_THREADPOOL_SIZE: String(UV_THREADPOOL_SIZE) },
    stdio: 'inherit',
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} else if (isMainModule) {
  main().catch(error => {
    console.error('执行失败:', error.message);
    process.exit(1);
  });
}
