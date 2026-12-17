<script setup lang="ts">
/**
 * 新建/编辑面板：顶栏一行放下 标题 + 分组/标签/触发词 徽片；
 * 标题为点击进入编辑的下划线输入（占位标题展示，Enter 跳正文、Esc 还原、失焦提交），
 * 分组/标签/触发词（色点分组名 / #标签 / 键帽）在顶栏靠右，窄窗时另起一行，
 * 点击分别弹出 EditorMetaDialog 单独设置（修改即时写回表单，落库仍走「保存」）；
 * 正文为富文本编辑器（RichEditor）：段落 / 标题 / 引用 / 列表、行内格式、代码块、表格与行内图片；
 * 图片在编辑器里与文字混排，工具栏插入图片文件、Ctrl/⌘+V 粘贴图片、拖入图片文件即插入光标处；
 * 粘贴带格式的网页内容保留格式，其余按纯文本；⌘/Ctrl+Tab 缩进；
 * 触发词冲突在弹窗内实时提示；重复内容提示（文字或图片指纹，可跳转已有条目）；
 * Mod+Enter 保存、Esc 取消（脏状态先确认）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AppStore } from '../store/appStore'
import { platform } from '../platform'
import { previewTemplate } from '../core/placeholders'
import { fnv1aHash } from '../core/image'
import { stripImageTokens, uniqueImageIds } from '../core/inlineImage'
import HintBar from './HintBar.vue'
import RichEditor from './RichEditor.vue'
import EditorMetaDialog from './EditorMetaDialog.vue'
import Icon from './Icon.vue'
import { t } from '../i18n'

const props = defineProps<{ store: AppStore }>()

const editorRef = ref<InstanceType<typeof RichEditor> | null>(null)
const keywordAvailable = computed(() => platform.features !== null)
const saveShortcut = platform.isMac ? '⌘+↵' : 'Ctrl+↵'

const editor = computed(() => props.store.state.editor)

const duplicate = computed(() => {
  const form = editor.value
  if (!form) return null
  // 有新图先按图片指纹查重（文字部分不影响判断）；否则按正文查重
  const staged = Object.values(props.store.state.editorImages)[0]
  if (staged) {
    const hash = fnv1aHash(staged)
    return props.store.actions.findDuplicate('', form.memoId, hash) ?? null
  }
  if (!form.content.trim()) return null
  return props.store.actions.findDuplicate(form.content, form.memoId) ?? null
})

/** 图片不参与变量解析，折叠摘要和展开正文共用同一份结果。 */
const preview = computed(() => previewTemplate(stripImageTokens(editor.value?.content ?? '')))
const previewExpanded = ref(false)
const PREVIEW_HEIGHT_KEY = 'editor.previewHeight'
const PREVIEW_HEIGHT_DEFAULT = 160
const PREVIEW_HEIGHT_MIN = 72
const previewHeight = ref(readPreviewHeight())
const previewHeightMax = computed(() => Math.max(PREVIEW_HEIGHT_MIN, window.innerHeight - 360))
const previewResizing = ref(false)
let previewResizeStart: { pointerId: number; y: number; height: number } | null = null

/** 从平台键值设置读取预览高度；旧值或异常数据会回退到可读的默认高度。 */
function readPreviewHeight(): number {
  const saved = platform.kv.getItem<number>(PREVIEW_HEIGHT_KEY)
  return clampPreviewHeight(
    typeof saved === 'number' && Number.isFinite(saved) ? saved : PREVIEW_HEIGHT_DEFAULT
  )
}

/** 按窗口剩余空间夹住预览高度，避免拖动后挤掉编辑器底栏。 */
function clampPreviewHeight(height: number): number {
  const max = Math.max(PREVIEW_HEIGHT_MIN, window.innerHeight - 360)
  return Math.min(max, Math.max(PREVIEW_HEIGHT_MIN, Math.round(height)))
}

