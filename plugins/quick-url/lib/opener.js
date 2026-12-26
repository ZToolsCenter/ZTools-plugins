'use strict';

var childProcess = require('node:child_process');
var fs = require('node:fs');
var UrlParser = require('./url-parser');

var ALLOWED_OPEN_SCHEMES = new Set([
  'http:',
  'https:',
  'file:',
  'ftp:',
  'view-source:',
  'chrome:',
  'edge:',
  'brave:',
  'vivaldi:',
  'arc:',
  'opera:',
  'firefox:',
  'about:'
]);

function expandWinEnvVars(input, env) {
  var envMap = env || (typeof process !== 'undefined' && process.env ? process.env : {});
  return String(input || '').replace(/%([^%]+)%/g, function (full, name) {
    if (Object.prototype.hasOwnProperty.call(envMap, name)) {
      return envMap[name];
    }
    var upper = name.toUpperCase();
    var keys = Object.keys(envMap);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toUpperCase() === upper) {
        return envMap[keys[i]];
      }
    }
    return full;
  });
}

function extractExecutableFromRegCommand(commandLine, env) {
  if (typeof commandLine !== 'string') return '';
  var trimmed = commandLine.trim();
  if (!trimmed) return '';

  var candidate = '';
  if (trimmed.startsWith('"')) {
    var endQuote = trimmed.indexOf('"', 1);
    if (endQuote > 1) {
      candidate = trimmed.slice(1, endQuote);
    }
  } else {
    var exeMatch = trimmed.match(/^(.+?\.exe)(?=\s|$)/i);
    if (exeMatch) {
      candidate = exeMatch[1];
    } else {
      candidate = trimmed.split(/\s+/)[0];
    }
  }

  if (!candidate) return '';
  return expandWinEnvVars(candidate.trim(), env);
}

function queryRegistryValue(execFileSyncFn, keyPath, valueName) {
  try {
    var args = ['query', keyPath];
    if (valueName) {
      args.push('/v', valueName);
    } else {
      args.push('/ve');
    }
    var stdout = execFileSyncFn('reg.exe', args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000
    });
    if (!stdout) return '';
    var lines = stdout.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      var m = line.match(/^[^\s]+\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i);
      if (m && m[1]) {
        return m[1].trim();
      }
      // Handle (Default) / (默认)
      var defMatch = line.match(/^\([^)]+\)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i);
      if (defMatch && defMatch[1]) {
        return defMatch[1].trim();
      }
    }
  } catch (e) {}
  return '';
}

function resolveWindowsDefaultBrowser(deps) {
  var execFileSyncFn = (deps && deps.execFileSync) || childProcess.execFileSync;
  var existsSyncFn = (deps && deps.existsSync) || fs.existsSync;
  var env = (deps && deps.env) || process.env;

  var progIdKeys = [
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoiceLatest\\ProgId',
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoiceLatest\\ProgId',
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice'
  ];

  var progId = '';
  for (var i = 0; i < progIdKeys.length; i++) {
    var found = queryRegistryValue(execFileSyncFn, progIdKeys[i], 'ProgId');
    if (found) {
      progId = found;
      break;
    }
  }

  var commandKeys = [];
  if (progId) {
    commandKeys.push('HKCR\\' + progId + '\\shell\\open\\command');
  }
  commandKeys.push('HKCR\\https\\shell\\open\\command');
  commandKeys.push('HKCR\\http\\shell\\open\\command');

  for (var j = 0; j < commandKeys.length; j++) {
    var cmdLine = queryRegistryValue(execFileSyncFn, commandKeys[j], '');
    var exePath = extractExecutableFromRegCommand(cmdLine, env);
    if (exePath && (!existsSyncFn || existsSyncFn(exePath))) {
      return exePath;
    }
  }

  return '';
}

function extractScheme(openUrl) {
  var m = String(openUrl || '').trim().match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/);
  return m ? m[1].toLowerCase() : '';
}

