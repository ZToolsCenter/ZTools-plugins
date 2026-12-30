'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');
const tls = require('node:tls');

// ZTools 3.3 uses Node 22.9, which predates tls.getCACertificates().
// Read only the Windows trust stores; never change them or relax verification.
const readRoots = String.raw`
$ErrorActionPreference = 'Stop'
function Read-Store($name, $location) {
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($name, $location)
    try {
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
        foreach ($cert in $store.Certificates) { [Convert]::ToBase64String($cert.RawData) }
    } finally { $store.Close() }
}
$blocked = @(Read-Store 'Disallowed' 'LocalMachine'; Read-Store 'Disallowed' 'CurrentUser')
Read-Store 'Root' 'LocalMachine'; Read-Store 'Root' 'CurrentUser'
$blocked | ForEach-Object { '!' + $_ }
`;

function loadWindowsRoots() {
  const windows = process.env.SystemRoot || 'C:\\Windows';
  if (!path.win32.isAbsolute(windows) || !/^[a-z]:\\/i.test(windows)) return Promise.reject(new Error('Windows root directory is invalid.'));
  const exe = path.win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(readRoots, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 6000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
        if (error) { reject(error); return; }
        const normalize = pem => pem.replace(/-----[^\n]+-----|\s/g, '');
        const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        if (lines.some(line => !/^!?[A-Za-z0-9+/]+={0,2}$/.test(line))) { reject(new Error('Unexpected Windows certificate store output.')); return; }
        const blocked = new Set(lines.filter(line => line.startsWith('!')).map(line => line.slice(1)));
        const roots = [...new Set([...tls.rootCertificates.map(normalize), ...lines.filter(line => !line.startsWith('!'))])];
        resolve(roots.filter(root => !blocked.has(root)).map(data =>
          `-----BEGIN CERTIFICATE-----\n${data.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`));
      });
  });
}

function createTrustLoader({ platform = process.platform, getSystem = tls.getCACertificates, readWindows = loadWindowsRoots } = {}) {
  let cached;
  return function loadTrust() {
    if (cached) return cached;
    cached = Promise.resolve().then(async () => {
      if (typeof getSystem === 'function') return Object.freeze([...new Set([...tls.rootCertificates, ...getSystem('system')])]);
      if (platform !== 'win32') return tls.rootCertificates;
      try {
        return Object.freeze(await readWindows());
      } catch {
        cached = undefined;
        return tls.rootCertificates;
      }
    });
    return cached;
  };
}

function isCertificateError(code) {
  return typeof code === 'string' && /CERT|TLS|SSL|SELF_SIGNED|ISSUER|UNABLE_TO_VERIFY_LEAF_SIGNATURE/i.test(code);
}

module.exports = { createTrustLoader, loadTrust: createTrustLoader(), isCertificateError };