/** 开始拖动预览区上沿，记录指针起点并捕获指针，避免拖出分隔条后丢失事件。 */
function onPreviewResizeStart(e: PointerEvent): void {
  if (e.button !== 0) return
  e.preventDefault()
  previewResizeStart = { pointerId: e.pointerId, y: e.clientY, height: previewHeight.value }
  previewResizing.value = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

/** 拖动期间实时更新展开高度；持久化延后到指针释放，避免高频写设置。 */
function onPreviewResizeMove(e: PointerEvent): void {
  const start = previewResizeStart
  if (!start || start.pointerId !== e.pointerId) return
  previewHeight.value = clampPreviewHeight(start.height - (e.clientY - start.y))
}

/** 拖动结束时保存最终高度，供之后展开预览时直接动画到该尺寸。 */
function onPreviewResizeEnd(e: PointerEvent): void {
  if (!previewResizeStart || previewResizeStart.pointerId !== e.pointerId) return
  previewResizeStart = null
  previewResizing.value = false
  platform.kv.setItem(PREVIEW_HEIGHT_KEY, previewHeight.value)
}

/** 键盘聚焦分隔条时用方向键微调预览高度，操作规则与鼠标拖动一致。 */
function onPreviewResizeKeydown(e: KeyboardEvent): void {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  previewHeight.value = clampPreviewHeight(previewHeight.value + (e.key === 'ArrowUp' ? 16 : -16))
  platform.kv.setItem(PREVIEW_HEIGHT_KEY, previewHeight.value)
}

// 编辑时保留展开状态，移除最后一个变量后恢复默认折叠。
watch(preview, (value) => {
  if (!value) previewExpanded.value = false
})

onBeforeUnmount(() => {
  previewResizeStart = null
})

/** 行内图片的展示 src：已持久化的新图用 dataURL 缓存，既有图走缩略图管线（小图）。 */
const imageSources = computed<Record<string, string>>(() => {
  const form = editor.value
  const map: Record<string, string> = {}
  if (!form) return map
  for (const id of uniqueImageIds(form.content)) {
    const staged = props.store.state.editorImages[id]
    if (staged) {
      map[id] = staged
      continue
    }
    const thumb = props.store.state.imageThumbs[id]
    if (thumb?.status === 'ready') map[id] = thumb.small
  }
  return map
})

// 正文引用的既有图按需生成缩略图（staged 的直接有 dataURL，无需生成）
watch(
  () => props.store.state.editor?.content,
  (content) => {
    if (!content) return
    for (const id of uniqueImageIds(content)) {
      if (props.store.state.editorImages[id]) continue
      props.store.actions.ensureThumbSlot(id)
    }
  },
  { immediate: true }
)

// ---------- 标题：点击进入编辑的下划线输入 ----------

const titleEditing = ref(false)
const titleInputRef = ref<HTMLInputElement | null>(null)
/** 进入编辑前的标题值（Esc 还原用）。 */
let titleBeforeEdit = ''

/** 点击占位/标题文本进入编辑态：聚焦并全选，便于整体替换。 */
function startTitleEdit(): void {
  const form = editor.value
  if (!form) return
  titleBeforeEdit = form.title
  titleEditing.value = true
  void nextTick(() => {
    const el = titleInputRef.value
    if (!el) return
    el.focus()
    el.select()
  })
}

/** 结束标题编辑并保留当前值（失焦 / Enter 提交）。 */
function commitTitle(): void {
  titleEditing.value = false
}

/** Esc 放弃本次标题修改：还原进入编辑前的值。 */
function cancelTitleEdit(): void {
  const form = editor.value
  titleEditing.value = false
  if (form) form.title = titleBeforeEdit
}

/**
 * 标题编辑键位：Enter 提交并跳正文（录入习惯）；Esc 还原；IME 组合不拦截。
 * Mod+Enter 保存不在本地处理，交回全局路由（App 对标题输入态放行其余按键）。
 */
function onTitleKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
    e.preventDefault()
    commitTitle()
    void nextTick(() => editorRef.value?.focus())
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    cancelTitleEdit()
  }
}

// 表单被整体替换（打开新表单/弹窗内 patch）时退出标题编辑态，避免残留旧输入框
watch(
  () => props.store.state.editor,
  () => {
    titleEditing.value = false
  }
)

// ---------- 顶栏徽片：分组 / 标签 / 触发词 的展示态 ----------

