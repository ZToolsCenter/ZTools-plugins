'use strict';

const fs = require('node:fs');
const { execFile } = require('node:child_process');
const path = require('node:path');

// The native helper runs in a fresh STA process, rather than the Electron
// renderer. RecycleItem can only recycle; do not substitute RemoveItem or a
// delete API with optional recycling. All arguments enter as data, not code.
const command = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class SkillStackRecycle {
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")]
    private interface IShellItem {
        [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out ITransferSource source);
        [PreserveSig] int GetParent(out IShellItem parent);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("00ADB003-BDE9-45C6-8E29-D09F9353E108")]
    private interface ITransferSource {
        // Leave the earlier vtable slots in their SDK order; only RecycleItem is called.
        void Advise();
        void Unadvise();
        void SetProperties();
        void OpenItem();
        void MoveItem();
        [PreserveSig] int RecycleItem(IShellItem item, IShellItem destination, uint flags, out IShellItem recycled);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
    [DllImport("shell32.dll", ExactSpelling = true)]
    private static extern int SHGetKnownFolderIDList(ref Guid folder, uint flags, IntPtr token, out IntPtr pidl);
    [DllImport("shell32.dll", ExactSpelling = true)]
    private static extern int SHCreateItemFromIDList(IntPtr pidl, ref Guid iid, out IShellItem item);

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfo {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo information);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder name, uint size, uint flags);

    private static void Check(int hr, string operation) {
        if (hr != 0) throw new InvalidOperationException(operation + " (0x" + hr.ToString("X8") + ")");
    }

    private static void Verify(string path, ulong volume, ulong index) {
        // FILE_READ_ATTRIBUTES; all shares including delete; OPEN_EXISTING;
        // FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS.
        using (SafeFileHandle handle = CreateFileW(path, 0x80, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
            FileInfo data;
            StringBuilder finalPath = new StringBuilder(32768);
            uint length = handle.IsInvalid ? 0 : GetFinalPathNameByHandleW(handle, finalPath, (uint)finalPath.Capacity, 0);
            if (length == 0 || length >= finalPath.Capacity ||
                !String.Equals(finalPath.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase) ||
                !GetFileInformationByHandle(handle, out data) || (data.Attributes & 0x410) != 0x10 ||
                data.Volume != volume || (((ulong)data.IndexHigh << 32) | data.IndexLow) != index) {
                throw new InvalidOperationException("The recycle target changed or cannot be verified.");
            }
        }
    }

    public static void Recycle(string path, string volume, string inode, string parentVolume, string parentInode) {
        Guid iid = typeof(IShellItem).GUID;
        Guid transferIid = typeof(ITransferSource).GUID;
        Guid transferHandler = new Guid("D5E346A1-F753-4932-B403-4574800E2498"); // BHID_Transfer
        Guid recycleBin = new Guid("B7534046-3ECB-4C18-BE4E-64CD4CB7D6AC"); // FOLDERID_RecycleBinFolder
        IShellItem item, parent, bin, recycled;
        ITransferSource source;
        IntPtr pidl;
        Check(SHGetKnownFolderIDList(ref recycleBin, 0, IntPtr.Zero, out pidl), "Locate Recycle Bin");
        try { Check(SHCreateItemFromIDList(pidl, ref iid, out bin), "Open Recycle Bin"); }
        finally { Marshal.FreeCoTaskMem(pidl); }
        Check(SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item), "Open recycle target");
        Check(item.GetParent(out parent), "Open target parent");
        Check(parent.BindToHandler(IntPtr.Zero, ref transferHandler, ref transferIid, out source), "Bind recycle source");
        Verify(Path.GetDirectoryName(path), UInt64.Parse(parentVolume), UInt64.Parse(parentInode));
        Verify(path, UInt64.Parse(volume), UInt64.Parse(inode));
        int result = source.RecycleItem(item, bin, 0, out recycled);
        // COPYENGINE_S_DONT_PROCESS_CHILDREN: the directory was moved as one item.
        if (result != 0x00270008) Check(result, "Recycle Skill folder");
        if (recycled == null) throw new InvalidOperationException("Windows did not confirm a Recycle Bin entry.");
    }
}
'@
  [SkillStackRecycle]::Recycle($env:SKILLSTACK_RECYCLE_PATH, $env:SKILLSTACK_RECYCLE_DEV, $env:SKILLSTACK_RECYCLE_INO,
    $env:SKILLSTACK_RECYCLE_PARENT_DEV, $env:SKILLSTACK_RECYCLE_PARENT_INO)
  [Console]::WriteLine('skillstack-recycled')
} catch {
  [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
  exit 1
}
`, 'utf16le').toString('base64');

const win = path.win32;
const localPath = filename => typeof filename === 'string' && /^[a-z]:\\[^\\]/i.test(filename) &&
  !filename.endsWith('\\') && !/[:*?"<>|/\u0000-\u001f]/.test(filename.slice(2)) && win.normalize(filename) === filename;

function identifyDirectory(filename) {
  const stat = fs.lstatSync(filename, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino <= 0n ||
      win.relative(fs.realpathSync.native(filename), filename) !== '') {
    throw new Error('回收目标目录已变化或无法安全确认。');
  }
  return stat;
}

function snapshot(filename) {
  const item = identifyDirectory(filename);
  const parent = identifyDirectory(win.dirname(filename));
  return [item.dev, item.ino, parent.dev, parent.ino];
}

function recycleOnWindows(filename, identity) {
  const systemRoot = process.env.SystemRoot;
  if (!localPath(systemRoot) || !localPath(filename) || !Array.isArray(identity) || identity.length !== 4 ||
      identity.some(value => typeof value !== 'bigint' || value < 0n)) {
    throw new Error('Windows 回收站助手的运行环境无效。');
  }
  const executable = win.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const [dev, ino, parentDev, parentIno] = identity.map(String);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^SKILLSTACK_RECYCLE_/i.test(key)));
  return new Promise((resolve, reject) => {
    execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command], {
      cwd: systemRoot, windowsHide: true, shell: false, timeout: 30000, maxBuffer: 64 * 1024,
      env: { ...env, SKILLSTACK_RECYCLE_PATH: filename, SKILLSTACK_RECYCLE_DEV: dev, SKILLSTACK_RECYCLE_INO: ino,
        SKILLSTACK_RECYCLE_PARENT_DEV: parentDev, SKILLSTACK_RECYCLE_PARENT_INO: parentIno }
    }, (failure, stdout, stderr) => {
      if (failure || stdout.trim() !== 'skillstack-recycled') {
        const detail = String(stderr || '').trim().slice(0, 500);
        reject(new Error(`Windows 回收站未确认移入${detail ? `：${detail}` : '。'}`, { cause: failure }));
      } else resolve();
    });
  });
}

const electronInitializationError = 'Failed to create FileOperation instance';

function withWindowsRecycleFallback(trash, { platform = process.platform, identify = snapshot, recycle = recycleOnWindows } = {}) {
  if (typeof trash !== 'function') return trash;
  if (platform !== 'win32') return filename => trash(filename);
  return async (filename, verifyFallback) => {
    let expected;
    if (localPath(filename)) {
      try { expected = identify(filename); }
      catch { /* Unsupported/unverifiable path: keep Electron behavior, with no fallback. */ }
    }
    try { return await trash(filename); }
    catch (cause) {
      // Electron emitted this before queuing an operation. Do not retry any
      // other failure: the shell may already have moved all or part of the item.
      if (!expected || (cause?.message !== electronInitializationError && cause?.message !== `${electronInitializationError}.`)) throw cause;
      await verifyFallback?.();
      let current;
      try { current = identify(filename); }
      catch { /* Missing, inaccessible, or replaced by a link. */ }
      if (!current || !expected.every((value, i) => current[i] === value)) {
        throw new Error('回收目标已变化或无法确认，未尝试备用回收。', { cause });
      }
      await recycle(filename, expected);
    }
  };
}

module.exports = { snapshot, recycleOnWindows, withWindowsRecycleFallback };
