<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { decodeQrFromDataUrl, type DecodedQrItem } from "./core/decoder";
import {
  clearHistoryStorage,
  copyToClipboard,
  isInZTools,
  loadHistory,
  notifyToast,
  onZToolsEnter,
  openExternalUrl,
  pasteToPreviousWindow,
  pickLocalImagePath,
  readLocalImageFile,
  saveHistory,
  subscribeTheme,
  triggerScreenCapture,
  type HistoryRecord
} from "./composables/useZTools";
import type { ZToolsLaunchParam } from "./types/global";

const inZTools = isInZTools();

// 图片与识别状态
const imageDataUrl = ref<string>("");
const imageSourceLabel = ref<string>("");
const imageWidth = ref<number>(0);
const imageHeight = ref<number>(0);
const results = ref<DecodedQrItem[]>([]);
const isDecoding = ref<boolean>(false);
const errorMessage = ref<string>("");
const isDragging = ref<boolean>(false);

// 交互高亮与复制反馈
const activeIndex = ref<number | null>(null);
const copiedKey = ref<string>("");
const showHistory = ref<boolean>(false);
const historyList = ref<HistoryRecord[]>(loadHistory());

const fileInputRef = ref<HTMLInputElement | null>(null);

let copiedTimer: number | null = null;

const hasImage = computed(() => Boolean(imageDataUrl.value));
const hasResults = computed(() => results.value.length > 0);

/**
 * 标记某条内容刚刚被复制，2 秒后自动清除提示状态
 */
function markCopied(key: string, toastText: string): void {
  copiedKey.value = key;
  notifyToast(toastText);
  if (copiedTimer) {
    window.clearTimeout(copiedTimer);
  }
  copiedTimer = window.setTimeout(() => {
    copiedKey.value = "";
  }, 1800);
}

/**
 * 将识别结果写入历史记录
 */
function appendHistory(items: DecodedQrItem[]): void {
  if (items.length === 0) return;
  const now = Date.now();
  const additions: HistoryRecord[] = items.map((item, idx) => ({
    id: `${now}-${idx}`,
    content: item.parsed.raw,
    isUrl: item.parsed.isOpenableUrl,
    label: item.parsed.label,
    createdAt: now
  }));
  historyList.value = saveHistory([...additions, ...historyList.value]);
}

/**
 * 核心解码入口：接收图片 Data URL 并更新结果面板
 */
async function processImageDataUrl(dataUrl: string, sourceLabel: string): Promise<void> {
  if (!dataUrl) return;
  imageDataUrl.value = dataUrl;
  imageSourceLabel.value = sourceLabel;
  errorMessage.value = "";
  results.value = [];
  activeIndex.value = null;
  showHistory.value = false;
  isDecoding.value = true;

  try {
    const decoded = await decodeQrFromDataUrl(dataUrl, 8);
    imageWidth.value = decoded.imageWidth;
    imageHeight.value = decoded.imageHeight;
    results.value = decoded.items;

    if (decoded.items.length === 0) {
      errorMessage.value = "未在图片中检测到清晰二维码，请尝试放大区域重新截屏或更换图片。";
      notifyToast("未检测到二维码");
    } else {
      appendHistory(decoded.items);
      notifyToast(`识别成功，共发现 ${decoded.items.length} 个二维码`);
    }
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : "二维码识别失败";
  } finally {
    isDecoding.value = false;
  }
}

/**
 * 触发桌面截屏识别
 */
async function handleScreenCapture(): Promise<void> {
  errorMessage.value = "";
  try {
    const capturedDataUrl = await triggerScreenCapture();
    if (!capturedDataUrl) {
      return;
    }
    await processImageDataUrl(capturedDataUrl, "桌面截屏");
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : "截屏失败";
  }
}

/**
 * 选择本地图片文件
 */
async function handlePickFile(): Promise<void> {
  if (inZTools) {
    const selectedPath = pickLocalImagePath();
    if (!selectedPath) return;
    try {
      const { dataUrl, fileName } = readLocalImageFile(selectedPath);
      await processImageDataUrl(dataUrl, fileName);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : "读取本地图片失败";
    }
    return;
  }
  fileInputRef.value?.click();
}

/**
 * 读取 File 对象为 Data URL
 */
function readFileObject(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

async function handleFileInputChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const dataUrl = await readFileObject(file);
    await processImageDataUrl(dataUrl, file.name);
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : "读取图片失败";
  }
}

/**
 * 处理拖放图片到窗口
 */
