import { loadRecent, loadRecentDetailed } from './src/loader/vscode-stable';
import { openInVSCode, configureWindowsCodeExecutable } from './src/launcher/vscode-stable';
import type { RecentItem, OpenResult } from './src/types';
import type { LoadDiagnostic } from './src/loader/vscode-stable';

// 类型补丁，前端可用
declare global {
  interface Window {
    recentApi: {
      platform: NodeJS.Platform;
      list(): Promise<RecentItem[]>;
      open(item: RecentItem): Promise<OpenResult>;
      diagnose(): Promise<{ items: RecentItem[]; diag: LoadDiagnostic }>;
      configureWindowsExecutable(): Promise<{ ok: boolean; canceled?: boolean; path?: string; reason?: string }>;
    };
    Fuse: any;
  }
}

(window as any).recentApi = {
  platform: process.platform,
  list: () => loadRecent(),
  open: (item: RecentItem) => openInVSCode(item),
  diagnose: () => loadRecentDetailed(),
  // 同步返回：唯一一次弹窗由用户点按钮触发
  configureWindowsExecutable: async () => configureWindowsCodeExecutable(),
};

// fuse.js 转发给前端（前端不能 require）。fuse.js v7 commonjs 入口暴露 default。
const FuseModule = require('fuse.js');
(window as any).Fuse = FuseModule.default ?? FuseModule;
