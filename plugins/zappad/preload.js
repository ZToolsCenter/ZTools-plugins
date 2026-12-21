/**
 * WinLaunch Preload Script  (CommonJS, 保持可读，不压缩)
 *
 * 暴露给前端：window.winlaunchApi
 *   pathExists(filePath)                  => boolean
 *   isDirectory(filePath)                 => boolean
 *   getPathInfo(filePath)                 => object | null
 *   getShortcutInfo(lnkPath)              => Promise<object | null>
 *   getAppDisplayName(filePath)           => Promise<object | null>
 *   findShortcutForTarget(targetPath)     => Promise<object | null>
 *   getFileIcon(filePath)                 => Promise<string | null>
 *   getUrlIcon(url)                       => Promise<string | null>   网站 favicon
 *   getUwpIcon(aumid)                     => Promise<string | null>   商店应用图标
 *   scanInstalledApps()                   => Promise<Array>           扫描已安装应用
 *   readImageAsDataUrl(filePath)          => Promise<string | null>   本地图片转 data URL
 *   launchShellApp(aumid)                 => Promise<{ success }>     启动商店应用
 *   launchTarget(targetPath, args, cwd)   => Promise<{ success, error? }>
 *   readDirectory(dirPath)                => Array
 *   readUserData()                        => string                 读取本地数据快照
 *   writeUserData(text)                   => { success, error? }    写入本地数据快照
 *   clearUserData()                       => { success, removed }   删除本地数据快照
 *
 * 设计要点：
 *  1. 所有异步 API 返回的 Promise 保证 settle（绝不悬挂），内部全部 try/catch。
 *  2. 所有 PowerShell 结果通过 UTF-8 临时文件交换，避免管道按 GBK 编码导致中文乱码。
 *  3. 图标结果做磁盘缓存，重复打开插件无需再次启动 PowerShell（这是"转圈"的主要来源）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const http = require('http');
const https = require('https');
const NodeURL = require('url').URL;

const IS_WIN = os.platform() === 'win32';

// ============================================================
// 基础同步工具
// ============================================================

function pathExists(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try { return fs.existsSync(filePath); } catch (e) { return false; }
}

function isDirectory(filePath) {
  try { return fs.statSync(filePath).isDirectory(); } catch (e) { return false; }
}

function getPathInfo(filePath) {
  if (!pathExists(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    return {
      exists: true,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      size: stat.size,
      createdAt: stat.birthtime,
      modifiedAt: stat.mtime,
      extension: path.extname(filePath).toLowerCase(),
      baseName: path.basename(filePath),
      dirName: path.dirname(filePath),
    };
  } catch (e) {
    return null;
  }
}

function readDirectory(dirPath) {
  if (!pathExists(dirPath) || !isDirectory(dirPath)) return [];
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true }).map(entry => ({
      name: entry.name,
      path: path.join(dirPath, entry.name),
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
    }));
  } catch (e) {
    return [];
  }
}

// ============================================================
// 本地图片 -> data URL（自定义图标）
// ============================================================

const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

/**
 * 读取本地图片并转成 data URL
 * @param {string} filePath
 * @returns {Promise<string|null>} 保证 settle
 */
function readImageAsDataUrl(filePath) {
  return new Promise((resolve) => {
    try {
      if (!filePath || typeof filePath !== 'string') return resolve(null);
      if (!pathExists(filePath) || isDirectory(filePath)) return resolve(null);

      const ext = path.extname(filePath).toLowerCase();
      const mime = IMAGE_MIME_BY_EXT[ext];
      if (!mime) return resolve(null);

      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return resolve(null);

      const buf = fs.readFileSync(filePath);
      resolve('data:' + mime + ';base64,' + buf.toString('base64'));
    } catch (e) {
      resolve(null);
    }
  });
}

// ============================================================
// PowerShell 执行器
//  - 脚本写入带 BOM 的临时 .ps1（否则中文路径会被按 GBK 解析而失败）
//  - 结果通过 UTF-8 文件回传（否则中文从 stdout 出来是乱码）
//  - 无论如何都会 resolve，不会悬挂
// ============================================================

function tempName(prefix, suffix) {
  const token = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  return path.join(os.tmpdir(), `${prefix}_${token}${suffix}`);
}

/**
 * 执行 PowerShell，返回文件中的 UTF-8 文本内容（可选）
 * @param {string} psBody 脚本正文（不含结果输出，结果请写入 $jsonOut）
 * @param {{timeout?: number, jsonOut?: string, resultVar?: string}} opts
 * @returns {Promise<{ok:boolean, text:string, stderr:string}>}
 */
function runPowerShell(psBody, opts) {
  const options = opts || {};
  const timeout = options.timeout || 15000;

  return new Promise((resolve) => {
    const scriptPath = tempName('winlaunch_ps', '.ps1');
    // 统一用 .NET 写 UTF-8（无 BOM）文件，Node 侧直接 utf8 读取
    const header = [
      '$ErrorActionPreference = "Continue"',
      '$ProgressPreference = "SilentlyContinue"',
      '',
    ].join('\r\n');

    const script = header + String(psBody || '');

    try {
      fs.writeFileSync(scriptPath, '\uFEFF' + script, 'utf8');
    } catch (e) {
      resolve({ ok: false, text: '', stderr: 'write script failed: ' + e.message });
      return;
    }

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { timeout, windowsHide: true, maxBuffer: 20 * 1024 * 1024 },
      (error, stdout, stderr) => {
        try { fs.unlinkSync(scriptPath); } catch (e) { /* ignore */ }

        let text = '';
        if (options.jsonOut) {
          try {
            if (fs.existsSync(options.jsonOut)) {
              text = fs.readFileSync(options.jsonOut, 'utf8').replace(/^\uFEFF/, '').trim();
              fs.unlinkSync(options.jsonOut);
            }
          } catch (e) { /* ignore */ }
        } else {
          text = (stdout || '').toString().trim();
        }

        resolve({
          ok: !error,
          text,
          stderr: ((stderr || '') + ' ' + (error ? error.message : '')).toString().trim(),
        });
      }
    );
  });
}

