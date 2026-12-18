<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useToast } from 'ztools-ui'
import UiIcon from '../components/UiIcon.vue'
import { toCandidates, isMostlyAscii, type CaseCandidate, type CaseStyleKey } from '../composables/useCaseConvert'

/**
 * 代码翻译子页（独立 feature code-translate 的全屏视图）。
 *
 * 流程：
 *   1. 进入时拿到 initialText（over 入口选中的文本）。
 *   2. 文本基本是 ASCII（纯英文/代码）→ 跳过翻译，直接走命名风格转换；
 *      否则用 translation provider 翻译到英文（auto→en），失败时用原文兜底。
 *   3. 对译文（或原文）跑 toCandidates，得到 8 种风格候选。
 *   4. 纯键盘操作：↑/↓（或 Tab）切换、Shift+↑/↓ 调整候选顺序（持久化记忆）、Enter 确认粘贴、Esc 取消。
 *
 * 直接调 window.services.translateXxx（不经宿主 provider 调度），
 * 必须以 .call(window.services, ...) 形式调用，保证方法内 this 指向 services
 * （与 Translate.vue 保持一致的调用约定）。
 */

const props = defineProps<{
  /** 进入时预填的待翻译文本（over 入口）。 */
  initialText?: string
}>()

const { success, error: errorToast } = useToast()

type ProviderName = 'baidu' | 'google' | 'youdao' | 'microsoft'

const providerFnNames: Record<
  ProviderName,
  'translateBaidu' | 'translateGoogle' | 'translateYoudao' | 'translateMicrosoft'
> = {
  baidu: 'translateBaidu',
  google: 'translateGoogle',
  youdao: 'translateYoudao',
  microsoft: 'translateMicrosoft'
}

// provider 配置状态（用于选默认 provider 时跳过未配置凭据的百度/有道）。
const providerConfigured = ref<Record<ProviderName, boolean>>({
  baidu: false,
  google: true,
  youdao: false,
  microsoft: true
})
function refreshProviderStatus(): void {
  try {
    const b = window.services.getTranslateSettings('baidu')
    const y = window.services.getTranslateSettings('youdao')
    providerConfigured.value = {
      baidu: !!(b.appID && b.appKey),
      google: true,
      youdao: !!(y.appKey && y.appSecret),
      microsoft: true
    }
  } catch (_) {
    /* preload 缺失等异常：保持默认值，不阻塞 */
  }
}
// 偏好顺序与 Translate.vue 一致：microsoft > google > baidu > youdao
function pickDefaultProvider(): ProviderName {
  const order: ProviderName[] = ['microsoft', 'google', 'baidu', 'youdao']
  return order.find((p) => providerConfigured.value[p]) || 'microsoft'
}

// ─── 视图状态 ──────────────────────────────────────────────────────
const sourceText = ref('')
const translated = ref('') // provider 译文（兜底时 = sourceText）
const phase = ref<'idle' | 'translating' | 'done' | 'fallback'>('idle')
const errorMsg = ref('')
const candidates = ref<CaseCandidate[]>([])
const selectedIndex = ref(0)
const usedFallback = ref(false) // 是否走了「原文兜底」

// 列表项 DOM 引用，用于键盘切换时滚动到可视区
const itemRefs = ref<HTMLDivElement[]>([])

const hasCandidates = computed(() => candidates.value.length > 0)

// ─── 候选顺序持久化 ────────────────────────────────────────────────
// Shift+↑↓ 调整候选顺序后，把风格 key 顺序存入 dbStorage；下次进入按此顺序展示。
const STYLE_ORDER_KEY = 'code-translate.styleOrder'

/** 读取已保存的风格顺序；无记录返回 null（展示默认 STYLES 顺序）。 */
function loadStyleOrder(): CaseStyleKey[] | null {
  try {
    const v = window.ztools.dbStorage.getItem<CaseStyleKey[]>(STYLE_ORDER_KEY)
    if (Array.isArray(v) && v.length) return v
  } catch (_) {
    /* dbStorage 不可用等异常：忽略，按默认顺序展示 */
  }
  return null
}