function spawnDetached(spawnFn, command, args) {
  try {
    var child = spawnFn(command, args, {
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    if (child && typeof child.unref === 'function') {
      child.unref();
    }
    return true;
  } catch (e) {
    return false;
  }
}

function openInDefaultBrowser(targetInput, deps) {
  var d = deps || {};
  var platform = d.platform || (typeof process !== 'undefined' ? process.platform : 'win32');
  var existsSyncFn = d.existsSync || fs.existsSync;
  var spawnFn = d.spawn || childProcess.spawn;
  var ztoolsApi = d.ztools || (typeof window !== 'undefined' ? window.ztools : null);

  var parsed = typeof targetInput === 'string'
    ? UrlParser.parseBrowserTarget(targetInput, d.parserOptions)
    : targetInput;

  if (!parsed || !parsed.ok || !parsed.openUrl) {
    return { ok: false, error: '无法识别为可打开的网址或本地网页路径' };
  }

  var openUrl = parsed.openUrl;
  var scheme = extractScheme(openUrl);
  if (!ALLOWED_OPEN_SCHEMES.has(scheme)) {
    return { ok: false, error: '不支持或存在安全风险的协议：' + (scheme || '未知') };
  }

  // Validate local non-UNC file existence before launching
  var localPath = parsed.localPath || '';
  if (parsed.kind === 'local-file' && localPath && !localPath.startsWith('\\\\')) {
    try {
      if (existsSyncFn && !existsSyncFn(localPath)) {
        return { ok: false, error: '本地文件不存在：' + localPath };
      }
    } catch (e) {}
  }

  var isLocalOrInternal = scheme === 'file:' || parsed.kind === 'browser-internal';

  // For local files and internal browser pages on Windows, launch the OS default HTTPS browser directly
  // so .html files open in the browser even when associated with VS Code or another editor.
  if (isLocalOrInternal && platform === 'win32') {
    var browserExe = resolveWindowsDefaultBrowser(d);
    if (browserExe && spawnDetached(spawnFn, browserExe, [openUrl])) {
      return { ok: true, method: 'windows-default-browser', openUrl: openUrl, browserExe: browserExe };
    }
  }

  if (isLocalOrInternal && platform === 'darwin') {
    if (spawnDetached(spawnFn, 'open', [openUrl])) {
      return { ok: true, method: 'macos-open', openUrl: openUrl };
    }
  }

  if (isLocalOrInternal && platform === 'linux') {
    if (spawnDetached(spawnFn, 'xdg-open', [openUrl])) {
      return { ok: true, method: 'xdg-open', openUrl: openUrl };
    }
  }

  // Standard web URLs (and fallback for local files)
  if (ztoolsApi && typeof ztoolsApi.shellOpenExternal === 'function') {
    try {
      ztoolsApi.shellOpenExternal(openUrl);
      return { ok: true, method: 'ztools-shellOpenExternal', openUrl: openUrl };
    } catch (e) {}
  }

  if (platform === 'win32') {
    var fallbackExe = resolveWindowsDefaultBrowser(d);
    if (fallbackExe && spawnDetached(spawnFn, fallbackExe, [openUrl])) {
      return { ok: true, method: 'windows-default-browser-fallback', openUrl: openUrl, browserExe: fallbackExe };
    }
  } else if (platform === 'darwin') {
    if (spawnDetached(spawnFn, 'open', [openUrl])) {
      return { ok: true, method: 'macos-open-fallback', openUrl: openUrl };
    }
  } else if (platform === 'linux') {
    if (spawnDetached(spawnFn, 'xdg-open', [openUrl])) {
      return { ok: true, method: 'xdg-open-fallback', openUrl: openUrl };
    }
  }

  if (parsed.kind === 'local-file' && localPath && ztoolsApi && typeof ztoolsApi.shellOpenPath === 'function') {
    try {
      ztoolsApi.shellOpenPath(localPath);
      return { ok: true, method: 'ztools-shellOpenPath', openUrl: openUrl };
    } catch (e2) {}
  }

  return { ok: false, error: '未能调用系统默认浏览器打开该链接' };
}

module.exports = {
  ALLOWED_OPEN_SCHEMES: ALLOWED_OPEN_SCHEMES,
  extractExecutableFromRegCommand: extractExecutableFromRegCommand,
  resolveWindowsDefaultBrowser: resolveWindowsDefaultBrowser,
  openInDefaultBrowser: openInDefaultBrowser
};