/**
 * PowerShell -> JSON 对象
 * @param {string} psBody 脚本正文，需把结果赋值给 $result（Hashtable / PSObject / Array）
 * @param {number} [timeout] 超时毫秒，默认 15000
 */
async function runPowerShellJson(psBody, timeout) {
  const jsonOut = tempName('winlaunch_json', '.json');
  const escaped = jsonOut.replace(/'/g, "''");
  const full = [
    psBody,
    '',
    '$json = ConvertTo-Json -InputObject $result -Compress -Depth 6',
    `[System.IO.File]::WriteAllText('${escaped}', $json, (New-Object System.Text.UTF8Encoding($false)))`,
  ].join('\r\n');

  const r = await runPowerShell(full, { timeout: timeout || 15000, jsonOut });
  if (!r.text) return null;
  try { return JSON.parse(r.text); } catch (e) { return null; }
}

// ============================================================
// 快捷方式解析
// ============================================================

/**
 * @returns {Promise<null | {
 *   targetPath: string, arguments: string, workingDirectory: string,
 *   description: string, iconLocation: string, hotkey: string, windowStyle: number
 * }>}
 */
function getShortcutInfo(lnkPath) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!lnkPath || !pathExists(lnkPath)) return resolve(null);
        if (path.extname(lnkPath).toLowerCase() !== '.lnk') return resolve(null);
        if (!IS_WIN) return resolve(null);

        const q = lnkPath.replace(/'/g, "''");
        const data = await runPowerShellJson([
          '$shell = New-Object -ComObject WScript.Shell',
          `$lnk = $shell.CreateShortcut('${q}')`,
          '$iconLoc = [string]$lnk.IconLocation',
          'if ($iconLoc) {',
          '  $iconLoc = $iconLoc.Trim().Replace(\'"\', "").Trim()',
          '  if ($iconLoc -match "^(.*),\\d+$") { $iconLoc = $matches[1] }',
          '  if (-not [System.IO.File]::Exists($iconLoc)) { $iconLoc = "" }',
          '}',
          '$result = [ordered]@{',
          '  targetPath       = [string]$lnk.TargetPath',
          '  arguments        = [string]$lnk.Arguments',
          '  workingDirectory = [string]$lnk.WorkingDirectory',
          '  description      = [string]$lnk.Description',
          '  iconLocation     = $iconLoc',
          '  hotkey           = [string]$lnk.Hotkey',
          '  windowStyle      = [int]$lnk.WindowStyle',
          '}',
        ].join('\r\n'));

        if (!data) return resolve(null);
        resolve({
          targetPath: data.targetPath || '',
          arguments: data.arguments || '',
          workingDirectory: data.workingDirectory || '',
          description: data.description || '',
          iconLocation: data.iconLocation || '',
          hotkey: data.hotkey || '',
          windowStyle: typeof data.windowStyle === 'number' ? data.windowStyle : 1,
        });
      } catch (e) {
        resolve(null);
      }
    })();
  });
}

function resolveShortcut(lnkPath) {
  return new Promise((resolve) => {
    getShortcutInfo(lnkPath)
      .then(info => resolve(info && info.targetPath ? info.targetPath : null))
      .catch(() => resolve(null));
  });
}

// ============================================================
// 应用显示名（对齐"桌面快捷方式显示的名称"）
// ============================================================

/**
 * 读取 exe / dll 的版本信息，返回：
 *   { fileName, fileDescription, productName, companyName, fileVersion }
 * fileDescription 就是任务管理器/属性里显示的友好名称，例如 chrome.exe => Google Chrome
 * @param {string} filePath
 */
function getAppDisplayName(filePath) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!filePath || !pathExists(filePath)) return resolve(null);
        if (!IS_WIN) return resolve(null);

        // URL / 目录没有版本信息
        const ext = path.extname(filePath).toLowerCase();
        if (ext === '.lnk') {
          const info = await getShortcutInfo(filePath);
          const base = path.basename(filePath, path.extname(filePath));
          return resolve({
            fileName: base,
            fileDescription: base,
            productName: base,
            companyName: '',
            fileVersion: '',
            lnkBaseName: base,
          });
        }

        const q = filePath.replace(/'/g, "''");
        const data = await runPowerShellJson([
          `$vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo('${q}')`,
          '$result = [ordered]@{',
          '  fileDescription = [string]$vi.FileDescription',
          '  productName     = [string]$vi.ProductName',
          '  companyName     = [string]$vi.CompanyName',
          '  fileVersion     = [string]$vi.FileVersion',
          '}',
        ].join('\r\n'));

        const base = path.basename(filePath, path.extname(filePath));
        resolve({
          fileName: base,
          fileDescription: (data && data.fileDescription) || '',
          productName: (data && data.productName) || '',
          companyName: (data && data.companyName) || '',
          fileVersion: (data && data.fileVersion) || '',
          lnkBaseName: '',
        });
      } catch (e) {
        resolve(null);
      }
    })();
  });
}

/**
 * 在「桌面 + 开始菜单」里反查指向某个 exe 的快捷方式，
 * 用来拿到和桌面图标完全一致的中文名称（例如 向日葵远程控制.lnk -> Sunrise.exe）
 * @param {string} targetPath
 * @returns {Promise<{lnkPath:string, lnkName:string} | null>}
 */
const shortcutNameCache = new Map();