/** 持久化风格顺序。 */
function saveStyleOrder(order: CaseStyleKey[]): void {
  try {
    window.ztools.dbStorage.setItem(STYLE_ORDER_KEY, order)
  } catch (_) {
    /* 写入失败忽略，不影响当次使用 */
  }
}

// 当前风格顺序（key 数组）：有保存值用保存值，否则为空（applyStyleOrder 退化为原序）。
const styleOrder = ref<CaseStyleKey[]>(loadStyleOrder() || [])

/**
 * 按自定义顺序重排候选；saved order 中缺失的 key 追加到末尾
 * （兼容未来新增风格时不丢候选）。
 */
function applyStyleOrder(cands: CaseCandidate[]): CaseCandidate[] {
  if (!cands.length || !styleOrder.value.length) return cands
  const map = new Map(cands.map((c) => [c.key, c]))
  const result: CaseCandidate[] = []
  const seen = new Set<CaseStyleKey>()
  for (const k of styleOrder.value) {
    const c = map.get(k)
    if (c) {
      result.push(c)
      seen.add(k)
    }
  }
  for (const c of cands) {
    if (!seen.has(c.key)) result.push(c)
  }
  return result
}

/** 生成候选并按持久化顺序重排。 */
function buildCandidates(text: string): CaseCandidate[] {
  return applyStyleOrder(toCandidates(text))
}

/**
 * 执行核心流程：必要时翻译，再生成候选。
 * @param text 待处理文本
 */
async function run(text: string): Promise<void> {
  candidates.value = []
  selectedIndex.value = 0
  errorMsg.value = ''
  usedFallback.value = false

  const trimmed = (text || '').trim()
  if (!trimmed) {
    phase.value = 'idle'
    return
  }

  // 纯 ASCII：直接走风格转换，省一次请求。
  if (isMostlyAscii(trimmed)) {
    translated.value = trimmed
    phase.value = 'done'
    candidates.value = buildCandidates(trimmed)
    return
  }

  // 含 CJK：翻译到英文
  phase.value = 'translating'
  const provider = pickDefaultProvider()
  const fnName = providerFnNames[provider]
  try {
    const out = await (
      (window.services[fnName] as unknown) as
        (this: typeof window.services, t: string, f?: string, to?: string) => Promise<{ text: string }>
    ).call(window.services, trimmed, 'auto', 'en')
    const en = (out.text || '').trim()
    translated.value = en
    if (!en) {
      // 译文为空：兜底用原文
      throw new Error('译文为空')
    }
    phase.value = 'done'
    candidates.value = buildCandidates(en)
  } catch (e: any) {
    // 兜底：用原文做风格转换，保证列表非空
    errorMsg.value = e?.message ? String(e.message) : String(e)
    usedFallback.value = true
    translated.value = trimmed
    phase.value = 'fallback'
    candidates.value = buildCandidates(trimmed)
  }
}

// ─── 键盘 / 确认 ───────────────────────────────────────────────────
function moveSelection(delta: number): void {
  if (!hasCandidates.value) return
  const len = candidates.value.length
  // 环形循环：越界回绕到另一端
  selectedIndex.value = (selectedIndex.value + delta + len) % len
  scrollSelectedIntoView()
}

/**
 * Shift+↑↓：交换当前高亮项与其上/下相邻项，重排列表并把新顺序持久化。
 * 不环形回绕——到顶/底时交换无意义，直接忽略。
 */
