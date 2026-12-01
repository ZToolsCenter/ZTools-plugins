import type { ZToolsLaunchParam, ZToolsThemeInfo } from "../types/global";

const HISTORY_STORAGE_KEY = "qr_to_link_history_v1";
const MAX_HISTORY_ITEMS = 20;

export interface HistoryRecord {
  id: string;
  content: string;
  isUrl: boolean;
  label: string;
  createdAt: number;
}

/**
 * 判断当前是否运行在 ZTools 宿主环境中
 */
export function isInZTools(): boolean {
  return typeof window !== "undefined" && Boolean(window.ztools);
}

/**
 * 提示消息（ZTools 内走宿主 Toast，浏览器预览走 console 降级）
 */
export function notifyToast(message: string): void {
  if (window.ztools?.showToast) {
    void window.ztools.showToast(message);
  }
}

/**
 * 复制文本到系统剪贴板
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (window.ztools?.copyText) {
    return window.ztools.copyText(text);
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 使用系统默认浏览器打开链接
 */
export function openExternalUrl(url: string): boolean {
  if (window.ztools?.shellOpenExternal) {
    const res = window.ztools.shellOpenExternal(url);
    return Boolean(res?.success);
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

/**
 * 隐藏主窗口并将文本直接粘贴到前一个活动窗口
 */
export function pasteToPreviousWindow(text: string): boolean {
  if (window.ztools?.hideMainWindowPasteText) {
    return window.ztools.hideMainWindowPasteText(text);
  }
  return false;
}

/**
 * 调起 ZTools 原生桌面截屏，返回截图 Data URL
 */
export function triggerScreenCapture(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (!window.ztools?.screenCapture) {
      reject(new Error("当前不在 ZTools 环境中，请在 ZTools 内使用桌面截屏功能"));
      return;
    }

    let settled = false;
    window.ztools
      .screenCapture((imageDataUrl: string) => {
        settled = true;
        resolve(imageDataUrl || null);
      })
      .then(() => {
        // 用户按 Esc 取消截屏时回调可能不触发，Promise 结束时返回 null
        if (!settled) {
          settled = true;
          resolve(null);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
  });
}

/**
 * 读取本地图片文件为 Data URL（通过 preload 暴露的 Node fs 能力）
 */
export function readLocalImageFile(filePath: string): { dataUrl: string; fileName: string } {
  if (!window.qrServices?.readImageAsDataUrl) {
    throw new Error("未检测到 preload 本地文件能力");
  }
  return window.qrServices.readImageAsDataUrl(filePath);
}

/**
 * 打开系统文件选择对话框选取图片
 */
export function pickLocalImagePath(): string | null {
  if (!window.ztools?.showOpenDialog) {
    return null;
  }
  const paths = window.ztools.showOpenDialog({
    title: "选择包含二维码的图片",
    properties: ["openFile"],
    filters: [
      {
        name: "图片文件",
        extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"]
      }
    ]
  });
  return paths && paths.length > 0 ? paths[0] : null;
}

/**
 * 注册 ZTools 插件进入事件
 */
export function onZToolsEnter(handler: (param: ZToolsLaunchParam) => void): void {
  window.ztools?.onPluginEnter?.(handler);
}

/**
 * 监听深浅色主题变化并返回初始主题状态
 */
export function subscribeTheme(onChange: (isDark: boolean) => void): void {
  const apply = (info?: ZToolsThemeInfo) => {
    if (typeof info?.isDark === "boolean") {
      onChange(info.isDark);
      return;
    }
    if (window.ztools?.isDarkColors) {
      onChange(window.ztools.isDarkColors());
      return;
    }
    onChange(window.matchMedia("(prefers-color-scheme: dark)").matches);
  };

  apply(window.ztools?.getThemeInfo?.());
  window.ztools?.onThemeChange?.((info) => apply(info));
}

/**
 * 读取历史记录
 */
export function loadHistory(): HistoryRecord[] {
  try {
    if (window.ztools?.dbStorage) {
      const saved = window.ztools.dbStorage.getItem(HISTORY_STORAGE_KEY);
      return Array.isArray(saved) ? (saved as HistoryRecord[]) : [];
    }
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as HistoryRecord[]) : [];
  } catch {
    return [];
  }
}

/**
 * 保存历史记录（自动去重并保留最近 20 条）
 */
export function saveHistory(records: HistoryRecord[]): HistoryRecord[] {
  const deduped: HistoryRecord[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.content)) continue;
    seen.add(r.content);
    deduped.push(r);
    if (deduped.length >= MAX_HISTORY_ITEMS) break;
  }

  try {
    if (window.ztools?.dbStorage) {
      window.ztools.dbStorage.setItem(HISTORY_STORAGE_KEY, deduped);
    } else {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(deduped));
    }
  } catch {
    // 忽略存储异常
  }
  return deduped;
}

/**
 * 清空历史记录
 */
export function clearHistoryStorage(): void {
  try {
    if (window.ztools?.dbStorage) {
      window.ztools.dbStorage.removeItem(HISTORY_STORAGE_KEY);
    } else {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
    }
  } catch {
    // 忽略存储异常
  }
}