async function handleDrop(event: DragEvent): Promise<void> {
  event.preventDefault();
  isDragging.value = false;
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  if (file.type && !file.type.startsWith("image/")) {
    errorMessage.value = "请拖入图片格式文件（PNG / JPG / WebP / BMP 等）";
    return;
  }
  try {
    const dataUrl = await readFileObject(file);
    await processImageDataUrl(dataUrl, file.name || "拖入图片");
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : "读取拖入图片失败";
  }
}

/**
 * 处理 Ctrl+V 全局粘贴图片
 */
async function handleWindowPaste(event: ClipboardEvent): Promise<void> {
  const items = event.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (!file) continue;
      event.preventDefault();
      try {
        const dataUrl = await readFileObject(file);
        await processImageDataUrl(dataUrl, "剪贴板图片");
      } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : "读取剪贴板图片失败";
      }
      return;
    }
  }
}

/**
 * 复制单条二维码内容
 */
async function handleCopySingle(content: string, key: string): Promise<void> {
  const ok = await copyToClipboard(content);
  if (ok) {
    markCopied(key, "已复制到剪贴板");
  } else {
    errorMessage.value = "复制失败，请手动选中复制";
  }
}

/**
 * 批量复制全部识别结果（多码场景）
 */
async function handleCopyAll(): Promise<void> {
  if (results.value.length === 0) return;
  const combined = results.value.map((item) => item.parsed.raw).join("\n");
  const ok = await copyToClipboard(combined);
  if (ok) {
    markCopied("ALL", `已复制全部 ${results.value.length} 条结果`);
  }
}

/**
 * 浏览器打开安全链接
 */
function handleOpenUrl(url: string): void {
  openExternalUrl(url);
}

/**
 * 隐藏主窗口并粘贴到前一个活动窗口
 */
function handlePasteBack(content: string): void {
  const ok = pasteToPreviousWindow(content);
  if (!ok) {
    void handleCopySingle(content, `paste-${content}`);
  }
}

/**
 * 清空当前结果回到初始状态
 */
function handleClear(): void {
  imageDataUrl.value = "";
  imageSourceLabel.value = "";
  imageWidth.value = 0;
  imageHeight.value = 0;
  results.value = [];
  errorMessage.value = "";
  activeIndex.value = null;
}

/**
 * 清空历史记录
 */
function handleClearHistory(): void {
  clearHistoryStorage();
  historyList.value = [];
  notifyToast("已清空历史记录");
}

/**
 * 处理 ZTools 插件启动参数
 */
async function handlePluginEnter(param: ZToolsLaunchParam): Promise<void> {
  if (!param) return;

  // 1. 截屏扫码直达指令
  if (param.code === "qr-capture") {
    await handleScreenCapture();
    return;
  }

  // 2. 剪贴板粘贴图片触发（type === 'img'）
  if (param.type === "img" && typeof param.payload === "string" && param.payload.startsWith("data:")) {
    await processImageDataUrl(param.payload, "剪贴板图片");
    return;
  }

  // 3. 文件匹配触发（type === 'files'）
  if (param.type === "files" && Array.isArray(param.payload) && param.payload.length > 0) {
    const first = param.payload[0] as { path?: string } | string;
    const filePath = typeof first === "string" ? first : first?.path;
    if (filePath) {
      try {
        const { dataUrl, fileName } = readLocalImageFile(filePath);
        await processImageDataUrl(dataUrl, fileName);
      } catch (err) {
        errorMessage.value = err instanceof Error ? err.message : "读取文件失败";
      }
    }
  }
}

/**
 * 计算叠加在预览图上的标签字号，避免大图字太小或小图字太大
 */
const overlayFontSize = computed(() => {
  const base = Math.max(imageWidth.value, imageHeight.value);
  return Math.max(14, Math.min(34, Math.round(base * 0.03)));
});

const overlayStrokeWidth = computed(() => {
  const base = Math.max(imageWidth.value, imageHeight.value);
  return Math.max(2, Math.min(6, Math.round(base * 0.005)));
});

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

onMounted(() => {
  subscribeTheme((isDark) => {
    document.documentElement.classList.toggle("dark", isDark);
  });
  onZToolsEnter((param) => {
    void handlePluginEnter(param);
  });
  window.addEventListener("paste", handleWindowPaste);
});

onUnmounted(() => {
  window.removeEventListener("paste", handleWindowPaste);
  if (copiedTimer) {
    window.clearTimeout(copiedTimer);
  }
});
</script>