/** 当前选中分组（色点 + 名称展示；未选或分组已删时回落「未分组」）。 */
const groupInfo = computed(() => {
  const gid = editor.value?.groupId
  return gid ? props.store.state.groups.find((g) => g.id === gid) ?? null : null
})

const groupNameLabel = computed(() => groupInfo.value?.name ?? t('ungrouped'))

/** 标签解析规则与 store.saveEditor 落库一致（中英逗号、trim 去空）。 */
const tags = computed(() =>
  editor.value ? editor.value.tagsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean) : []
)

/** 顶栏空间有限：最多展示 2 个标签，剩余折叠为 +N。 */
const visibleTags = computed(() => tags.value.slice(0, 2))
const extraTagCount = computed(() => Math.max(0, tags.value.length - visibleTags.value.length))

function goToDuplicate(): void {
  const dup = duplicate.value
  if (!dup) return
  props.store.actions.closeEditor(true)
  props.store.actions.selectMemo(dup.id)
}

/** 工具栏插入图片文件：暂存像素后在编辑器光标处（失焦则末尾）插入行内图片。 */
async function pickImage(): Promise<void> {
  try {
    const file = await platform.files.pickImage()
    if (!file?.dataUrl) return
    const slot = props.store.actions.editorStageImage(file.dataUrl)
    if (slot) editorRef.value?.insertImage(slot, file.dataUrl)
  } catch (e) {
    props.store.actions.toast(e instanceof Error ? e.message : t('toasts.imageInvalid'), { kind: 'error' })
  }
}

function onStageImage(dataUrl: string): string | null {
  return props.store.actions.editorStageImage(dataUrl)
}

onMounted(() => {
  void nextTick(() => editorRef.value?.focus())
})

// ---------- 方向键焦点导航：顶栏/底行控件用 ←/→ 切换，↓/↑ 与正文编辑器互跳 ----------

const headRef = ref<HTMLElement | null>(null)
const toggleRowRef = ref<HTMLElement | null>(null)
const groupChipRef = ref<HTMLButtonElement | null>(null)
const tagsChipRef = ref<HTMLButtonElement | null>(null)
const keywordChipRef = ref<HTMLButtonElement | null>(null)

/** 取行内按 DOM 顺序排列的可聚焦按钮，并定位当前焦点（徽片内的 span 由 closest 归一到按钮）。 */
function rowFocusables(row: HTMLElement | null, current: HTMLElement | null): { controls: HTMLElement[]; index: number } {
  const controls = [...(row?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])]
  const anchor = (current?.closest('button') as HTMLElement | null) ?? current
  return { controls, index: anchor ? controls.indexOf(anchor) : -1 }
}

/** ←/→ 在一行控件内循环移动焦点；文本光标场景（标题编辑态等）不劫持。 */
function stepRowFocus(e: KeyboardEvent, row: HTMLElement | null): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const target = e.target as HTMLElement | null
  if (!target || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return
  const { controls, index } = rowFocusables(row, target)
  if (index < 0 || controls.length < 2) return
  const delta = e.key === 'ArrowRight' ? 1 : -1
  e.preventDefault()
  controls[(index + delta + controls.length) % controls.length].focus()
}

/**
 * 顶栏方向键导航：←/→ 在标题、分组、标签和触发词间切换，↓ 进正文编辑器。
 * 标题编辑态（INPUT）的方向键是移动光标，不劫持；↑ 在顶栏无上一行，忽略。
 */
function onHeadKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
  if (e.key === 'ArrowDown') {
    if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return
    e.preventDefault()
    editorRef.value?.focus()
    return
  }
  stepRowFocus(e, headRef.value)
}

/** 底行方向键导航：←/→ 在取消/保存间切换，↑ 回正文编辑器。 */
function onToggleRowKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    editorRef.value?.focus()
    return
  }
  stepRowFocus(e, toggleRowRef.value)
}

// 字段弹窗关闭：焦点还给打开它的徽片（弹窗整体卸载会让焦点落空到 body，方向键/Tab 动线即断）
watch(
  () => props.store.state.editorMeta,
  (field, prev) => {
    if (field || !prev || props.store.state.view !== 'editor') return
    void nextTick(() => {
      if (props.store.state.view !== 'editor' || props.store.state.editorMeta) return
      const chips = { group: groupChipRef, tags: tagsChipRef, keyword: keywordChipRef } as const
      chips[prev]?.value?.focus()
    })
  }
)

