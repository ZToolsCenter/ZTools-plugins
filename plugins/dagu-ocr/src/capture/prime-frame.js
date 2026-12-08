// 截图预抓帧：触发瞬间就向宿主申请画面，与覆盖层窗口创建/加载并行。
// 覆盖层直接取用这一帧，省掉「先出窗口、再采集」的串行等待。

import { captureDisplay } from './desktop-capture.js';

const PRIME_KEY_PREFIX = 'dagu-ocr-capture-';
// 主窗口隐藏后画面才会稳定，稍等一下再采集，避免把主窗口拍进冻帧。
const PRIME_DELAY_MS = 60;
// 覆盖层异常退出时兜底清理，避免大图长期占用 localStorage。
const PRIME_TTL_MS = 30000;

export function createPrimeKey() {
  return `${PRIME_KEY_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function localStorageOf(win) {
  try {
    return win?.localStorage || null;
  } catch {
    return null;
  }
}

// 返回抓到的帧；失败时写入标记，让覆盖层立刻自己采集而不是干等。
// publish:开发模式下额外把结果发到 vite 内存通道(localStorage 按 origin 隔离,
// http 主页面写下的帧 file:// 覆盖层读不到);正式版不传,行为与原来一致。
export async function primeCaptureFrame({ win, display, key, delayMs = PRIME_DELAY_MS, publish = null }) {
  const store = localStorageOf(win);
  if (!store || !key) return null;
  const cleanUp = () => {
    try {
      store.removeItem(key);
    } catch {
      // 存储不可用时忽略。
    }
  };
  const write = (payload) => {
    try {
      store.setItem(key, JSON.stringify(payload));
      setTimeout(cleanUp, PRIME_TTL_MS);
      return true;
    } catch (error) {
      console.warn('[capture] 预抓帧写入失败:', error);
      return false;
    }
  };
  try {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const startedAt = Date.now();
    const capture = await captureDisplay(win, display);
    const dataUrl = String(capture?.dataUrl || '');
    if (!dataUrl) throw new Error('未获取到屏幕画面');
    const payload = { dataUrl, pixelSize: capture.pixelSize, captureMs: Date.now() - startedAt };
    if (!write(payload)) {
      cleanUp();
      write({ failed: true });
    }
    if (publish && !(await publishPrimedFrame({ key, payload, ...publish }))) {
      console.warn('[capture] 预抓帧发布到开发通道失败,覆盖层将自行采集');
    }
    return capture;
  } catch (error) {
    console.warn('[capture] 预抓帧失败，覆盖层将自行采集:', error);
    write({ failed: true });
    if (publish) await publishPrimedFrame({ key, payload: { failed: true }, ...publish });
    return null;
  }
}

// 把预抓帧发布到开发通道(vite 内存)。endpoint 是主页面 origin(http://127.0.0.1:5173)。
export async function publishPrimedFrame({ key, payload, endpoint = '', fetch: doFetch = fetch }) {
  if (!key || !endpoint) return false;
  try {
    const response = await doFetch(`${endpoint.replace(/\/$/, '')}/@dagu-prime/${encodeURIComponent(key)}`, {
      method: 'POST',
      // 不带自定义头,保持简单请求,避免跨端预检。
      body: JSON.stringify(payload)
    });
    return response.ok;
  } catch {
    return false;
  }
}

// 覆盖层侧经开发通道读预抓帧:拿到即删;主窗口标记失败时立即返回,不消耗超时。
export async function readPrimedFrameViaFetch({ key, base, timeoutMs = 3000, intervalMs = 20, fetch: doFetch = fetch }) {
  if (!key || !base) return null;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await doFetch(`${base.replace(/\/$/, '')}/@dagu-prime/${encodeURIComponent(key)}`);
      if (response.ok) {
        const parsed = await response.json();
        if (parsed?.failed) return null;
        if (parsed?.dataUrl) return parsed;
      }
    } catch {
      // 通道暂不可达时继续轮询,直到超时。
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// 覆盖层侧读取预抓帧：拿到即删除；主窗口标记失败时立即返回，不消耗超时。
export async function readPrimedFrame({ win, key, timeoutMs = 3000, intervalMs = 20 }) {
  const store = localStorageOf(win);
  if (!store || !key) return null;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let raw = null;
    try {
      raw = store.getItem(key);
    } catch {
      return null;
    }
    if (raw) {
      try {
        store.removeItem(key);
      } catch {
        // 清理失败不影响本次使用。
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.dataUrl) return parsed;
      } catch {
        if (raw.startsWith('data:')) return { dataUrl: raw };
      }
      return null;
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
