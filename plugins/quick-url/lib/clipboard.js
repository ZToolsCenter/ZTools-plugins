'use strict';

var childProcess = require('node:child_process');

var CLI_TIMEOUT_MS = 2500;
var CLI_MAX_BUFFER = 1024 * 1024;

function runExecFile(execFileFn, command, args) {
  return new Promise(function (resolve) {
    try {
      execFileFn(
        command,
        args,
        {
          timeout: CLI_TIMEOUT_MS,
          windowsHide: true,
          encoding: 'utf8',
          maxBuffer: CLI_MAX_BUFFER
        },
        function (err, stdout) {
          if (err) {
            resolve({ ok: false, text: '' });
            return;
          }
          resolve({
            ok: true,
            text: typeof stdout === 'string' ? stdout : String(stdout || '')
          });
        }
      );
    } catch (e) {
      resolve({ ok: false, text: '' });
    }
  });
}

function getElectronModule(deps) {
  if (deps && Object.prototype.hasOwnProperty.call(deps, 'electron')) {
    return deps.electron;
  }
  try {
    return require('electron');
  } catch (e) {
    return null;
  }
}

async function tryNativeReader(fn) {
  if (typeof fn !== 'function') {
    return { supported: false, text: '' };
  }
  try {
    var result = await fn();
    if (typeof result === 'string') {
      return { supported: true, text: result };
    }
  } catch (e) {}
  return { supported: false, text: '' };
}

async function readViaOsClipboardCli(execFileFn, platform) {
  if (typeof execFileFn !== 'function') return '';

  if (platform === 'win32') {
    var winRes = await runExecFile(execFileFn, 'powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $t=Get-Clipboard -Raw; if ($null -ne $t) { [Console]::Out.Write($t) }'
    ]);
    return winRes.ok ? winRes.text : '';
  }

  if (platform === 'darwin') {
    var macRes = await runExecFile(execFileFn, 'pbpaste', []);
    return macRes.ok ? macRes.text : '';
  }

  if (platform === 'linux') {
    var linuxCommands = [
      ['wl-paste', ['--no-newline']],
      ['xclip', ['-selection', 'clipboard', '-o']],
      ['xsel', ['--clipboard', '--output']]
    ];
    for (var i = 0; i < linuxCommands.length; i++) {
      var res = await runExecFile(execFileFn, linuxCommands[i][0], linuxCommands[i][1]);
      if (res.ok) {
        if (res.text.trim()) return res.text;
        return res.text;
      }
    }
  }

  return '';
}

async function readClipboardText(deps) {
  var d = deps || {};
  var ztoolsApi = Object.prototype.hasOwnProperty.call(d, 'ztools')
    ? d.ztools
    : (typeof window !== 'undefined' && window.ztools ? window.ztools : null);
  var electronMod = getElectronModule(d);
  var nav = Object.prototype.hasOwnProperty.call(d, 'navigator')
    ? d.navigator
    : (typeof navigator !== 'undefined' ? navigator : null);
  var execFileFn = Object.prototype.hasOwnProperty.call(d, 'execFile')
    ? d.execFile
    : childProcess.execFile;
  var platform = d.platform || (typeof process !== 'undefined' ? process.platform : 'win32');

  var hasNativeReader = false;

  if (ztoolsApi && ztoolsApi.clipboard && typeof ztoolsApi.clipboard.readText === 'function') {
    var r1 = await tryNativeReader(function () {
      return ztoolsApi.clipboard.readText();
    });
    if (r1.supported) {
      if (r1.text.trim()) return r1.text;
      hasNativeReader = true;
    }
  }

  if (ztoolsApi && typeof ztoolsApi.getClipboardText === 'function') {
    var r2 = await tryNativeReader(function () {
      return ztoolsApi.getClipboardText();
    });
    if (r2.supported) {
      if (r2.text.trim()) return r2.text;
      hasNativeReader = true;
    }
  }

  if (electronMod && electronMod.clipboard && typeof electronMod.clipboard.readText === 'function') {
    var r3 = await tryNativeReader(function () {
      return electronMod.clipboard.readText();
    });
    if (r3.supported) {
      if (r3.text.trim()) return r3.text;
      hasNativeReader = true;
    }
  }

  if (!hasNativeReader && nav && nav.clipboard && typeof nav.clipboard.readText === 'function') {
    var r4 = await tryNativeReader(function () {
      return nav.clipboard.readText();
    });
    if (r4.supported) {
      if (r4.text.trim()) return r4.text;
      hasNativeReader = true;
    }
  }

  if (!hasNativeReader) {
    try {
      var cliText = await readViaOsClipboardCli(execFileFn, platform);
      if (typeof cliText === 'string' && cliText.trim()) {
        return cliText;
      }
    } catch (e) {}
  }

  return '';
}

module.exports = {
  readClipboardText: readClipboardText
};
