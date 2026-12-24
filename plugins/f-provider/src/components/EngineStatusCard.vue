<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ZPopover } from 'ztools-ui'
import UiIcon from './UiIcon.vue'
import { useNativeEngine } from '../composables/useNativeEngine'
import { useLatexEngine } from '../composables/useLatexEngine'
import { useRapidOcrEngine } from '../composables/useRapidOcrEngine'

/**
 * 引擎状态卡片:把 checking/missing/downloading/extracting/error/ready
 * 六个态集中渲染,给「引擎管理」与「识别页」共用。
 *
 * 通过 engineKind 切换「微信 OCR」「LaTeX 公式」「RapidOCR」三套独立的服务调用,
 * 三引擎落盘与状态完全隔离,互不干扰。
 *
 * useNativeEngine/useLatexEngine/useRapidOcrEngine 已是模块级单例:卡片与父组件
 * (及所有调用方)共享同一份进度 ref 与进行中下载 Promise。切换 tab 卸载组件不会
 * 丢失下载进度,重新挂载仍读到同一份状态;下载进行中时 check 会被跳过,不会被
 * 文件存在性检查覆盖。下载/删除等动作通过事件上抛,由父组件决定是否联动刷新。
 */
const props = withDefaults(
  defineProps<{
    /** 是否允许在就绪态展示「重新下载 / 删除」操作 */
    showActions?: boolean
    /** 引擎类型：wechat 微信 OCR / latex LaTeX 公式 / rapid RapidOCR */
    engineKind?: 'wechat' | 'latex' | 'rapid'
  }>(),
  { showActions: true, engineKind: 'wechat' }
)

const emit = defineEmits<{
  (e: 'downloaded'): void
  (e: 'removed'): void
}>()

const wechat = useNativeEngine()
const latex = useLatexEngine()
const rapid = useRapidOcrEngine()

// 按引擎类型统一的状态视图（模板只感知 state/version/... 等统一字段）
const source = computed(() => {
  if (props.engineKind === 'latex') {
    return {
      state: latex.latexState.value,
      version: latex.latexVersion.value,
      missing: latex.latexMissing.value,
      error: latex.latexError.value,
      ready: latex.latexReady.value,
      busy: latex.isBusy.value,
      percent: latex.downloadPercent.value,
      loaded: latex.downloadLoaded.value,
      total: latex.downloadTotal.value,
      check: latex.checkLatex,
      download: latex.downloadLatex,
      cancel: latex.cancelLatex,
      remove: latex.removeLatex
    }
  }
  if (props.engineKind === 'rapid') {
    return {
      state: rapid.rapidState.value,
      version: rapid.rapidVersion.value,
      missing: rapid.rapidMissing.value,
      error: rapid.rapidError.value,
      ready: rapid.rapidReady.value,
      busy: rapid.isBusy.value,
      percent: rapid.downloadPercent.value,
      loaded: rapid.downloadLoaded.value,
      total: rapid.downloadTotal.value,
      check: rapid.checkRapid,
      download: rapid.downloadRapid,
      cancel: rapid.cancelRapid,
      remove: rapid.removeRapid
    }
  }
  return {
    state: wechat.nativeState.value,
    version: wechat.nativeVersion.value,
    missing: wechat.nativeMissing.value,
    error: wechat.nativeError.value,
    ready: wechat.nativeReady.value,
    busy: wechat.isBusy.value,
    percent: wechat.downloadPercent.value,
    loaded: wechat.downloadLoaded.value,
    total: wechat.downloadTotal.value,
    check: wechat.checkNative,
    download: wechat.downloadNative,
    cancel: wechat.cancelNative,
    remove: wechat.removeNative
  }
})

const state = computed(() => source.value.state)
const version = computed(() => source.value.version)
const missing = computed(() => source.value.missing)
const error = computed(() => source.value.error)
const busy = computed(() => source.value.busy)
const percent = computed(() => source.value.percent)
const loaded = computed(() => source.value.loaded)
const total = computed(() => source.value.total)
const bytes = computed(() => wechat.formatBytes)

