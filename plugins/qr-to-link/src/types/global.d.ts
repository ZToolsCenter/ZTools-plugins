export interface QrServices {
  readImageAsDataUrl(filePath: string): {
    dataUrl: string;
    fileName: string;
  };
}

export interface ZToolsLaunchParam {
  code: string;
  type: string;
  payload: unknown;
}

export interface ZToolsThemeInfo {
  isDark?: boolean;
  primaryColor?: string;
  customColor?: string;
}

export interface ZToolsApi {
  onPluginEnter?: (cb: (param: ZToolsLaunchParam) => void) => void;
  onPluginOut?: (cb: (isKill: boolean) => void) => void;
  screenCapture?: (cb: (image: string, bounds?: Record<string, number>) => void) => Promise<void>;
  copyText?: (text: string) => boolean;
  shellOpenExternal?: (url: string) => { success: boolean; error?: string };
  hideMainWindow?: (isRestorePreWindow?: boolean) => Promise<boolean>;
  showMainWindow?: () => Promise<boolean>;
  hideMainWindowPasteText?: (text: string) => boolean;
  showToast?: (message: string, options?: Record<string, unknown>) => Promise<unknown>;
  showOpenDialog?: (options: Record<string, unknown>) => string[] | undefined;
  getPathForFile?: (file: File) => string;
  isDarkColors?: () => boolean;
  getThemeInfo?: () => ZToolsThemeInfo;
  onThemeChange?: (cb: (info: ZToolsThemeInfo) => void) => void;
  dbStorage?: {
    getItem: (key: string) => unknown;
    setItem: (key: string, value: unknown) => void;
    removeItem: (key: string) => void;
  };
}

declare global {
  interface Window {
    qrServices?: QrServices;
    ztools?: ZToolsApi;
  }
}

export {};