function findShortcutForTarget(targetPath) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!targetPath || !IS_WIN) return resolve(null);
        if (path.extname(targetPath).toLowerCase() !== '.exe') return resolve(null);

        const cacheKey = targetPath.toLowerCase();
        if (shortcutNameCache.has(cacheKey)) return resolve(shortcutNameCache.get(cacheKey));

        const roots = [];
        if (process.env.USERPROFILE) roots.push(path.join(process.env.USERPROFILE, 'Desktop'));
        if (process.env.PUBLIC) roots.push(path.join(process.env.PUBLIC, 'Desktop'));
        if (process.env.APPDATA) roots.push(path.join(process.env.APPDATA, 'Microsoft\\Windows\\Start Menu\\Programs'));
        if (process.env.ProgramData) roots.push(path.join(process.env.ProgramData, 'Microsoft\\Windows\\Start Menu\\Programs'));
        if (roots.length === 0) return resolve(null);

        const q = targetPath.replace(/'/g, "''");
        const rootList = roots.map(r => `'${r.replace(/'/g, "''")}'`).join(',');

        const data = await runPowerShellJson([
          `$target = '${q}'`,
          `$roots = @(${rootList})`,
          '$ws = New-Object -ComObject WScript.Shell',
          '$found = $null',
          'foreach ($root in $roots) {',
          '  if (-not (Test-Path -LiteralPath $root)) { continue }',
          '  $files = Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue',
          '  foreach ($f in $files) {',
          '    try {',
          '      $sc = $ws.CreateShortcut($f.FullName)',
          '      if ($sc.TargetPath -and [string]::Equals($sc.TargetPath, $target, [System.StringComparison]::OrdinalIgnoreCase)) {',
          '        $found = [ordered]@{ lnkPath = $f.FullName; lnkName = [System.IO.Path]::GetFileNameWithoutExtension($f.Name) }',
          '        break',
          '      }',
          '    } catch { }',
          '  }',
          '  if ($found -ne $null) { break }',
          '}',
          '$result = $found',
        ].join('\r\n'));

        const value = (data && data.lnkPath)
          ? { lnkPath: data.lnkPath, lnkName: data.lnkName || '' }
          : null;
        shortcutNameCache.set(cacheKey, value);
        resolve(value);
      } catch (e) {
        resolve(null);
      }
    })();
  });
}

// ============================================================
// 图标提取（256×256 真实大图 + 磁盘缓存）
// ============================================================

const ICON_CACHE_DIR = path.join(os.tmpdir(), 'winlaunch_icons');

function ensureIconCacheDir() {
  try { fs.mkdirSync(ICON_CACHE_DIR, { recursive: true }); } catch (e) { /* ignore */ }
}

/**
 * 缓存键：路径 + 修改时间 + 大小
 */
function iconCacheKey(filePath) {
  let stamp = '';
  try {
    const st = fs.statSync(filePath);
    stamp = `${st.mtimeMs}_${st.size}`;
  } catch (e) { stamp = '0'; }
  return crypto.createHash('md5').update(`${filePath}|${stamp}`).digest('hex');
}

function readIconCache(key) {
  try {
    const p = path.join(ICON_CACHE_DIR, `${key}.png`);
    if (!fs.existsSync(p)) return null;
    const buf = fs.readFileSync(p);
    if (!buf.length) return null;
    return 'data:image/png;base64,' + buf.toString('base64');
  } catch (e) {
    return null;
  }
}

/**
 * 提取文件图标，返回 data URL
 * 优先 PrivateExtractIconsW 取 256×256 真实大图帧
 * @returns {Promise<string|null>} 保证 settle
 */
function getFileIcon(filePath) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!filePath || !pathExists(filePath)) return resolve(null);
        if (!IS_WIN) return resolve(null);

        const ext = path.extname(filePath).toLowerCase();
        // URL 文本文件之类没图标，避免无谓开销（.exe/.lnk/.ico/其他文件仍尝试）
        if (ext === '.txt' || ext === '.md' || ext === '.json') {
          // 仍交给系统，但用更短超时
        }

        // 缓存命中
        const cacheKey = iconCacheKey(filePath);
        const cached = readIconCache(cacheKey);
        if (cached) return resolve(cached);

        const pngOut = tempName('winlaunch_icon', '.png');
        const src = filePath.replace(/'/g, "''");
        const out = pngOut.replace(/'/g, "''");

        // 注意：脚本里不要出现 JS 模板插值语法（\${...}），否则会被 JS 提前求值
        const psBody = [
          'Add-Type -AssemblyName System.Drawing',
          '',
          'Add-Type @"',
          'using System;',
          'using System.Runtime.InteropServices;',
          'using System.Drawing;',
          'public static class WLICON {',
          '  [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]',
          '  public static extern uint PrivateExtractIconsW(string fileName, int iconIndex, int cxIcon, int cyIcon, out IntPtr phIcon, out uint pIconId, uint nIcons, uint flags);',
          '  [DllImport("user32.dll", SetLastError = true)]',
          '  public static extern bool DestroyIcon(IntPtr hIcon);',
          '}',
          '"@',
          '',
          `$srcPath = '${src}'`,
          `$outPath = '${out}'`,
          '',
          '$realPath = $srcPath',
          'if ([System.IO.Path]::GetExtension($srcPath).ToLower() -eq ".lnk") {',
          '  try {',
          '    $sh = New-Object -ComObject WScript.Shell',
          '    $l = $sh.CreateShortcut($srcPath)',
          '    if ($l.TargetPath -and [System.IO.File]::Exists($l.TargetPath)) { $realPath = $l.TargetPath }',
          '  } catch { }',
          '}',
          '',
          'if (-not [System.IO.File]::Exists($realPath)) {',
          '  Write-Output "NOPATH"',
          '} else {',
          '  $hIcon = [IntPtr]::Zero',
          '  $iconId = 0',
          '  $ret = [WLICON]::PrivateExtractIconsW($realPath, 0, 256, 256, [ref]$hIcon, [ref]$iconId, 1, 0)',
          '  $done = $false',
          '  if ($ret -gt 0 -and $hIcon -ne [IntPtr]::Zero) {',
          '    try {',
          '      $bmp = [System.Drawing.Bitmap]::FromHicon($hIcon)',
          '      $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)',
          '      $done = $true',
          '      $bmp.Dispose()',
          '    } catch { }',
          '    [WLICON]::DestroyIcon($hIcon) | Out-Null',
          '  }',
          '  if (-not $done) {',
          '    try {',
          '      $small = [System.Drawing.Icon]::ExtractAssociatedIcon($realPath)',
          '      if ($small -ne $null) {',
          '        $size = 128',
          '        $big = New-Object System.Drawing.Bitmap($size, $size)',
          '        $g = [System.Drawing.Graphics]::FromImage($big)',
          '        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
          '        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias',
          '        $g.DrawIcon($small, 0, 0, $size, $size)',
          '        $big.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)',
          '        $done = $true',
          '        $g.Dispose(); $big.Dispose(); $small.Dispose()',
          '      }',
          '    } catch { }',
          '  }',
          '  if ($done) { Write-Output ("OK_" + (Get-Item $outPath).Length) } else { Write-Output "NOICON" }',
          '}',
        ].join('\r\n');

        await runPowerShell(psBody, { timeout: 20000 });

        if (!fs.existsSync(pngOut)) return resolve(null);

        let buf;
        try { buf = fs.readFileSync(pngOut); } catch (e) { return resolve(null); }
        try { fs.unlinkSync(pngOut); } catch (e) { /* ignore */ }
        if (!buf || !buf.length) return resolve(null);

        // 写入磁盘缓存，下次打开插件直接命中，不再启动 PowerShell
        try {
          ensureIconCacheDir();
          fs.writeFileSync(path.join(ICON_CACHE_DIR, `${cacheKey}.png`), buf);
        } catch (e) { /* ignore */ }

        resolve('data:image/png;base64,' + buf.toString('base64'));
      } catch (e) {
        resolve(null);
      }
    })();
  });
}