<template>
  <div
    class="app-shell"
    :class="{ dragging: isDragging }"
    @dragover.prevent="isDragging = true"
    @dragleave.self="isDragging = false"
    @drop="handleDrop"
  >
    <!-- 顶部工具栏 -->
    <header class="toolbar">
      <div class="brand">
        <span class="brand-badge">QR</span>
        <div>
          <h1 class="brand-title">二维码转链接</h1>
          <p class="brand-sub">支持桌面截屏、粘贴、拖入图片及单图多码识别</p>
        </div>
      </div>

      <div class="toolbar-actions">
        <button class="btn btn-primary" type="button" @click="handleScreenCapture">
          截屏识别
        </button>
        <button class="btn btn-secondary" type="button" @click="handlePickFile">
          选择图片
        </button>
        <button
          class="btn btn-ghost"
          :class="{ active: showHistory }"
          type="button"
          @click="showHistory = !showHistory"
        >
          历史 ({{ historyList.length }})
        </button>
        <button v-if="hasImage" class="btn btn-ghost" type="button" @click="handleClear">
          清空
        </button>
      </div>
    </header>

    <!-- 隐藏的文件选择器（用于非 ZTools 浏览器调试降级） -->
    <input
      ref="fileInputRef"
      type="file"
      accept="image/*"
      class="hidden-input"
      @change="handleFileInputChange"
    />

    <!-- 历史记录视图 -->
    <main v-if="showHistory" class="history-panel">
      <div class="panel-header">
        <h2>最近识别记录</h2>
        <div class="panel-header-actions">
          <button
            v-if="historyList.length > 0"
            class="btn btn-danger-ghost"
            type="button"
            @click="handleClearHistory"
          >
            清空历史
          </button>
          <button class="btn btn-secondary" type="button" @click="showHistory = false">
            返回面板
          </button>
        </div>
      </div>

      <div v-if="historyList.length === 0" class="empty-box">
        <p>暂无识别记录</p>
      </div>

      <ul v-else class="history-list">
        <li v-for="item in historyList" :key="item.id" class="history-item">
          <div class="history-meta">
            <span class="kind-tag" :class="item.isUrl ? 'is-url' : 'is-text'">
              {{ item.label }}
            </span>
            <span class="history-time">{{ formatTime(item.createdAt) }}</span>
          </div>
          <div class="history-content">{{ item.content }}</div>
          <div class="card-actions">
            <button
              class="btn btn-sm"
              :class="copiedKey === item.id ? 'btn-success' : 'btn-primary-soft'"
              type="button"
              @click="handleCopySingle(item.content, item.id)"
            >
              {{ copiedKey === item.id ? "已复制" : "复制" }}
            </button>
            <button
              v-if="item.isUrl"
              class="btn btn-sm btn-secondary"
              type="button"
              @click="handleOpenUrl(item.content)"
            >
              打开链接
            </button>
          </div>
        </li>
      </ul>
    </main>

    <!-- 空状态引导区 -->
    <main v-else-if="!hasImage" class="drop-empty">
      <div class="drop-card">
        <div class="drop-icon">⌘</div>
        <h2>截屏、粘贴或拖入包含二维码的图片</h2>
        <p class="drop-hint">
          支持单张图片同时识别多个二维码（3~5 个及以上），并在右侧面板中逐个选择复制或打开。
        </p>
        <div class="drop-actions">
          <button class="btn btn-primary btn-lg" type="button" @click="handleScreenCapture">
            截取桌面二维码
          </button>
          <button class="btn btn-secondary btn-lg" type="button" @click="handlePickFile">
            从本地选择图片
          </button>
        </div>
        <div class="shortcuts-tip">
          <span>快捷键提示：直接按 <kbd>Ctrl</kbd> + <kbd>V</kbd> 粘贴剪贴板图片，或直接拖拽图片到此窗口</span>
        </div>
        <p v-if="errorMessage" class="error-banner">{{ errorMessage }}</p>
      </div>
    </main>

    <!-- 主结果双栏面板 -->
    <main v-else class="workspace">
      <!-- 左侧：图片预览 + 多码序号标注层 -->
      <section class="preview-pane">
        <div class="pane-title">
          <span>原图预览</span>
          <span class="source-tag">{{ imageSourceLabel }}</span>
        </div>

        <div class="preview-stage">
          <div class="image-wrapper">
            <img :src="imageDataUrl" alt="待识别图片预览" class="preview-img" />
            <svg
              v-if="hasResults && imageWidth > 0 && imageHeight > 0"
              class="overlay-svg"
              :viewBox="`0 0 ${imageWidth} ${imageHeight}`"
              preserveAspectRatio="none"
            >
              <g
                v-for="item in results"
                :key="item.index"
                class="qr-box-group"
                :class="{ highlighted: activeIndex === item.index }"
                @mouseenter="activeIndex = item.index"
                @mouseleave="activeIndex = null"
                @click="handleCopySingle(item.parsed.raw, `item-${item.index}`)"
              >
                <rect
                  :x="item.bounds.x"
                  :y="item.bounds.y"
                  :width="item.bounds.width"
                  :height="item.bounds.height"
                  :stroke-width="overlayStrokeWidth"
                  rx="4"
                  class="qr-rect"
                />
                <rect
                  :x="item.bounds.x"
                  :y="Math.max(0, item.bounds.y - overlayFontSize * 1.45)"
                  :width="overlayFontSize * 2.1"
                  :height="overlayFontSize * 1.45"
                  rx="4"
                  class="qr-badge-bg"
                />
                <text
                  :x="item.bounds.x + overlayFontSize * 1.05"
                  :y="Math.max(0, item.bounds.y - overlayFontSize * 1.45) + overlayFontSize * 1.05"
                  :font-size="overlayFontSize"
                  text-anchor="middle"
                  class="qr-badge-text"
                >
                  #{{ item.index }}
                </text>
              </g>
            </svg>
          </div>
        </div>

        <p v-if="hasResults" class="preview-tip">
          提示：点击预览图中的二维码编号框也可直接复制对应内容
        </p>
      </section>

      <!-- 右侧：结果选择与操作面板 -->
      <section class="results-pane">
        <div class="pane-title">
          <span>
            识别结果
            <strong v-if="hasResults" class="count-pill">{{ results.length }} 个</strong>
          </span>
          <button
            v-if="results.length > 1"
            class="btn btn-sm"
            :class="copiedKey === 'ALL' ? 'btn-success' : 'btn-secondary'"
            type="button"
            @click="handleCopyAll"
          >
            {{ copiedKey === "ALL" ? "已全部复制" : "复制全部" }}
          </button>
        </div>

        <div v-if="isDecoding" class="state-box">
          <div class="spinner"></div>
          <p>正在识别图片中的二维码...</p>
        </div>

        <div v-else-if="errorMessage" class="state-box">
          <p class="error-text">{{ errorMessage }}</p>
          <button class="btn btn-primary" type="button" @click="handleScreenCapture">
            重新截屏识别
          </button>
        </div>

        <div v-else class="result-list">
          <article
            v-for="item in results"
            :key="item.index"
            class="result-card"
            :class="{ highlighted: activeIndex === item.index }"
            @mouseenter="activeIndex = item.index"
            @mouseleave="activeIndex = null"
          >
            <div class="card-top">
              <div class="card-badges">
                <span class="index-badge">#{{ item.index }}</span>
                <span class="kind-tag" :class="item.parsed.isOpenableUrl ? 'is-url' : 'is-text'">
                  {{ item.parsed.label }}
                </span>
                <span v-if="item.parsed.host" class="host-label">{{ item.parsed.host }}</span>
              </div>
            </div>

            <div class="card-content" :title="item.parsed.raw">
              {{ item.parsed.raw }}
            </div>

            <div class="card-actions">
              <button
                class="btn btn-sm"
                :class="copiedKey === `item-${item.index}` ? 'btn-success' : 'btn-primary'"
                type="button"
                @click="handleCopySingle(item.parsed.raw, `item-${item.index}`)"
              >
                {{ copiedKey === `item-${item.index}` ? "已复制" : "复制" }}
              </button>

              <button
                v-if="item.parsed.isOpenableUrl"
                class="btn btn-sm btn-secondary"
                type="button"
                @click="handleOpenUrl(item.parsed.raw)"
              >
                打开链接
              </button>

              <button
                v-if="inZTools"
                class="btn btn-sm btn-ghost"
                type="button"
                @click="handlePasteBack(item.parsed.raw)"
              >
                粘贴到原窗口
              </button>
            </div>
          </article>
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  transition: background-color 0.15s ease;
}

