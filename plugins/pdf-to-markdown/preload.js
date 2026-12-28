'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

let electronModule = null;
try {
  electronModule = require('electron');
} catch (_) {
  electronModule = null;
}

const IS_WIN = process.platform === 'win32';
const CONFIG_FILE = path.join(
  __dirname.endsWith('.asar') ? path.dirname(__dirname) : __dirname,
  'pdf-to-markdown-config.json'
);

function resolveBundledScriptPath() {
  const unpacked = path.join(`${__dirname}.unpacked`, 'scripts', 'pdf2md.py');
  if (fs.existsSync(unpacked)) return unpacked;
  const direct = path.join(__dirname, 'scripts', 'pdf2md.py');
  if (fs.existsSync(direct) && !direct.includes('.asar')) return direct;
  // Fallback when running from inside an .asar without unpacked directory: materialize to temp
  if (fs.existsSync(direct)) {
    const tmpDir = path.join(os.tmpdir(), 'ztools-pdf-to-markdown');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpScript = path.join(tmpDir, 'pdf2md.py');
    fs.writeFileSync(tmpScript, fs.readFileSync(direct));
    return tmpScript;
  }
  return direct;
}

const BUNDLED_SCRIPT_PATH = resolveBundledScriptPath();

const DEFAULT_CONFIG = {
  pythonPath: '', // empty => auto-detect
  scriptPath: '', // empty => bundled scripts/pdf2md.py
  defaultMode: 'standard', // standard | basic | fast
  raw: false,
  autoStartOnDrop: false,
  customOutDir: '',
};