// ============================================================
// 网站图标（favicon）自动获取
//   1. 抓首页 HTML 里的 <link rel="icon"> / apple-touch-icon
//   2. 回退到 /favicon.ico、/apple-touch-icon.png
//   3. 结果转成 data URL 并磁盘缓存（按域名，6 小时过期）
// ============================================================

const URL_ICON_CACHE_DIR = path.join(os.tmpdir(), 'winlaunch_url_icons');
const URL_ICON_CACHE_TTL = 6 * 60 * 60 * 1000;

function ensureUrlIconCacheDir() {
  try { fs.mkdirSync(URL_ICON_CACHE_DIR, { recursive: true }); } catch (e) { /* ignore */ }
}

function urlIconCacheFile(host) {
  const key = crypto.createHash('md5').update(host).digest('hex');
  return path.join(URL_ICON_CACHE_DIR, key + '.txt');
}

/**
 * 单次 HTTP(S) 请求，返回 { status, headers, body } 或 null
 */
function httpGetBuffer(targetUrl, options) {
  const opts = options || {};
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };

    try {
      const u = new NodeURL(targetUrl);
      const mod = u.protocol === 'http:' ? http : https;
      const req = mod.request({
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,image/*,*/*;q=0.8',
          'Accept-Encoding': 'identity',
          'Connection': 'close',
        },
        timeout: opts.timeout || 6000,
        rejectUnauthorized: false,
      }, (res) => {
        const status = res.statusCode || 0;
        const location = res.headers && res.headers.location;

        if (status >= 300 && status < 400 && location) {
          res.resume();
          try {
            return done({ redirect: new NodeURL(location, targetUrl).toString() });
          } catch (e) {
            return done(null);
          }
        }

        const chunks = [];
        let total = 0;
        const limit = opts.maxBytes || 512 * 1024;

        res.on('data', (d) => {
          total += d.length;
          if (total <= limit) chunks.push(d);
          else res.destroy();
        });
        res.on('end', () => done({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', () => done(null));
        res.on('aborted', () => done(null));
      });

      req.on('timeout', () => { req.destroy(); done(null); });
      req.on('error', () => done(null));
      req.end();
    } catch (e) {
      done(null);
    }
  });
}

async function httpGetFollow(targetUrl, options, maxHops) {
  let current = targetUrl;
  const hops = maxHops || 4;
  for (let i = 0; i < hops; i++) {
    const res = await httpGetBuffer(current, options);
    if (!res) return null;
    if (res.redirect) { current = res.redirect; continue; }
    return res;
  }
  return null;
}

/**
 * 根据文件头 / Content-Type 判断图片类型
 */
function detectImageMime(buf, contentType) {
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return 'image/x-icon';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';

  const head = buf.slice(0, 400).toString('utf8').replace(/^\uFEFF/, '').trim();
  if (/^<svg[\s>]/i.test(head) || (/^<\?xml/i.test(head) && /<svg[\s>]/i.test(head))) return 'image/svg+xml';

  const ct = String(contentType || '').toLowerCase();
  if (ct.indexOf('image/') === 0) return ct.split(';')[0].trim();
  return '';
}

/**
 * 从 HTML 中提取候选图标地址（按尺寸从大到小）
 */
function extractIconHrefs(html, baseUrl) {
  const out = [];
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const relM = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
    if (!relM) continue;
    const rel = relM[1].toLowerCase();
    if (rel.indexOf('icon') === -1) continue;

    const hrefM = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!hrefM) continue;
    const href = hrefM[1].trim();
    if (!href || href.indexOf('data:') === 0) continue;

    let abs;
    try {
      abs = new NodeURL(href.replace(/&amp;/g, '&'), baseUrl).toString();
    } catch (e) {
      continue;
    }

    let size = 0;
    const sizesM = tag.match(/\bsizes\s*=\s*["']([^"']+)["']/i);
    if (sizesM) {
      const nums = sizesM[1].match(/(\d+)\s*x\s*(\d+)/i);
      if (nums) size = parseInt(nums[1], 10) || 0;
    }
    if (!size && rel.indexOf('apple-touch-icon') !== -1) size = 180;

    out.push({ url: abs, size });
  }

  const seen = new Set();
  return out
    .filter((it) => {
      if (seen.has(it.url)) return false;
      seen.add(it.url);
      return true;
    })
    .sort((a, b) => b.size - a.size);
}