.app-shell.dragging {
  outline: 2px dashed var(--accent);
  outline-offset: -6px;
}

.hidden-input {
  display: none;
}

/* 顶部栏 */
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  background: var(--bg-card);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--accent);
  color: #ffffff;
  font-weight: 700;
  font-size: 13px;
  letter-spacing: 0.5px;
}

.brand-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.brand-sub {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* 按钮体系 */
.btn {
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  padding: 6px 12px;
  font-weight: 500;
  transition: all 0.15s ease;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.btn-lg {
  padding: 9px 18px;
  font-size: 13px;
}

.btn-sm {
  padding: 4px 10px;
  font-size: 12px;
}

.btn-primary {
  background: var(--accent);
  color: #ffffff;
}

.btn-primary:hover {
  background: var(--accent-hover);
}

.btn-primary-soft {
  background: var(--accent-soft);
  color: var(--accent);
}

.btn-primary-soft:hover {
  background: var(--accent);
  color: #ffffff;
}

.btn-secondary {
  background: var(--bg-subtle);
  color: var(--text-primary);
  border-color: var(--border-color);
}

.btn-secondary:hover {
  background: var(--bg-hover);
}

.btn-ghost {
  background: transparent;
  color: var(--text-secondary);
}

.btn-ghost:hover,
.btn-ghost.active {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.btn-success {
  background: var(--success);
  color: #ffffff;
}

.btn-danger-ghost {
  background: var(--danger-soft);
  color: var(--danger);
}

/* 空状态 */
.drop-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.drop-card {
  width: 100%;
  max-width: 540px;
  padding: 32px 28px;
  text-align: center;
  background: var(--bg-card);
  border: 1.5px dashed var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
}

.drop-icon {
  width: 48px;
  height: 48px;
  margin: 0 auto 12px;
  border-radius: 12px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.drop-card h2 {
  margin: 0 0 8px;
  font-size: 16px;
}

.drop-hint {
  margin: 0 0 20px;
  color: var(--text-secondary);
}

.drop-actions {
  display: flex;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
}

.shortcuts-tip {
  margin-top: 18px;
  font-size: 12px;
  color: var(--text-muted);
}

kbd {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-color);
  font-family: inherit;
  font-size: 11px;
}

.error-banner {
  margin: 14px 0 0;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}

/* 双栏工作区 */
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(260px, 1fr) minmax(300px, 1.15fr);
  gap: 12px;
  padding: 12px 16px 16px;
}

@media (max-width: 680px) {
  .workspace {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}

.preview-pane,
.results-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  padding: 12px;
  box-shadow: var(--shadow-sm);
}

.pane-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  font-weight: 600;
  font-size: 13px;
  flex-shrink: 0;
}

.source-tag {
  font-weight: 400;
  font-size: 11px;
  color: var(--text-muted);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count-pill {
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
}

/* 左侧预览与叠框 */
.preview-stage {
  flex: 1;
  min-height: 180px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-subtle);
  border-radius: var(--radius-sm);
  overflow: hidden;
  padding: 8px;
}

.image-wrapper {
  position: relative;
  display: inline-flex;
  max-width: 100%;
  max-height: 100%;
}

.preview-img {
  display: block;
  max-width: 100%;
  max-height: 360px;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 4px;
}

.overlay-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.qr-box-group {
  cursor: pointer;
}

.qr-rect {
  fill: rgba(37, 99, 235, 0.12);
  stroke: #2563eb;
  transition: all 0.15s ease;
}

.qr-badge-bg {
  fill: #2563eb;
  transition: all 0.15s ease;
}

.qr-badge-text {
  fill: #ffffff;
  font-weight: 700;
  user-select: none;
}

.qr-box-group.highlighted .qr-rect {
  fill: rgba(22, 163, 74, 0.2);
  stroke: #16a34a;
}

.qr-box-group.highlighted .qr-badge-bg {
  fill: #16a34a;
}

.preview-tip {
  margin: 8px 0 0;
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
}

/* 右侧结果列表 */
.result-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-right: 2px;
}

