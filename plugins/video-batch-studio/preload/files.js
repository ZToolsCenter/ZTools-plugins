const { promises: fs, constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { VIDEO_EXTENSIONS, command, normalize } = require('./recipe');
const { verifyBinary, savePreference } = require('./ffmpeg');
const { runEngine } = require('./engine');

async function regularFile(file, allowed) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !allowed.includes(path.extname(file).slice(1).toLowerCase()))
    throw Error('文件类型不支持');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !stat.size) throw Error('仅支持非空的普通文件');
  return stat;
}

async function publishFile(temp, folder, source, format) {
  const base = path.basename(source, path.extname(source)).slice(0, 65);
  const suffix = format === 'jpg' ? '封面' : format === 'gif' ? '动图' : '导出';
  for (let count = 0; count < 1000; count++) {
    const filename = base + '-' + suffix + (count ? ' (' + count + ')' : '') + '.' + format;
    const output = path.join(folder, filename);
    try {
      // Publish atomically without replacing any existing entry, including links.
      try { await fs.link(temp, output); }
      catch (e) {
        if (!['EPERM', 'ENOTSUP', 'EACCES', 'EXDEV', 'ENOSYS'].includes(e.code)) throw e;
        await fs.copyFile(temp, output, constants.COPYFILE_EXCL);
      }
      return output;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw Error('同名文件过多，请选择其他输出位置');
}

async function convert({ source, folder, settings, logo, run = runEngine, report, signal, host }) {
  const recipe = normalize(settings);
  await regularFile(source, VIDEO_EXTENSIONS);
  if (recipe.watermark) await regularFile(logo, ['png', 'jpg', 'jpeg']);
  const directory = folder || path.dirname(source);
  const staging = await fs.mkdtemp(path.join(directory, '.video-batch-'));
  const temp = path.join(staging, 'output.' + recipe.format);
  try {
    signal.throwIfAborted();
    await run(command(recipe, source, temp, logo), recipe, report, signal, host);
    signal.throwIfAborted();
    const stat = await fs.stat(temp).catch(() => null);
    if (!stat?.size) throw Error('未生成有效画面，请检查视频内容及起始位置');
    signal.throwIfAborted();
    const output = await publishFile(temp, directory, source, recipe.format);
    return { path: output, size: stat.size };
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

function createQueue(host) {
  const items = new Map();
  let active;
  let checking = false;
  let folder;
  let logo;
  const unlocked = () => {
    if (checking) throw Error('正在验证 FFmpeg，请稍候');
    if (active) throw Error('请等待当前任务结束');
  };
  return {
    async add(files) {
      const added = [];
      let skipped = 0;
      for (const file of files) {
        try {
          const stat = await regularFile(file, VIDEO_EXTENSIONS);
          const real = await fs.realpath(file);
          if (items.size >= 100 || [...items.values()].some(item => item.path === real)) {
            skipped++;
            continue;
          }
          const id = randomUUID();
          const item = { id, size: stat.size, name: path.basename(real), path: real };
          items.set(id, item);
          added.push({ ...item });
        } catch { skipped++; }
      }
      return { added, skipped };
    },
    async setFFmpeg(file) {
      unlocked();
      checking = true;
      try {
        const saved = file ? await verifyBinary(file) : null;
        return savePreference(host, saved);
      } finally { checking = false; }
    },
    setDirectory(value) {
      unlocked();
      folder = value;
    },
    async setLogo(value) {
      unlocked();
      if (value) await regularFile(value, ['png', 'jpg', 'jpeg']);
      logo = value;
    },
    remove(id) {
      if (active?.id === id) throw Error('请先取消正在处理的任务');
      items.delete(id);
    },
    async start(id, settings, report) {
      unlocked();
      const item = items.get(id);
      if (!item) throw Error('视频已移除，请重新添加');
      const abort = new AbortController();
      active = { id, abort };
      try {
        const result = await convert({ source: item.path, folder, settings, logo, host, report, signal: abort.signal });
        item.output = result.path;
        return result;
      } catch (error) {
        if (abort.signal.aborted) throw Error('已取消');
        throw error;
      } finally { active = null; }
    },
    cancel() { active?.abort.abort(); },
    output(id) { return items.get(id)?.output; }
  };
}
module.exports = { convert, createQueue, regularFile };