/**
 * 尝试从某个 origin 抓图标，返回 data URL 或 null
 */
async function fetchUrlIconFromOrigin(origin, deadline) {
  const candidates = [];

  // 1) 首页 HTML 中声明的图标
  const page = await httpGetFollow(origin + '/', {
    timeout: Math.max(1500, Math.min(6000, deadline - Date.now())),
    maxBytes: 512 * 1024,
  });
  if (page && page.body && page.body.length) {
    const html = page.body.toString('utf8');
    candidates.push(...extractIconHrefs(html, origin + '/'));
  }

  // 2) 约定位置
  candidates.push({ url: origin + '/apple-touch-icon.png', size: 180 });
  candidates.push({ url: origin + '/favicon.ico', size: 0 });

  let tried = 0;
  for (const c of candidates) {
    if (tried >= 5) break;
    if (Date.now() > deadline) break;
    tried++;

    const res = await httpGetFollow(c.url, {
      timeout: Math.max(1500, Math.min(5000, deadline - Date.now())),
      maxBytes: 512 * 1024,
    });
    if (!res || !res.body || res.body.length < 200) continue;
    if (res.status && res.status >= 400) continue;

    const mime = detectImageMime(res.body, res.headers && res.headers['content-type']);
    if (!mime) continue;

    return 'data:' + mime + ';base64,' + res.body.toString('base64');
  }

  return null;
}

/**
 * 获取网站 favicon，返回 data URL
 * @param {string} rawUrl
 * @returns {Promise<string|null>} 保证 settle
 */
function getUrlIcon(rawUrl) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!rawUrl || typeof rawUrl !== 'string') return resolve(null);

        let input = rawUrl.trim();
        if (!input) return resolve(null);
        if (!/^https?:\/\//i.test(input)) input = 'https://' + input;

        let u;
        try { u = new NodeURL(input); } catch (e) { return resolve(null); }
        const host = (u.hostname || '').toLowerCase();
        if (!host) return resolve(null);

        ensureUrlIconCacheDir();
        const cacheFile = urlIconCacheFile(host);

        // 缓存（含失败结果，6 小时内不重复请求）
        try {
          if (fs.existsSync(cacheFile)) {
            const stat = fs.statSync(cacheFile);
            if (Date.now() - stat.mtimeMs < URL_ICON_CACHE_TTL) {
              const cached = fs.readFileSync(cacheFile, 'utf8').trim();
              if (cached.indexOf('data:image/') === 0) return resolve(cached);
              if (cached === '__none__') return resolve(null);
            }
          }
        } catch (e) { /* ignore */ }

        const deadline = Date.now() + 12000;
        const origins = [u.protocol + '//' + u.host];
        if (u.protocol === 'https:') origins.push('http://' + u.host);

        let picked = null;
        for (const origin of origins) {
          picked = await fetchUrlIconFromOrigin(origin, deadline);
          if (picked) break;
          if (Date.now() > deadline) break;
        }

        try {
          fs.writeFileSync(cacheFile, picked || '__none__', 'utf8');
        } catch (e) { /* ignore */ }

        resolve(picked || null);
      } catch (e) {
        resolve(null);
      }
    })();
  });
}

// ============================================================
// Windows 商店应用图标（AUMID -> 包内 logo -> data URL）
// ============================================================

const UWP_ICON_CACHE_DIR = path.join(os.tmpdir(), 'winlaunch_uwp_icons');

/**
 * 从 AUMID 解析包内 logo 的绝对路径（失败返回空串）
 * @param {string} aumid
 * @returns {Promise<string>}
 */
function resolveUwpIconPath(aumid) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!IS_WIN) return resolve('');
        if (!aumid || aumid.indexOf('!') <= 0) return resolve('');

        const q = aumid.replace(/'/g, "''");
        const data = await runPowerShellJson([
          `$aumid = '${q}'`,
          '$bang = $aumid.IndexOf("!")',
          '$pfn = $aumid.Substring(0, $bang)',
          '$appId = $aumid.Substring($bang + 1)',
          '$pkg = Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq $pfn } | Select-Object -First 1',
          '$logoPath = ""',
          'if ($pkg) {',
          '  try {',
          '    $mf = Get-AppxPackageManifest -Package $pkg -ErrorAction Stop',
          '    $appNode = $null',
          '    foreach ($node in $mf.Package.Applications.Application) {',
          '      if ([string]$node.Id -eq $appId) { $appNode = $node; break }',
          '    }',
          '    if (-not $appNode) { $appNode = @($mf.Package.Applications.Application)[0] }',
          '    $logoRel = ""',
          '    if ($appNode) {',
          '      foreach ($child in $appNode.ChildNodes) {',
          '        if ($child.LocalName -eq "VisualElements") {',
          '          $logoRel = [string]$child.Square150x150Logo',
          '          if (-not $logoRel) { $logoRel = [string]$child.Square44x44Logo }',
          '          if (-not $logoRel) { $logoRel = [string]$child.Logo }',
          '          break',
          '        }',
          '      }',
          '    }',
          '    if ($logoRel -and $pkg.InstallLocation) {',
          '      $logoFull = Join-Path $pkg.InstallLocation $logoRel',
          '      if ([System.IO.File]::Exists($logoFull)) {',
          '        $logoPath = $logoFull',
          '      } else {',
          '        $logoDir = [System.IO.Path]::GetDirectoryName($logoFull)',
          '        $logoBase = [System.IO.Path]::GetFileNameWithoutExtension($logoFull)',
          '        if ([System.IO.Directory]::Exists($logoDir)) {',
          '          $cands = Get-ChildItem -LiteralPath $logoDir -File -Filter ($logoBase + "*") -ErrorAction SilentlyContinue | Where-Object { $_.Extension -match "^\\.(png|jpg|jpeg)$" } | Sort-Object Length -Descending',
          '          if ($cands) { $logoPath = @($cands)[0].FullName }',
          '        }',
          '      }',
          '    }',
          '  } catch { }',
          '  if (-not $logoPath -and $pkg.InstallLocation) {',
          '    try {',
          '      $fb = Get-ChildItem -LiteralPath $pkg.InstallLocation -Filter *.png -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "Logo" } | Sort-Object Length -Descending | Select-Object -First 1',
          '      if ($fb) { $logoPath = $fb.FullName }',
          '    } catch { }',
          '  }',
          '}',
          '$result = @{ iconPath = $logoPath }',
        ].join('\r\n'), 25000);

        resolve((data && data.iconPath) ? String(data.iconPath) : '');
      } catch (e) {
        resolve('');
      }
    })();
  });
}