.result-card {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-color);
  background: var(--bg-page);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.result-card.highlighted {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.card-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.index-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--accent);
  color: #ffffff;
  font-weight: 700;
  font-size: 11px;
}

.kind-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
}

.kind-tag.is-url {
  background: var(--success-soft);
  color: var(--success);
}

.kind-tag.is-text {
  background: var(--bg-subtle);
  color: var(--text-secondary);
}

.host-label {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-content {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--text-primary);
  word-break: break-all;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 7px 9px;
  margin-bottom: 8px;
  max-height: 84px;
  overflow-y: auto;
  user-select: text;
}

.card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* 加载与报错状态 */
.state-box {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 20px;
  text-align: center;
  color: var(--text-secondary);
}

.error-text {
  margin: 0;
  color: var(--danger);
}

.spinner {
  width: 24px;
  height: 24px;
  border: 2.5px solid var(--border-color);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* 历史面板 */
.history-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 16px 16px;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.panel-header h2 {
  margin: 0;
  font-size: 14px;
}

.panel-header-actions {
  display: flex;
  gap: 8px;
}

.empty-box {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  background: var(--bg-card);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-color);
}

.history-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.history-item {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
}

.history-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.history-time {
  font-size: 11px;
  color: var(--text-muted);
}

.history-content {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  word-break: break-all;
  margin-bottom: 8px;
}
</style>