function swapSelected(delta: number): void {
  if (!hasCandidates.value) return
  const len = candidates.value.length
  if (len < 2) return
  const from = selectedIndex.value
  const to = from + delta
  if (to < 0 || to >= len) return
  const arr = candidates.value.slice()
  ;[arr[from], arr[to]] = [arr[to], arr[from]]
  candidates.value = arr
  selectedIndex.value = to
  // 持久化新顺序，下次进入按此顺序展示
  styleOrder.value = arr.map((c) => c.key)
  saveStyleOrder(styleOrder.value)
  scrollSelectedIntoView()
}

/**
 * 确认当前选中项：隐藏主窗口后把结果粘贴回原光标位置，再退出插件。
 * hideMainWindowPasteText 失败时回退到复制 + Toast 提示。
 */
function confirmSelected(): void {
  const cur = candidates.value[selectedIndex.value]
  if (!cur) return
  try {
    window.ztools.hideMainWindowPasteText(cur.value)
    window.ztools.outPlugin()
  } catch (_) {
    // 粘贴失败兜底：复制到剪贴板
    try {
      window.ztools.copyText(cur.value)
      success('已复制，请手动粘贴')
    } catch (e2) {
      errorToast('粘贴失败且无法复制')
    }
    try {
      window.ztools.outPlugin()
    } catch (_) {
      /* ignore */
    }
  }
}

/** 取消：直接退出插件，不做任何动作。 */
function cancel(): void {
  try {
    window.ztools.outPlugin()
  } catch (_) {
    /* ignore */
  }
}

function scrollSelectedIntoView(): void {
  nextTick(() => {
    const el = itemRefs.value[selectedIndex.value]
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  })
}

/** 保存选中的命名，不隐藏窗口或改变原应用的输入内容。 */
function copySelected(): void {
  const current = candidates.value[selectedIndex.value]
  if (!current) return
  try {
    window.ztools.copyText(current.value)
    success('已复制命名')
  } catch { errorToast('复制失败，请重试') }
}

/** 在独立候选面板中处理导航、排序、复制、粘贴与取消。 */
function onKeydown(e: KeyboardEvent): void {
  if (e.isComposing) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
    e.preventDefault()
    copySelected()
    return
  }
  if (e.target instanceof HTMLButtonElement && e.key === 'Enter') return
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      // Shift+方向键交换高亮项顺序，否则仅移动高亮
      if (e.shiftKey) swapSelected(1)
      else moveSelection(1)
      break
    case 'ArrowUp':
      e.preventDefault()
      if (e.shiftKey) swapSelected(-1)
      else moveSelection(-1)
      break
    case 'Tab':
      e.preventDefault()
      moveSelection(e.shiftKey ? -1 : 1)
      break
    case 'Enter':
      e.preventDefault()
      confirmSelected()
      break
    case 'Escape':
      e.preventDefault()
      cancel()
      break
  }
}

// 进入时收到 initialText：触发流程
watch(
  () => props.initialText,
  (text) => {
    sourceText.value = (text || '').trim()
    run(sourceText.value)
  },
  { immediate: true }
)

onMounted(() => {
  refreshProviderStatus()
  window.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
})

function onItemClick(index: number): void {
  selectedIndex.value = index
  confirmSelected()
}
</script>