/**
 * 获取商店应用图标（data URL），带磁盘缓存
 * @param {string} aumid
 * @returns {Promise<string|null>} 保证 settle
 */
function getUwpIcon(aumid) {
  return new Promise((resolve) => {
    (async () => {
      try {
        const value = String(aumid || '').trim();
        if (!value) return resolve(null);

        try { fs.mkdirSync(UWP_ICON_CACHE_DIR, { recursive: true }); } catch (e) { /* ignore */ }

        const cacheFile = path.join(
          UWP_ICON_CACHE_DIR,
          crypto.createHash('md5').update(value).digest('hex') + '.txt'
        );

        try {
          if (fs.existsSync(cacheFile)) {
            const cached = fs.readFileSync(cacheFile, 'utf8').trim();
            if (cached.indexOf('data:image/') === 0) return resolve(cached);
            if (cached === '__none__') return resolve(null);
          }
        } catch (e) { /* ignore */ }

        const logoPath = await resolveUwpIconPath(value);
        const dataUrl = logoPath ? await readImageAsDataUrl(logoPath) : null;

        try { fs.writeFileSync(cacheFile, dataUrl || '__none__', 'utf8'); } catch (e) { /* ignore */ }
        resolve(dataUrl);
      } catch (e) {
        resolve(null);
      }
    })();
  });
}

// ============================================================
// 扫描本机已安装应用
//   数据源：开始菜单（系统级 + 用户级）与桌面上的 .lnk
//   只保留能解析到真实存在 .exe 的快捷方式，按目标路径去重
// ============================================================

/**
 * @returns {Promise<Array<{name:string, targetPath:string, lnkPath:string, workingDirectory:string, arguments:string}>>}
 */
// 扫描结果缓存：30 分钟内直接复用，避免每次打开扫描窗口都重新枚举
const SCAN_CACHE_TTL = 30 * 60 * 1000;
let scanMemoryCache = null;

function getScanCacheFile() {
  return path.join(getUserDataDir(), 'scan-cache.json');
}

function readScanCache(now) {
  try {
    const file = getScanCacheFile();
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || !Array.isArray(parsed.apps)) return null;
    if (now - Number(parsed.timestamp || 0) > SCAN_CACHE_TTL) return null;
    return { timestamp: Number(parsed.timestamp), apps: parsed.apps };
  } catch (e) {
    return null;
  }
}

function writeScanCache(cache) {
  try {
    const dir = getUserDataDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getScanCacheFile(), JSON.stringify(cache), 'utf8');
  } catch (e) { /* ignore */ }
}

