/**
 * ztools 平台能力封装。
 *
 * 所有对 window.ztools / preload 的访问都收敛在这里：
 * - 浏览器里直接打开（vite dev 或普通浏览器）时自动降级，界面仍可完整走通；
 * - 调用方只拿到 { ok, ... } 结构，不需要关心底层实现差异。
 */

const ztools = typeof window !== "undefined" ? window.ztools : undefined;
const preload = typeof window !== "undefined" ? window.qrTool : undefined;

export const hasZtools = Boolean(ztools);

function memoryStorage() {
  const map = new Map();
  return {
    get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    set(key, value) {
      map.set(key, value);
    },
  };
}

/**
 * dbStorage 是对外唯一存储入口，统一转成同步的 get/set 适配器。
 * HistoryStore 只依赖这个最小接口。
 */
function createStorage() {
  if (ztools?.dbStorage) {
    return {
      get(key) {
        try {
          return ztools.dbStorage.getItem(key) ?? null;
        } catch {
          return null;
        }
      },
      set(key, value) {
        try {
          ztools.dbStorage.setItem(key, value);
        } catch {
          /* 存储失败不阻塞主流程 */
        }
      },
    };
  }

  if (typeof localStorage !== "undefined") {
    return {
      get(key) {
        try {
          const raw = localStorage.getItem(key);
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      },
      set(key, value) {
        try {
          localStorage.setItem(key, JSON.stringify(value));
        } catch {
          /* 忽略配额错误 */
        }
      },
    };
  }

  return memoryStorage();
}

async function copy(text) {
  const value = String(text ?? "");
  if (!value) return { ok: false, error: "没有可复制的内容" };

  if (ztools?.copyText) {
    try {
      ztools.copyText(value);
      return { ok: true };
    } catch {
      /* 继续尝试浏览器剪贴板 */
    }
  }

  try {
    await navigator.clipboard.writeText(value);
    return { ok: true };
  } catch {
    return { ok: false, error: "复制失败，请手动选择文本复制" };
  }
}

async function copyImage(dataUrl) {
  if (!dataUrl) return { ok: false, error: "没有可复制的图片" };

  if (ztools?.copyImage) {
    try {
      ztools.copyImage(dataUrl);
      return { ok: true };
    } catch {
      /* 继续尝试浏览器剪贴板 */
    }
  }

  try {
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      return { ok: false, error: "当前环境不支持复制图片" };
    }
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
    return { ok: true };
  } catch {
    return { ok: false, error: "复制图片失败，请改用保存 PNG" };
  }
}

/**
 * 通过 preload 落盘，浏览器环境回退为下载。
 * @param {string} dataUrl
 * @param {string} fileName
 * @returns {Promise<{ok: boolean, path?: string, canceled?: boolean, error?: string}>}
 */
async function savePng(dataUrl, fileName) {
  if (!dataUrl) return { ok: false, error: "没有可保存的图片" };

  if (ztools?.showSaveDialog && preload?.savePngFile) {
    const result = await ztools.showSaveDialog({
      title: "保存二维码",
      defaultPath: fileName,
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });

    if (!result) return { ok: false, canceled: true };
    const filePath = typeof result === "string" ? result : result.filePath;
    if (!filePath) return { ok: false, canceled: true };

    const saved = preload.savePngFile(filePath, dataUrl);
    return saved.ok ? { ok: true, path: saved.path } : { ok: false, error: saved.error };
  }

  download(dataUrl, fileName);
  return { ok: true, path: fileName };
}

function download(dataUrl, fileName) {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function readClipboardText() {
  try {
    return String(await navigator.clipboard.readText()) || "";
  } catch {
    return "";
  }
}

function openExternal(url) {
  const value = String(url || "").trim();
  if (!value) return false;

  if (ztools?.shellOpenExternal) {
    try {
      ztools.shellOpenExternal(value);
      return true;
    } catch {
      /* 回退到 window.open */
    }
  }

  window.open(value, "_blank", "noopener,noreferrer");
  return true;
}

function toast(message) {
  if (!message) return;
  if (ztools?.showToast) {
    try {
      ztools.showToast(message);
      return;
    } catch {
      /* 回退到页面提示 */
    }
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent("qr-tool:toast", { detail: message }));
  }
}

/**
 * 调整窗口高度（ztools 中按内容自适应高度）。
 * @param {number} height
 */
function setWindowHeight(height) {
  if (!ztools?.setExpendHeight) return;
  const value = Math.round(Number(height));
  if (!Number.isFinite(value) || value <= 0) return;
  try {
    ztools.setExpendHeight(value);
  } catch {
    /* 忽略 */
  }
}

/**
 * @param {(payload: { code?: string, type?: string, payload?: any }) => void} handler
 */
function onPluginEnter(handler) {
  if (!ztools?.onPluginEnter) return false;
  try {
    ztools.onPluginEnter(handler);
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取本地图片文件为 dataURL：优先 preload，其次 ztools.getPathForFile。
 * @param {File} file 从拖拽 / 文件选择得到的 File 对象
 */
async function readImageFile(file) {
  if (!file) return { ok: false, error: "没有选择文件" };

  if (preload?.readImageAsDataUrl) {
    const filePath = ztools?.getPathForFile ? ztools.getPathForFile(file) : "";
    if (filePath) {
      const result = preload.readImageAsDataUrl(filePath);
      if (result.ok) return result;
    }
  }

  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
    return dataUrl ? { ok: true, dataUrl } : { ok: false, error: "读取图片失败" };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

/**
 * 按路径读取图片，兼容 img 指令直接传文件路径的情况。
 * @param {string} filePath
 */
function readImageByPath(filePath) {
  if (!filePath || !preload?.readImageAsDataUrl) {
    return { ok: false, error: "当前环境无法读取本地图片" };
  }
  return preload.readImageAsDataUrl(filePath);
}

function getThemeInfo() {
  try {
    return ztools?.getThemeInfo?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * 主题同步：ztools 主题变化 + 系统 prefers-color-scheme 双通道，
 * 最终结果写到 <html data-theme="light|dark">，CSS 只依赖这一个开关。
 * @param {(theme: 'light'|'dark') => void} [onChange]
 */
function watchTheme(onChange) {
  const root = document.documentElement;

  const apply = (theme) => {
    const value = theme === "dark" ? "dark" : "light";
    root.dataset.theme = value;
    onChange?.(value);
  };

  const resolve = () => {
    const info = getThemeInfo();
    if (info?.shouldUseDarkColors) return "dark";
    if (info?.theme === "dark") return "dark";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };

  apply(resolve());

  try {
    ztools?.onThemeChange?.(() => apply(resolve()));
  } catch {
    /* 忽略 */
  }

  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => apply(resolve()));

  return () => apply(resolve());
}

export const bridge = {
  hasZtools,
  storage: createStorage(),
  copyText: copy,
  copyImage,
  savePng,
  download,
  readClipboardText,
  openExternal,
  toast,
  setWindowHeight,
  onPluginEnter,
  readImageFile,
  readImageByPath,
  watchTheme,
};