<template>
  <div class="ct-wrap" tabindex="-1">
    <!-- 顶部：原文 / 译文概览 -->
    <div class="ct-header">
      <div class="ct-text-line">
        <span class="ct-tag">原文</span>
        <span class="ct-text" :title="sourceText">{{ sourceText || '—' }}</span>
      </div>
      <div class="ct-text-line">
        <span class="ct-tag" :class="{ 'ct-tag-fallback': usedFallback }">
          {{ usedFallback ? '原文（翻译失败）' : '译文' }}
        </span>
        <span class="ct-text" :title="translated">{{ phase === 'translating' ? '翻译中…' : translated || '—' }}</span>
        <span v-if="usedFallback && errorMsg" class="ct-err" :title="errorMsg">使用原文生成</span>
      </div>
    </div>

    <!-- 候选列表 -->
    <div class="ct-list fp-sheet" tabindex="0" role="listbox" aria-label="命名候选" :aria-activedescendant="hasCandidates ? `candidate-${selectedIndex}` : undefined">
      <div v-if="phase === 'translating' && !hasCandidates" class="ct-empty">翻译中…</div>
      <div v-else-if="!hasCandidates" class="ct-empty">无候选</div>
      <template v-else>
        <div
          v-for="(c, i) in candidates"
          :key="c.key"
          :ref="(el) => { if (el) itemRefs[i] = el as HTMLDivElement }"
          :id="`candidate-${i}`" role="option" :aria-selected="i === selectedIndex"
          class="ct-item"
          :class="{ 'fp-locator': i === selectedIndex }"
          @click="onItemClick(i)"
          @mouseenter="selectedIndex = i"
        >
          <span class="ct-index">{{ i + 1 }}</span>
          <span class="ct-value" :title="c.value">{{ c.value }}</span>
          <span class="ct-style">{{ c.label }}</span>
        </div>
      </template>
    </div>

    <!-- 底部提示 -->
    <div class="ct-footer">
      <span class="ct-hint"><kbd>↑</kbd><kbd>↓</kbd> 切换</span>
      <span class="ct-hint"><kbd>Shift</kbd>+<kbd>↑</kbd><kbd>↓</kbd> 调整顺序</span>
      <span class="ct-hint"><kbd>Enter</kbd> 粘贴</span>
      <span class="ct-hint"><kbd>Esc</kbd> 取消</span>
      <button class="fp-btn secondary fp-end" :disabled="!hasCandidates" title="Ctrl / ⌘ + C" @click="copySelected"><UiIcon name="copy" />复制命名</button>
    </div>
  </div>
</template>

<style scoped>
.ct-wrap {
  display: flex;
  flex-direction: column;
  height: 100vh;
  box-sizing: border-box;
  padding: var(--fp-gutter);
  gap: 8px;
  outline: none;
}

/* ── 顶部概览 ── */
.ct-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px 12px;
  border-bottom: 1px solid var(--fp-line);
}
.ct-text-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ct-tag { flex-shrink: 0; min-width: 32px; font-size: 12px; color: var(--fp-muted); }
.ct-tag-fallback { color: var(--fp-error); }
.ct-text {
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.ct-err {
  flex-shrink: 0;
  color: var(--fp-error);
  font-size: 12px;
}

/* ── 候选列表 ── */
.ct-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  padding: 4px;
}
.ct-empty {
  padding: 24px;
  text-align: center;
  font-size: 14px;
  color: var(--text-secondary, #999);
}
.ct-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 8px;
  cursor: default;
  transition: background-color var(--fp-ease);
}
.ct-item:not(.fp-locator):hover { background: var(--fp-hover); }
.ct-item.fp-locator { transition-duration: 0s; }
.ct-index {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 500;
  border-radius: 6px;
  background: var(--hover-bg, rgba(0, 0, 0, 0.06));
  color: var(--text-secondary, #999);
}
.ct-item.fp-locator .ct-index {
  background: var(--fp-sheet);
  color: var(--fp-ink);
}
.ct-value {
  flex: 1;
  font-family: var(--fp-mono);
  font-size: 16px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.ct-style {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-secondary, #999);
  white-space: nowrap;
}
.ct-item.fp-locator .ct-style {
  color: var(--fp-ink);
}

/* ── 底部提示 ── */
.ct-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding-top: 4px;
  font-size: 12px;
  color: var(--text-secondary, #999);
}
.ct-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ct-item:active { background: var(--fp-down); }
.ct-index { font-variant-numeric: tabular-nums; }
@media (max-width: 520px), (max-height: 460px) {
  .ct-wrap { padding: 8px; gap: 8px; }
  .ct-item { padding: 6px 8px; gap: 8px; }
  .ct-value { font-size: 14px; }
  .ct-header { padding: 4px 8px 8px; }
}
</style>