// 引擎显示文案
const engineLabel = computed(() =>
  props.engineKind === 'latex' ? '公式识别' : props.engineKind === 'rapid' ? 'RapidOCR' : 'OCR'
)
const engineDesc = computed(() =>
  props.engineKind === 'latex'
    ? '需要下载公式识别引擎（约 180MB，含 ONNX 神经网络模型）才能识别数学公式。'
    : props.engineKind === 'rapid'
      ? '需要下载 RapidOCR 引擎（约 32MB，含 PP-OCRv6 模型与 ONNX Runtime）才能进行识别。'
      : '需要下载微信 OCR 引擎（约 80MB，含微信内置 OCR 模型）才能进行识别。'
)

source.value.check()
// 切换引擎类型时刷新对应状态（下载/解压中会被 check 自身跳过）
watch(() => props.engineKind, () => source.value.check())

// 加速镜像列表（从 preload 读取，用于「下载」按钮 hover 下拉展示加速点）。
const proxyHosts = ref<string[]>([])
try {
  proxyHosts.value = window.services.ghProxyHosts()
} catch (_) {}

async function handleDownload(hostIndex?: number) {
  const ok = await source.value.download(hostIndex)
  if (ok) emit('downloaded')
}

function handleCancel() {
  source.value.cancel()
}

function handleRemove() {
  source.value.remove()
  emit('removed')
}
</script>

<template>
  <div class="engine-card">
    <!-- 检查中 -->
    <template v-if="state === 'checking'">
      <UiIcon class="status-icon checking" name="loader" :size="24" />
      <div class="status-text">正在检查{{ engineLabel }}引擎…</div>
    </template>

    <!-- 待下载 -->
    <template v-else-if="state === 'missing'">
      <div class="card-desc">
        {{ engineDesc }}
        <span v-if="version">（版本 {{ version }}）</span>
      </div>
      <details v-if="missing.length" class="card-missing">
        <summary>查看缺失文件（{{ missing.length }}）</summary>{{ missing.join('、') }}
      </details>
      <ZPopover trigger="hover" placement="bottom" :keep-alive-on-hover="true">
        <template #trigger>
          <button class="fp-btn primary" @click="handleDownload()">下载{{ engineLabel }}引擎</button>
        </template>
        <div class="host-menu">
          <button class="host-item" @click="handleDownload()">自动竞速</button>
          <button v-for="(_, i) in proxyHosts" :key="i" class="host-item" @click="handleDownload(i)">
            加速点{{ i + 1 }}
          </button>
          <button class="host-item" @click="handleDownload(-1)">直连 GitHub</button>
        </div>
      </ZPopover>
      <div class="card-hint">下载完成后将自动解压并启用</div>
    </template>

    <!-- 下载中 -->
    <template v-else-if="state === 'downloading'">
      <div class="status-text">下载中… {{ percent }}%</div>
      <div class="progress-bar">
        <div class="progress-fill" :style="{ transform: `scaleX(${percent / 100})` }"></div>
      </div>
      <div class="progress-text">
        {{ bytes(loaded) }}<span v-if="total"> / {{ bytes(total) }}</span>
      </div>
      <button class="fp-btn secondary" @click="handleCancel">取消</button>
    </template>

    <!-- 解压中 -->
    <template v-else-if="state === 'extracting'">
      <div class="status-text">解压中…</div>
      <div class="progress-bar">
        <div class="progress-fill progress-indeterminate"></div>
      </div>
      <div class="progress-text">正在安装{{ engineLabel }}引擎，请稍候</div>
    </template>

    <!-- 错误 -->
    <template v-else-if="state === 'error'">
      <div class="error-title">下载失败</div>
      <div class="error-detail">{{ error }}</div>
      <ZPopover trigger="hover" placement="bottom" :keep-alive-on-hover="true">
        <template #trigger>
          <button class="fp-btn primary" @click="handleDownload()">重试</button>
        </template>
        <div class="host-menu">
          <button class="host-item" @click="handleDownload()">自动竞速</button>
          <button v-for="(_, i) in proxyHosts" :key="i" class="host-item" @click="handleDownload(i)">
            加速点{{ i + 1 }}
          </button>
          <button class="host-item" @click="handleDownload(-1)">直连 GitHub</button>
        </div>
      </ZPopover>
    </template>

    <!-- 就绪 -->
    <template v-else>
      <div class="ready-row">
        <div class="ready-dot"></div>
        <div class="status-text">{{ engineLabel }}引擎已就绪，可进行识别</div>
      </div>
      <div v-if="showActions" class="ready-actions">
        <ZPopover trigger="hover" placement="bottom" :keep-alive-on-hover="true" :show="busy ? false : undefined">
          <template #trigger>
            <button class="fp-btn secondary" :disabled="busy" @click="handleDownload()">重新下载</button>
          </template>
          <div class="host-menu">
            <button class="host-item" @click="handleDownload()">自动竞速</button>
            <button v-for="(_, i) in proxyHosts" :key="i" class="host-item" @click="handleDownload(i)">
              加速点{{ i + 1 }}
            </button>
            <button class="host-item" @click="handleDownload(-1)">直连 GitHub</button>
          </div>
        </ZPopover>
        <button class="fp-btn secondary" :disabled="busy" @click="handleRemove">删除引擎</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.engine-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  text-align: center;
  border-radius: var(--fp-panel);
  background: var(--fp-sheet);
}