// 内容变化即自动保存草稿（防进程退出丢数据；图片像素独立持久化，草稿保存槽元数据）
let draftTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () =>
    editor.value
      ? [editor.value.title, editor.value.content, editor.value.html, editor.value.tagsText, editor.value.keyword, editor.value.groupId]
      : null,
  () => {
    if (draftTimer) clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      if (props.store.state.view === 'editor') props.store.actions.saveDraft()
    }, 600)
  },
  { deep: false }
)
</script>

<template>
  <section v-if="editor" class="editor" :aria-label="t('editor.ariaPanel')">
    <header ref="headRef" class="editor-head" @keydown="onHeadKeydown">
      <span v-if="editor.mode === 'new'" class="mode-badge">{{ t('editor.badgeNew') }}</span>

      <!-- 标题：展示态为占位标题，点击进入下划线编辑 -->
      <input
        v-if="titleEditing"
        ref="titleInputRef"
        v-model="editor.title"
        class="title-input"
        :placeholder="t('editor.titlePlaceholder')"
        maxlength="120"
        :aria-label="t('editor.title')"
        @keydown="onTitleKeydown"
        @blur="commitTitle"
      />
      <button
        v-else
        class="title-display selectable"
        :class="{ empty: !editor.title.trim() }"
        :title="t('editor.title')"
        @click="startTitleEdit"
      >{{ editor.title.trim() || t('editor.titlePlaceholder') }}</button>

      <!-- 分组/标签/触发词：展示态徽片，点击分别弹窗设置 -->
      <button ref="groupChipRef" class="meta-chip" :title="t('editor.groupTitle')" @click="store.actions.setEditorMeta('group')">
        <span class="dot" :style="{ background: groupInfo?.color || 'var(--sm-text-3)' }" />
        <span class="chip-text">{{ groupNameLabel }}</span>
      </button>

      <button
        ref="tagsChipRef"
        class="meta-chip"
        :class="{ ghost: tags.length === 0 }"
        :title="t('editor.tagsTitle')"
        @click="store.actions.setEditorMeta('tags')"
      >
        <template v-if="tags.length">
          <span v-for="tag in visibleTags" :key="tag" class="chip-text">#{{ tag }}</span>
          <span v-if="extraTagCount > 0" class="chip-text more">+{{ extraTagCount }}</span>
        </template>
        <template v-else>
          <Icon name="tag" :size="11" />
          <span class="chip-text">{{ t('editor.addTags') }}</span>
        </template>
      </button>

      <button
        v-if="keywordAvailable"
        ref="keywordChipRef"
        class="meta-chip kw"
        :class="{ ghost: !editor.keyword.trim() }"
        :title="t('editor.keywordTitle')"
        @click="store.actions.setEditorMeta('keyword')"
      >
        <span>{{ t('editor.addKeyword') }}</span>
        <span v-if="editor.keyword.trim()" class="chip-text keyword-value">{{ editor.keyword.trim() }}</span>
      </button>
    </header>

    <div class="editor-body">
      <div class="editor-sheet">
        <RichEditor
          ref="editorRef"
          :title-editing="titleEditing"
          v-model="editor.content"
          v-model:html="editor.html"
          :image-sources="imageSources"
          :stage-image="onStageImage"
          :placeholder="t('editor.contentMixed')"
          :store="store"
          @pick-image="pickImage"
        />
        <div
          v-if="preview"
          class="resolve-preview"
          :style="{ '--preview-height': `${previewHeight}px` }"
          :class="{ resizing: previewResizing }"
        >
          <button
            type="button"
            class="preview-toggle"
            :aria-expanded="previewExpanded"
            aria-controls="editor-preview-body"
            @click="previewExpanded = !previewExpanded"
          >
            <span class="preview-label">{{ t('editor.previewLabel') }}</span>
            <span v-if="!previewExpanded" class="preview-summary">{{ preview.summary }}</span>
            <Icon class="preview-chevron" name="chevron-right" :size="16" />
          </button>
          <div
            v-if="previewExpanded"
            class="preview-resize"
            role="separator"
            aria-orientation="horizontal"
            :aria-label="t('editor.previewResize')"
            :aria-valuenow="previewHeight"
            :aria-valuemin="PREVIEW_HEIGHT_MIN"
            :aria-valuemax="previewHeightMax"
            tabindex="0"
            @pointerdown="onPreviewResizeStart"
            @pointermove="onPreviewResizeMove"
            @pointerup="onPreviewResizeEnd"
            @pointercancel="onPreviewResizeEnd"
            @keydown="onPreviewResizeKeydown"
          />
          <div
            id="editor-preview-body"
            class="preview-body"
            :class="{ expanded: previewExpanded }"
            :inert="!previewExpanded"
          >
            <div class="preview-clip">
              <pre class="selectable" tabindex="0">{{ preview.text || t('editor.previewEmpty') }}</pre>
            </div>
          </div>
        </div>
      </div>

      <Transition name="fade">
        <div v-if="duplicate" class="dup-warning">
          <Icon name="shield" :size="13" />
          <span>{{ t('editor.duplicateHint') }}：{{ duplicate.title || duplicate.content.slice(0, 24) }}</span>
          <button class="sm-btn small" @click="goToDuplicate">{{ t('editor.duplicateGoTo') }}</button>
        </div>
      </Transition>
    </div>

    <div class="editor-footer">
      <HintBar class="editor-hints" :store="store" />
      <div ref="toggleRowRef" class="toggle-row" @keydown="onToggleRowKeydown">
        <button class="sm-btn small cancel" title="Esc" @click="store.actions.closeEditor()">
          {{ t('editor.cancel') }}
          <span class="kbd" aria-hidden="true">Esc</span>
        </button>
        <button class="sm-btn small primary" :title="saveShortcut" @click="store.actions.saveEditor()">
          {{ t('editor.save') }}
          <span class="kbd" aria-hidden="true">{{ saveShortcut }}</span>
        </button>
      </div>
    </div>

    <!-- 分组/标签/触发词的独立设置弹窗（一次一个） -->
    <EditorMetaDialog v-if="store.state.editorMeta" :store="store" :field="store.state.editorMeta" />
  </section>
