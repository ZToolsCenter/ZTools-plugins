const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function systemBinary() {
  const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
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

function timestamp(text) {
  const match = /(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
}

function monitor(recipe, report) {
  let total = recipe.duration;
  let percent = 0;
  return text => {
    const duration = text.match(/Duration:\s*([\d:.]+)/);
    if (!total && duration) total = timestamp(duration[1]) - recipe.start;
    const time = text.match(/\btime=\s*([\d:.]+)/);
    if (time && total > 0) {
      const next = Math.min(99, Math.floor(timestamp(time[1]) / total * 100));
      if (next > percent) report(percent = next);
    }
  };
}

function runLocal(binary, args, onLog, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const stop = () => child.kill('SIGKILL');
    let errors = '';
    signal.addEventListener('abort', stop, { once: true });
    child.stderr.setEncoding('utf8').on('data', data => {
      onLog(data);
      errors = (errors + data).slice(-3200);
    });
    child.on('error', reject);
    child.on('close', (code, reason) => {
      signal.removeEventListener('abort', stop);
      if (code === 0) return resolve();
      if (reason) return reject(Error('FFmpeg 进程意外结束（' + reason + '），请尝试其他输出格式或引擎'));
      const tail = errors.trim().split(/[\r\n]+/).slice(-4).join(' ');
      reject(Error(tail || 'FFmpeg 退出码 ' + code));
    });
  });
}

async function runEngine(args, recipe, report, signal, host) {
  signal.throwIfAborted();
  const onLog = monitor(recipe, report);
  const binary = systemBinary();
  if (binary) return runLocal(binary, args, onLog, signal);
  if (typeof host?.runFFmpeg !== 'function') throw Error('请安装 FFmpeg 并加入 PATH，或升级到支持 FFmpeg 的 ZTools');
  const task = host.runFFmpeg(args, { onLog });
  // ZTools can still be preparing its engine when the user clicks cancel.
  let timer;
  const stop = () => {
    if (typeof task.kill !== 'function') return;
    try { task.kill(); }
    catch { timer = setTimeout(stop, 250); }
  };
  signal.addEventListener('abort', stop, { once: true });
  try { await task; }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

module.exports = { systemBinary, monitor, runEngine };