function scanInstalledApps(forceRefresh) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!IS_WIN) return resolve([]);

        const now = Date.now();

        // 命中缓存直接返回（forceRefresh 为 true 时强制重扫）
        if (!forceRefresh) {
          if (scanMemoryCache && now - scanMemoryCache.timestamp < SCAN_CACHE_TTL) {
            return resolve(scanMemoryCache.apps);
          }
          const cached = readScanCache(now);
          if (cached) {
            scanMemoryCache = cached;
            return resolve(cached.apps);
          }
        }

        // 顺序即优先级：系统级开始菜单名称最规范，其次用户开始菜单，最后桌面
        const rootCandidates = [];
        if (process.env.ProgramData) rootCandidates.push(path.join(process.env.ProgramData, 'Microsoft\\Windows\\Start Menu\\Programs'));
        if (process.env.APPDATA) rootCandidates.push(path.join(process.env.APPDATA, 'Microsoft\\Windows\\Start Menu\\Programs'));
        if (process.env.PUBLIC) rootCandidates.push(path.join(process.env.PUBLIC, 'Desktop'));
        if (process.env.USERPROFILE) rootCandidates.push(path.join(process.env.USERPROFILE, 'Desktop'));

        const roots = rootCandidates.filter((r) => r && pathExists(r));
        if (roots.length === 0) return resolve([]);

        const rootList = roots.map((r) => `'${r.replace(/'/g, "''")}'`).join(',');

        const script = [
          `$roots = @(${rootList})`,
          '$ws = New-Object -ComObject WScript.Shell',
          '$acc = New-Object System.Collections.ArrayList',
          '$seen = @{}',
          '$skip = "卸载|uninstall|帮助|help|readme|说明|网站|website|主页|homepage|许可证|license"',
          'foreach ($root in $roots) {',
          '  $files = Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue',
          '  foreach ($f in $files) {',
          '    try {',
          '      $sc = $ws.CreateShortcut($f.FullName)',
          '      $target = [string]$sc.TargetPath',
          '      if (-not $target) { continue }',
          '      if ([System.IO.Path]::GetExtension($target).ToLower() -ne ".exe") { continue }',
          '      if (-not [System.IO.File]::Exists($target)) { continue }',
          '      $name = [System.IO.Path]::GetFileNameWithoutExtension($f.Name)',
          '      if ($name -match $skip) { continue }',
          '      $tLower = $target.ToLower()',
          '      $argKey = [string]$sc.Arguments',
          '      $seenKey = $tLower + "|" + $argKey',
          '      if ($seen.ContainsKey($seenKey)) { continue }',
          '      $seen[$seenKey] = $true',
          '      $iconLoc = [string]$sc.IconLocation',
          '      if ($iconLoc) {',
          '        $iconLoc = $iconLoc.Trim().Replace(\'"\', "").Trim()',
          '        if ($iconLoc -match "^(.*),\\d+$") { $iconLoc = $matches[1] }',
          '        if (-not [System.IO.File]::Exists($iconLoc)) { $iconLoc = "" }',
          '      }',
          '      $null = $acc.Add([ordered]@{',
          '        name = $name',
          '        targetPath = $target',
          '        lnkPath = $f.FullName',
          '        workingDirectory = [string]$sc.WorkingDirectory',
          '        arguments = [string]$sc.Arguments',
          '        iconLocation = $iconLoc',
          '      })',
          '    } catch { }',
          '  }',
          '}',
          '',
          '# ---------- Windows 商店应用（shell:AppsFolder 里的 AUMID） ----------',
          '$uwpSeen = @{}',
          'try {',
          '  $shellObj = New-Object -ComObject Shell.Application',
          '  $appsFolder = $shellObj.Namespace("shell:AppsFolder")',
          '  if ($appsFolder) {',
          '    foreach ($app in $appsFolder.Items()) {',
          '      try {',
          '        $aumid = [string]$app.Path',
          '        if ($aumid -notmatch "^[A-Za-z0-9._-]+_[a-z0-9]{13}!") { continue }',
          '        if ($uwpSeen.ContainsKey($aumid)) { continue }',
          '        $dispName = [string]$app.Name',
          '        if ([string]::IsNullOrWhiteSpace($dispName)) { continue }',
          '        $uwpSeen[$aumid] = $true',
          '        $null = $acc.Add([ordered]@{',
          '          kind = "uwp"',
          '          name = $dispName',
          '          targetPath = $aumid',
          '          lnkPath = ""',
          '          workingDirectory = ""',
          '          arguments = ""',
          '          icon = ""',
          '        })',
          '      } catch { }',
          '    }',
          '  }',
          '} catch { }',
          '$result = $acc.ToArray()',
        ];

        const data = await runPowerShellJson(script.join('\r\n'), 45000);
        if (!data) return resolve([]);

        const arr = Array.isArray(data) ? data : [data];
        const apps = arr
          .filter((a) => a && a.name && a.targetPath)
          .map((a) => {
            if (a.kind === 'uwp') {
              return {
                kind: 'uwp',
                name: String(a.name).trim(),
                targetPath: String(a.targetPath),
                lnkPath: '',
                workingDirectory: '',
                arguments: '',
                iconLocation: '',
                icon: String(a.icon || ''),
              };
            }
            return {
              kind: 'app',
              name: String(a.name).trim(),
              targetPath: String(a.targetPath),
              lnkPath: String(a.lnkPath || ''),
              workingDirectory: String(a.workingDirectory || ''),
              arguments: String(a.arguments || ''),
              iconLocation: String(a.iconLocation || ''),
              icon: '',
            };
          })
          .filter((a) => a.name && (a.kind === 'uwp' || pathExists(a.targetPath)));

        apps.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

        const fresh = { timestamp: Date.now(), apps };
        scanMemoryCache = fresh;
        writeScanCache(fresh);

        resolve(apps);
      } catch (e) {
        resolve([]);
      }
    })();
  });
}

// ============================================================
// 启动
// ============================================================

/**
 * 启动目标（exe / lnk / 文件 / 文件夹 / URL）
 * @param {string} targetPath
 * @param {string} [args]
 * @param {string} [cwd] 工作目录
 * @returns {Promise<{success:boolean, error?:string}>} 保证 settle
 */