</template>

<style scoped>
.editor {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  padding-top: 12px;
  min-height: 0;
}

.editor-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  min-width: 0;
  flex: none;
}

.mode-badge {
  flex: none;
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
}

/* 标题展示态：占位标题、hover 微亮提示可点 */
.title-display {
  flex: 0 1 auto;
  min-width: 0;
  padding: 2px 6px;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  font-size: var(--sm-font-l);
  font-weight: 600;
  color: var(--sm-text);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: text;
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.title-display:hover {
  background: var(--sm-hover);
}

.title-display.empty {
  color: var(--sm-text-3);
  font-weight: 400;
}

/* 标题编辑态：无边框输入，仅保留底部下划线 */
.title-input {
  flex: 0 1 auto;
  min-width: 120px;
  padding: 0 2px 2px;
  border: none;
  border-bottom: 1.5px solid var(--sm-accent);
  background: transparent;
  font-size: var(--sm-font-l);
  font-weight: 600;
  color: var(--sm-text);
  white-space: nowrap;
  overflow: hidden;
}

.title-input:focus {
  outline: none;
}

.title-input::placeholder {
  color: var(--sm-text-3);
  font-weight: 400;
}

/* 标题靠左，分组、标签和触发词靠右，窄窗优先保留标题空间。 */
.title-display,
.title-input {
  margin-right: auto;
}

.meta-chip {
  flex: 0 1 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: min(20%, 144px);
  min-height: 28px;
  padding: 4px;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  font-size: var(--sm-font-xs);
  line-height: 16px;
  white-space: nowrap;
  color: var(--sm-text-2);
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.meta-chip:hover {
  background: var(--sm-hover);
}

.meta-chip:active {
  background: var(--sm-active);
  transform: translateY(0.5px);
}

.meta-chip .chip-text {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.meta-chip .more {
  color: var(--sm-text-3);
}

.meta-chip.ghost {
  color: var(--sm-text-3);
}

.meta-chip.kw {
  flex: none;
  max-width: 120px;
}

.keyword-value {
  padding: 0 4px;
  font-family: var(--sm-font-mono);
  border: 1px solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface);
}

@media (max-width: 480px) {
  .editor-head {
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 8px;
  }

  .title-display,
  .title-input {
    flex-basis: 100%;
    order: -1;
  }

  .meta-chip {
    max-width: 26%;
  }
}

.dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.editor-head,
.editor-body {
  margin-inline: 16px;
}

.editor-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  min-width: 0;
}

/* 正文和预览共享一张纸，预览展开时只占用纵向空间。 */
.editor-sheet {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-m);
  background: var(--sm-surface);
}