.status-icon {
  color: var(--fp-mark);
  line-height: 1;
}

.status-icon.checking {
  animation: spin 1.2s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.card-desc {
  font-size: 13px;
  color: var(--text-secondary, #666);
  max-width: 360px;
  line-height: 1.6;
}

.card-missing {
  font-size: 12px;
  color: var(--text-secondary, #999);
  word-break: break-all;
}

.card-hint {
  font-size: 12px;
  color: var(--text-secondary, #999);
}

.status-text {
  font-size: 14px;
  font-weight: 500;
}

.error-title {
  color: var(--fp-error);
  font-weight: 500;
  font-size: 14px;
}

.error-detail {
  font-size: 13px;
  color: var(--fp-error);
  max-width: 360px;
  word-break: break-all;
}

/* ── 加速点选择菜单（ZPopover content，teleport 到 body）── */
.host-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.host-item {
  min-height: var(--fp-control);
  padding: 6px 12px;
  font: inherit;
  cursor: default;
  border: 0;
  background: transparent;
  white-space: nowrap;
  text-align: left;
  border-radius: var(--fp-radius);
  color: var(--fp-ink);
  transition: background-color var(--fp-ease);
}

.host-item:hover, .card-missing summary:hover { background: var(--fp-hover); }
.host-item:active, .card-missing summary:active { background: var(--fp-down); }
.card-missing summary { padding: 4px 8px; border-radius: var(--fp-radius); }

.ready-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ready-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--fp-ok);
}

.ready-actions {
  display: flex;
  gap: 8px;
}

/* ── 进度条 ── */
.progress-bar {
  width: 100%;
  max-width: 360px;
  height: 8px;
  border-radius: 4px;
  background: var(--border-color, #e5e6eb);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: var(--fp-focus);
  transform-origin: left center;
  transition: transform var(--fp-enter);
  border-radius: 4px;
}

.progress-indeterminate {
  width: 40%;
  animation: progress-slide 1.2s ease-in-out infinite;
}

@keyframes progress-slide {
  from { transform: translateX(-100%); }
  to { transform: translateX(250%); }
}

.progress-text {
  font-size: 12px;
  color: var(--text-secondary, #999);
}
</style>