function launchTarget(targetPath, args, cwd) {
  return new Promise((resolve) => {
    try {
      if (!targetPath || typeof targetPath !== 'string') {
        return resolve({ success: false, error: '路径为空' });
      }

      // URL：交给默认浏览器（ShellExecute）
      if (/^https?:\/\//i.test(targetPath)) {
        execFile('cmd.exe', ['/c', 'start', '', targetPath], { timeout: 8000, windowsHide: true },
          (err) => resolve(err ? { success: false, error: err.message } : { success: true }));
        return;
      }

      if (!pathExists(targetPath)) {
        return resolve({ success: false, error: '路径不存在: ' + targetPath });
      }

      // 组装：start "" [/D "cwd"] "target" [args]
      const argv = ['/c', 'start', ''];
      if (cwd && pathExists(cwd)) argv.push('/D', cwd);
      argv.push(targetPath);
      if (args && args.trim()) {
        // 参数整体交给 cmd，避免被 Node 二次转义
        argv.push(...args.trim().split(/\s+/));
      }

      execFile('cmd.exe', argv, { timeout: 10000, windowsHide: true }, (err) => {
        if (!err) return resolve({ success: true });
        // 兜底：shell 打开
        execFile('explorer.exe', [targetPath], { timeout: 8000, windowsHide: true },
          (err2) => resolve(err2
            ? { success: false, error: (err2.message || '') + ' | ' + (err.message || '') }
            : { success: true }));
      });
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
}

// ============================================================
// 启动 Windows 商店应用（UWP / MSIX，通过 AUMID）
// ============================================================

/**
 * @param {string} aumid 形如 Microsoft.WindowsCalculator_8wekyb3d8bbwe!App
 * @returns {Promise<{success:boolean, error?:string}>} 保证 settle
 */
function launchShellApp(aumid) {
  return new Promise((resolve) => {
    try {
      if (!aumid || typeof aumid !== 'string') {
        return resolve({ success: false, error: 'AUMID 为空' });
      }
      const target = 'shell:AppsFolder\\' + aumid.trim();
      execFile('explorer.exe', [target], { timeout: 8000, windowsHide: true }, (err) => {
        // explorer.exe 有时返回非 0 但实际已启动，这里以能否调用为准
        resolve(err && err.killed
          ? { success: false, error: err.message }
          : { success: true });
      });
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
}

// ============================================================
// 独立数据文件
// ztools.dbStorage 存放在插件目录内，覆盖安装插件时会被一起清空，
// 因此这里额外在 %APPDATA%\WinLaunch\data.json 维护一份外部数据，
// 启动时优先读取它，覆盖安装后也能恢复。
// ============================================================

function getUserDataDir() {
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'WinLaunch');
}

function getUserDataFile() {
  return path.join(getUserDataDir(), 'data.json');
}

/**
 * 读取外部数据文件（同步，启动时调用）
 * 依次检查主文件与多份备份，返回「最新且有效」的一份：
 * 优先取有应用数据的最新快照，避免空数据快照掩盖真实数据。
 * @returns {string} JSON 文本；全部不存在或读取失败返回空串
 */
function readUserData() {
  const file = getUserDataFile();
  const candidates = [file, file + '.bak', file + '.bak2'];

  let newestWithItems = null; // { text, savedAt, count }
  let newestAny = null;       // { text, savedAt }

  for (let i = 0; i < candidates.length; i++) {
    try {
      const f = candidates[i];
      if (!fs.existsSync(f)) continue;
      const text = fs.readFileSync(f, 'utf8');
      if (!text || !text.trim()) continue;

      let parsed;
      try { parsed = JSON.parse(text); } catch (e) { continue; } // 跳过损坏快照
      if (!parsed || typeof parsed !== 'object') continue;

      const savedAt = Number(parsed.savedAt) || 0;
      const count = Array.isArray(parsed.items) ? parsed.items.length : 0;

      if (!newestAny || savedAt > newestAny.savedAt) {
        newestAny = { text, savedAt };
      }
      if (count > 0 && (!newestWithItems || savedAt > newestWithItems.savedAt)) {
        newestWithItems = { text, savedAt, count };
      }
    } catch (e) {
      // 尝试下一个候选
    }
  }

  const chosen = newestWithItems || newestAny;
  return chosen ? chosen.text : '';
}

/**
 * 写入外部数据文件（原子写 + 三代滚动备份）
 * @param {string} text JSON 文本
 * @returns {{success:boolean, error?:string, path?:string}}
 */
function writeUserData(text) {
  try {
    if (typeof text !== 'string' || !text) {
      return { success: false, error: '写入内容为空' };
    }
    const dir = getUserDataDir();
    fs.mkdirSync(dir, { recursive: true });

    const file = getUserDataFile();
    const tmp = file + '.' + Date.now().toString(36) + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');

    // 滚动保留两代历史快照：main -> .bak -> .bak2
    try {
      if (fs.existsSync(file + '.bak')) {
        fs.copyFileSync(file + '.bak', file + '.bak2');
      }
      if (fs.existsSync(file)) {
        fs.copyFileSync(file, file + '.bak');
      }
    } catch (e) {
      // 备份失败不影响主流程
    }

    fs.renameSync(tmp, file);
    return { success: true, path: file };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

/**
 * 删除外部数据文件及其全部备份（仅「重置所有数据」时调用）
 * @returns {{success:boolean, removed:number, error?:string}}
 */
function clearUserData() {
  const file = getUserDataFile();
  const targets = [file, file + '.bak', file + '.bak2'];
  let removed = 0;
  try {
    for (let i = 0; i < targets.length; i++) {
      try {
        if (fs.existsSync(targets[i])) {
          fs.unlinkSync(targets[i]);
          removed++;
        }
      } catch (e) { /* 单个文件删不掉继续下一个 */ }
    }
    return { success: true, removed };
  } catch (e) {
    return { success: false, removed, error: e.message };
  }
}

// ============================================================
// 导出
// ============================================================

// ============================================================
// 以管理员身份启动（触发 UAC）
// ============================================================

function launchAsAdmin(targetPath, args, cwd) {
  return new Promise((resolve) => {
    (async () => {
      try {
        if (!targetPath || typeof targetPath !== 'string') {
          return resolve({ success: false, error: '路径为空' });
        }
        if (!IS_WIN) return resolve({ success: false, error: '仅支持 Windows' });
        if (!pathExists(targetPath)) {
          return resolve({ success: false, error: '路径不存在: ' + targetPath });
        }

        const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
        let line = '$p = Start-Process -FilePath ' + q(targetPath);
        if (args && String(args).trim()) line += ' -ArgumentList ' + q(String(args).trim());
        if (cwd && pathExists(cwd)) line += ' -WorkingDirectory ' + q(cwd);
        line += ' -Verb RunAs -PassThru -ErrorAction Stop; if ($p) { Write-Output "OK" }';

        const r = await runPowerShell(line, { timeout: 30000 });
        if (r.ok && r.text.indexOf('OK') >= 0) {
          resolve({ success: true });
        } else {
          resolve({ success: false, error: r.stderr || '已取消提权或启动失败' });
        }
      } catch (e) {
        resolve({ success: false, error: e.message });
      }
    })();
  });
}

// ============================================================
// 清理图标缓存（EXE/快捷方式 + 网站 favicon）
// ============================================================

function clearIconCache() {
  try {
    let removed = 0;
    for (const dir of [ICON_CACHE_DIR, URL_ICON_CACHE_DIR]) {
      if (!dir) continue;
      try {
        if (fs.existsSync(dir)) {
          const files = fs.readdirSync(dir);
          removed += files.length;
          for (const f of files) {
            try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* ignore */ }
          }
        }
      } catch (e) { /* ignore */ }
    }
    return { success: true, removed };
  } catch (e) {
    return { success: false, removed: 0, error: e.message };
  }
}

window.winlaunchApi = {
  pathExists,
  isDirectory,
  getPathInfo,
  readDirectory,
  readImageAsDataUrl,
  getShortcutInfo,
  resolveShortcut,
  getAppDisplayName,
  findShortcutForTarget,
  getFileIcon,
  getUrlIcon,
  getUwpIcon,
  scanInstalledApps,
  launchTarget,
  launchAsAdmin,
  launchShellApp,
  clearIconCache,
  readUserData,
  writeUserData,
  clearUserData,
};