.editor-sheet:focus-within {
  border-color: var(--sm-accent);
}

.resolve-preview {
  flex: none;
  min-width: 0;
  border-top: 1px solid var(--sm-border);
  border-radius: 0 0 var(--sm-radius-m) var(--sm-radius-m);
  background: var(--sm-surface-2);
  color: var(--sm-text-2);
}

.preview-toggle {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 8px 16px;
  min-height: 36px;
  border: none;
  border-radius: inherit;
  background-color: transparent;
  font-size: var(--sm-font-xs);
  transition: background-color var(--sm-dur-fast) var(--sm-ease-out);
}

.preview-toggle:hover,
.preview-toggle:focus-visible {
  background-color: color-mix(in srgb, var(--sm-text) 8%, transparent);
}

.preview-toggle:active {
  background-color: color-mix(in srgb, var(--sm-text) 12%, transparent);
}

.resolve-preview :focus-visible {
  outline-offset: -2px;
}

.preview-label {
  flex: none;
  font-weight: 500;
}

.preview-summary {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
  color: var(--sm-accent-text);
}

.preview-chevron {
  flex: none;
  margin-left: auto;
  transition: transform var(--sm-dur-slow) var(--sm-ease-out);
}

.preview-toggle[aria-expanded='true'] .preview-chevron {
  transform: rotate(90deg);
}

/* 高度收展按用户记录的尺寸过渡；内容继续由内层裁切，折叠时不占位。 */
.preview-body {
  height: 0;
  overflow: hidden;
  transition: height var(--sm-dur-slow) var(--sm-ease-out);
}

.resolve-preview.resizing .preview-body {
  transition: none;
}

.preview-body.expanded {
  height: var(--preview-height);
}

.preview-resize {
  position: relative;
  height: 8px;
  margin-top: -4px;
  cursor: ns-resize;
  touch-action: none;
  outline: none;
}

.preview-resize::after {
  position: absolute;
  top: 3px;
  left: 50%;
  width: 32px;
  height: 2px;
  border-radius: 1px;
  background: var(--sm-text-3);
  opacity: 0.5;
  content: '';
  transform: translateX(-50%);
  transition: background-color var(--sm-dur-fast) var(--sm-ease-out), opacity var(--sm-dur-fast) var(--sm-ease-out);
}

.preview-resize:hover::after,
.preview-resize:focus-visible::after,
.preview-resize:active::after {
  background: var(--sm-accent);
  opacity: 1;
}

.preview-clip {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.resolve-preview pre {
  box-sizing: border-box;
  height: 100%;
  overflow: auto;
  padding: 0 16px 12px;
  font: inherit;
  font-size: var(--sm-font-s);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.6;
  color: var(--sm-text);
}

.dup-warning {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--sm-radius-s);
  background: var(--sm-warning-bg);
  color: var(--sm-warning-text);
  font-size: var(--sm-font-s);
}

/* 底栏与正文两侧对齐，只有提示区横向滚动，操作始终可见。 */
.editor-footer {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  padding: 6px 16px;
  border-top: 1px solid var(--sm-border);
  background: var(--sm-surface);
}

.editor-footer .editor-hints {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
}

.toggle-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.toggle-row .sm-btn {
  min-height: 28px;
  padding: 2px 12px;
  gap: 8px;
}

.toggle-row .cancel {
  border-color: transparent;
  color: var(--sm-text-2);
}

@media (max-width: 560px) {
  .toggle-row .kbd {
    display: none;
  }
}
</style>
