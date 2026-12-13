const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

function systemBinary() {
  const dirs = [...(process.env.PATH || '').split(path.delimiter),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', 'C:\\ffmpeg\\bin', 'C:\\Program Files\\ffmpeg\\bin'];
  const files = [process.env.FFMPEG_PATH, ...dirs.filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, binary))];
  return files.find(file => {
    if (!file || !path.isAbsolute(file) || path.basename(file).toLowerCase() !== binary) return false;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
}

function storageKey(host) {
  return 'video-batch.ffmpeg.' + (host.getNativeId?.() || process.platform);
}

function preference(host) {
  if (!host?.dbStorage) return null;
  try { return host.dbStorage.getItem(storageKey(host)); }
  catch { throw Error('无法读取 FFmpeg 设置，请重新打开插件。'); }
}

function fingerprint(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.basename(file).toLowerCase() !== binary)
    throw Error('请选择名为 ' + binary + ' 的 FFmpeg 可执行文件。');
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw Error();
    fs.accessSync(file, fs.constants.X_OK);
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':');
  } catch {
    throw Error('文件不存在或无法执行，请在「设置」中重新选择 FFmpeg。');
  }
}

function checkedPath(saved) {
  if (saved.signature !== fingerprint(saved.path))
    throw Error('FFmpeg 文件已变更，请在「设置」中重新选择并验证。');
  return saved.path;
}

function customBinary(host) {
  const saved = preference(host);
  return saved ? checkedPath(saved) : undefined;
}

function engineInfo(host) {
  const saved = preference(host);
  if (saved) {
    const info = { custom: true, path: saved.path, version: saved.version };
    try { checkedPath(saved); }
    catch (error) { info.error = error.message; }
    return info;
  }
  const file = systemBinary();
  if (file) return { custom: false, path: file };
  if (typeof host?.runFFmpeg === 'function') return { custom: false, path: 'ZTools 内置引擎' };
  return { custom: false, error: '未检测到可用引擎，请手动选择 FFmpeg。' };
}

async function verifyBinary(file) {
  const signature = fingerprint(file);
  let stdout;
  try {
    ({ stdout } = await execute(file, ['-version'], {
      timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, windowsHide: true, shell: false
    }));
  } catch (error) {
    throw Error(error.killed ? 'FFmpeg 版本检测超时，请更换文件。' : '无法运行 FFmpeg，请检查文件和执行权限。');
  }
  const version = /^ffmpeg version (\S{1,128})(?:\s|$)/i.exec(stdout)?.[1];
  if (!version) throw Error('未检测到 FFmpeg 版本，请选择正确的可执行文件。');
  const saved = { path: file, signature, version };
  checkedPath(saved);
  return saved;
}

function savePreference(host, saved) {
  try {
    const key = storageKey(host);
    if (saved) host.dbStorage.setItem(key, saved);
    else host.dbStorage.removeItem(key);
  } catch { throw Error('无法保存 FFmpeg 设置，请检查 ZTools 存储权限。'); }
  return engineInfo(host);
}

module.exports = { systemBinary, customBinary, engineInfo, verifyBinary, savePreference };