const activeTasks = new Map();

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_CONFIG, ...parsed };
    }
  } catch (_) {
    // ignore corrupted config
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(partial) {
  const next = { ...loadConfig(), ...(partial || {}) };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

function findSiblingExe(pythonPath, name) {
  if (!pythonPath) return null;
  const pyDir = path.dirname(pythonPath);
  const exeName = IS_WIN ? `${name}.exe` : name;
  const candidates = IS_WIN
    ? [
        path.join(pyDir, exeName),
        path.join(pyDir, 'Scripts', exeName),
      ]
    : [
        path.join(pyDir, exeName),
        path.join(pyDir, 'bin', exeName),
      ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function findInPath(cmdName) {
  const pathEnv = process.env.PATH || '';
  const exeName = IS_WIN ? `${cmdName}.exe` : cmdName;
  const results = [];
  const seen = new Set();
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, exeName);
    const key = IS_WIN ? full.toLowerCase() : full;
    if (seen.has(key)) continue;
    if (fs.existsSync(full)) {
      seen.add(key);
      results.push(full);
    }
  }
  return results;
}

function inferPythonFromToolExe(toolExePath) {
  const dir = path.dirname(toolExePath);
  const base = path.basename(dir).toLowerCase();
  const candidates = [];
  if (IS_WIN) {
    if (base === 'scripts') {
      candidates.push(path.join(path.dirname(dir), 'python.exe'));
    }
    candidates.push(path.join(dir, 'python.exe'));
  } else {
    candidates.push(path.join(dir, 'python3'), path.join(dir, 'python'));
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function listCondaEnvPythons() {
  const home = os.homedir();
  const envRoots = [
    path.join(home, '.conda', 'envs'),
    path.join(home, 'miniconda3', 'envs'),
    path.join(home, 'anaconda3', 'envs'),
    path.join(home, 'miniforge3', 'envs'),
    path.join(home, 'mambaforge', 'envs'),
  ];

  // Check CONDA_EXE or CONDA_PREFIX if set
  if (process.env.CONDA_PREFIX) {
    const parent = path.dirname(process.env.CONDA_PREFIX);
    if (path.basename(parent).toLowerCase() === 'envs') {
      envRoots.push(parent);
    }
  }
  if (process.env.CONDA_EXE) {
    const condaRoot = path.dirname(path.dirname(process.env.CONDA_EXE));
    envRoots.push(path.join(condaRoot, 'envs'));
  }

  // Also inspect ~/.conda/environments.txt if present
  const pythons = [];
  const envTxt = path.join(home, '.conda', 'environments.txt');
  if (fs.existsSync(envTxt)) {
    try {
      const lines = fs.readFileSync(envTxt, 'utf-8').split(/\r?\n/);
      for (const line of lines) {
        const envDir = line.trim();
        if (!envDir) continue;
        const py = IS_WIN
          ? path.join(envDir, 'python.exe')
          : path.join(envDir, 'bin', 'python');
        if (fs.existsSync(py)) pythons.push(py);
      }
    } catch (_) {
      // ignore
    }
  }

  for (const root of envRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const envDir = path.join(root, entry.name);
        const candidates = IS_WIN
          ? [path.join(envDir, 'python.exe')]
          : [path.join(envDir, 'bin', 'python3'), path.join(envDir, 'bin', 'python')];
        for (const py of candidates) {
          if (fs.existsSync(py)) {
            pythons.push(py);
            break;
          }
        }
      }
    } catch (_) {
      // ignore permission errors
    }
  }

  return pythons;
}

function discoverPythonCandidates() {
  const rawList = [];

  // 1. Infer from mineru-kit / pymupdf4llm directly on PATH
  for (const tool of ['mineru-kit', 'pymupdf4llm']) {
    for (const exe of findInPath(tool)) {
      const py = inferPythonFromToolExe(exe);
      if (py) rawList.push(py);
    }
  }

  // 2. Conda environments
  rawList.push(...listCondaEnvPythons());

  // 3. Generic python on PATH
  for (const cmd of IS_WIN ? ['python'] : ['python3', 'python']) {
    rawList.push(...findInPath(cmd));
  }

  const seen = new Set();
  const scored = [];
  for (const p of rawList) {
    if (!p) continue;
    const resolved = path.resolve(p);
    const key = IS_WIN ? resolved.toLowerCase() : resolved;
    if (seen.has(key) || !fs.existsSync(resolved)) continue;
    seen.add(key);

    const mineruExe = findSiblingExe(resolved, 'mineru-kit');
    const pymupdfExe = findSiblingExe(resolved, 'pymupdf4llm');
    const score = (mineruExe ? 2 : 0) + (pymupdfExe ? 1 : 0);
    scored.push({
      pythonPath: resolved,
      mineruReady: Boolean(mineruExe),
      pymupdfReady: Boolean(pymupdfExe),
      mineruExe: mineruExe || '',
      pymupdfExe: pymupdfExe || '',
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function autoDetectPython() {
  const candidates = discoverPythonCandidates();
  return {
    best: candidates[0] || null,
    candidates: candidates.slice(0, 12),
  };
}

function resolveEffectivePaths(cfg) {
  const effectiveScript = cfg.scriptPath && cfg.scriptPath.trim()
    ? cfg.scriptPath.trim()
    : BUNDLED_SCRIPT_PATH;

  let effectivePython = cfg.pythonPath && cfg.pythonPath.trim() ? cfg.pythonPath.trim() : '';
  let autoDetected = false;

  if (!effectivePython) {
    const detected = autoDetectPython();
    if (detected.best) {
      effectivePython = detected.best.pythonPath;
      autoDetected = true;
    }
  }

  return {
    effectivePython,
    effectiveScript,
    autoDetected,
    usingBundledScript: !cfg.scriptPath || !cfg.scriptPath.trim(),
  };
}

function checkEnvironment(overrideCfg) {
  const cfg = overrideCfg ? { ...loadConfig(), ...overrideCfg } : loadConfig();
  const resolved = resolveEffectivePaths(cfg);
  const pythonExists = Boolean(resolved.effectivePython && fs.existsSync(resolved.effectivePython));
  const scriptExists = Boolean(resolved.effectiveScript && fs.existsSync(resolved.effectiveScript));
  const mineruExe = pythonExists ? findSiblingExe(resolved.effectivePython, 'mineru-kit') : null;
  const pymupdfExe = pythonExists ? findSiblingExe(resolved.effectivePython, 'pymupdf4llm') : null;

  return {
    ok: pythonExists && scriptExists && Boolean(mineruExe || pymupdfExe),
    pythonExists,
    scriptExists,
    mineruReady: Boolean(mineruExe),
    pymupdfReady: Boolean(pymupdfExe),
    mineruExe: mineruExe || '',
    pymupdfExe: pymupdfExe || '',
    effectivePython: resolved.effectivePython,
    effectiveScript: resolved.effectiveScript,
    autoDetectedPython: resolved.autoDetected,
    usingBundledScript: resolved.usingBundledScript,
    bundledScriptPath: BUNDLED_SCRIPT_PATH,
    config: cfg,
  };
}

function computeOutDir(pdfPath, customOutDir) {
  const parsed = path.parse(pdfPath);
  const folderName = `${parsed.name}_md`;
  if (customOutDir && customOutDir.trim()) {
    return path.join(customOutDir.trim(), folderName);
  }
  return path.join(parsed.dir, folderName);
}

function inspectPdf(pdfPath, customOutDir) {
  if (!pdfPath || typeof pdfPath !== 'string') return null;
  const normalized = path.resolve(pdfPath);
  if (!fs.existsSync(normalized)) return null;
  const stat = fs.statSync(normalized);
  if (!stat.isFile()) return null;
  const ext = path.extname(normalized).toLowerCase();
  if (ext !== '.pdf') return null;
  const outDir = computeOutDir(normalized, customOutDir);
  const stem = path.parse(normalized).name;
  return {
    path: normalized,
    name: path.basename(normalized),
    stem,
    dir: path.dirname(normalized),
    size: stat.size,
    outDir,
    outMdPath: path.join(outDir, `${stem}.md`),
    outExists: fs.existsSync(path.join(outDir, `${stem}.md`)),
  };
}

function analyzeMarkdown(mdPath) {
  if (!mdPath || !fs.existsSync(mdPath)) {
    return null;
  }
  const content = fs.readFileSync(mdPath, 'utf-8');
  const mdDir = path.dirname(mdPath);

  const displayEqMarkers = content.match(/^\s*\$\$/gm) || [];
  const displayEq = Math.floor(displayEqMarkers.length / 2);
  const inlineEq = (content.match(/(?<!\$)\$[^$\n]{2,120}\$(?!\$)/g) || []).length;
  const latexCmd = (content.match(/\\(?:frac|sum|mathbf|mathcal|mathrm|sigma|theta|left|begin|alpha|beta|int|prod|sqrt)/g) || []).length;
  const tableLines = (content.match(/^\s*\|.*\|\s*$/gm) || []).length;

  const imgRegex = /!\[[^\]]*\]\(([^)#\s]+)\)/g;
  const imgPaths = [];
  let missingImages = 0;
  let m;
  while ((m = imgRegex.exec(content)) !== null) {
    const rel = m[1];
    imgPaths.push(rel);
    if (!rel.startsWith('http://') && !rel.startsWith('https://') && !rel.startsWith('data:')) {
      const abs = path.resolve(mdDir, decodeURIComponent(rel));
      if (!fs.existsSync(abs)) {
        missingImages += 1;
      }
    }
  }

  const leftoverBase64 = (content.match(/data:image/g) || []).length;
  const imgDir = path.join(mdDir, 'images');
  let savedImageFiles = 0;
  if (fs.existsSync(imgDir)) {
    try {
      savedImageFiles = fs.readdirSync(imgDir).filter((f) => !f.startsWith('.')).length;
    } catch (_) {
      savedImageFiles = 0;
    }
  }

  return {
    chars: content.length,
    lines: content.split(/\r?\n/).length,
    displayEq,
    inlineEq,
    latexCmd,
    tableLines,
    imagesReferenced: imgPaths.length,
    savedImageFiles,
    missingImages,
    leftoverBase64,
    preview: content.slice(0, 4000),
    truncated: content.length > 4000,
  };
}

function killProcessTree(pid) {
  if (!pid) return;
  if (IS_WIN) {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch (_) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (__) {
        // ignore
      }
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (_) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (__) {
        // ignore
      }
    }
  }
}

function startConvert(options, onEvent) {
  const { taskId, pdfPath, mode = 'standard', raw = false, customOutDir = '' } = options || {};
  const emit = typeof onEvent === 'function' ? onEvent : () => {};
  const envInfo = checkEnvironment();

  if (!envInfo.pythonExists) {
    const err = '未找到可用的 Python 解释器，请在「设置」中指定或安装 MinerU / PyMuPDF4LLM 环境。';
    emit({ type: 'done', taskId, status: 'error', exitCode: -1, error: err });
    return { started: false, error: err };
  }
  if (!envInfo.scriptExists) {
    const err = `找不到转换脚本: ${envInfo.effectiveScript}`;
    emit({ type: 'done', taskId, status: 'error', exitCode: -1, error: err });
    return { started: false, error: err };
  }
  if (!pdfPath || !fs.existsSync(pdfPath)) {
    const err = `PDF 文件不存在: ${pdfPath}`;
    emit({ type: 'done', taskId, status: 'error', exitCode: -1, error: err });
    return { started: false, error: err };
  }

  const outDir = computeOutDir(pdfPath, customOutDir);
  const stem = path.parse(pdfPath).name;
  const outMdPath = path.join(outDir, `${stem}.md`);

  const args = ['-u', envInfo.effectiveScript, pdfPath, '-o', outDir];
  if (mode === 'fast') {
    args.push('--fast');
  } else {
    args.push('--tier', mode === 'basic' ? 'basic' : 'standard');
  }
  if (raw) {
    args.push('--raw');
  }

  const pyDir = path.dirname(envInfo.effectivePython);
  const extraPaths = IS_WIN
    ? [pyDir, path.join(pyDir, 'Scripts'), path.join(pyDir, 'Library', 'bin')]
    : [pyDir, path.join(pyDir, 'bin')];

  const env = {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PATH: `${extraPaths.join(path.delimiter)}${path.delimiter}${process.env.PATH || ''}`,
  };

  const startedAt = Date.now();
  emit({
    type: 'start',
    taskId,
    outDir,
    outMdPath,
    command: `"${envInfo.effectivePython}" ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`,
  });

  const child = spawn(envInfo.effectivePython, args, {
    cwd: path.dirname(pdfPath),
    env,
    windowsHide: true,
    detached: !IS_WIN,
  });

  const taskState = {
    child,
    pid: child.pid,
    cancelled: false,
    startedAt,
    outDir,
    outMdPath,
  };
  activeTasks.set(taskId, taskState);

  const handleChunk = (streamName, chunk) => {
    const text = chunk.toString('utf-8');
    let stage = null;
    if (text.includes('[1/3]')) stage = 1;
    else if (text.includes('[2/3]')) stage = 2;
    else if (text.includes('[3/3]')) stage = 3;
    emit({ type: 'log', taskId, stream: streamName, text, stage });
  };

  child.stdout.on('data', (chunk) => handleChunk('stdout', chunk));
  child.stderr.on('data', (chunk) => handleChunk('stderr', chunk));

  child.on('error', (err) => {
    activeTasks.delete(taskId);
    emit({
      type: 'done',
      taskId,
      status: 'error',
      exitCode: -1,
      durationMs: Date.now() - startedAt,
      error: err.message,
      outDir,
      outMdPath,
    });
  });

  child.on('close', (code) => {
    const wasCancelled = taskState.cancelled;
    activeTasks.delete(taskId);
    const durationMs = Date.now() - startedAt;

    if (wasCancelled) {
      emit({
        type: 'done',
        taskId,
        status: 'cancelled',
        exitCode: code,
        durationMs,
        outDir,
        outMdPath,
      });
      return;
    }

    const stats = fs.existsSync(outMdPath) ? analyzeMarkdown(outMdPath) : null;
    const ok = code === 0 && Boolean(stats);
    emit({
      type: 'done',
      taskId,
      status: ok ? 'success' : 'error',
      exitCode: code,
      durationMs,
      outDir,
      outMdPath,
      stats,
      error: ok ? '' : `转换进程退出码 ${code}`,
    });
  });

  return { started: true, pid: child.pid, outDir, outMdPath };
}

function cancelTask(taskId) {
  const state = activeTasks.get(taskId);
  if (!state) return false;
  state.cancelled = true;
  killProcessTree(state.pid);
  return true;
}

function cancelAllTasks() {
  for (const [id] of activeTasks) {
    cancelTask(id);
  }
}

function readMarkdown(mdPath) {
  if (!mdPath || !fs.existsSync(mdPath)) {
    return { ok: false, error: '文件不存在', content: '' };
  }
  try {
    return { ok: true, content: fs.readFileSync(mdPath, 'utf-8') };
  } catch (err) {
    return { ok: false, error: err.message, content: '' };
  }
}

function getDroppedPath(fileObj) {
  if (!fileObj) return '';
  try {
    if (electronModule && electronModule.webUtils && typeof electronModule.webUtils.getPathForFile === 'function') {
      const p = electronModule.webUtils.getPathForFile(fileObj);
      if (p) return p;
    }
  } catch (_) {
    // fallback to fileObj.path
  }
  return typeof fileObj.path === 'string' ? fileObj.path : '';
}

function openPath(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) return false;
  if (typeof window !== 'undefined' && window.ztools && typeof window.ztools.shellOpenPath === 'function') {
    window.ztools.shellOpenPath(targetPath);
    return true;
  }
  if (electronModule && electronModule.shell) {
    electronModule.shell.openPath(targetPath);
    return true;
  }
  return false;
}

function revealInFolder(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) return false;
  if (typeof window !== 'undefined' && window.ztools && typeof window.ztools.shellShowItemInFolder === 'function') {
    window.ztools.shellShowItemInFolder(targetPath);
    return true;
  }
  if (electronModule && electronModule.shell) {
    electronModule.shell.showItemInFolder(targetPath);
    return true;
  }
  return false;
}

function getPlatformInfo() {
  return {
    platform: process.platform,
    homedir: os.homedir(),
    pluginDir: __dirname,
    bundledScriptPath: BUNDLED_SCRIPT_PATH,
  };
}

const bridgeApi = Object.freeze({
  loadConfig,
  saveConfig,
  autoDetectPython,
  checkEnvironment,
  inspectPdf,
  computeOutDir,
  startConvert,
  cancelTask,
  cancelAllTasks,
  readMarkdown,
  analyzeMarkdown,
  getDroppedPath,
  openPath,
  revealInFolder,
  getPlatformInfo,
});

if (typeof process !== 'undefined' && process.contextIsolated && electronModule && electronModule.contextBridge) {
  electronModule.contextBridge.exposeInMainWorld('pdf2mdBridge', bridgeApi);
} else if (typeof window !== 'undefined') {
  window.pdf2mdBridge = bridgeApi;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = bridgeApi;
}
