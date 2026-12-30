<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { Project } from '../../types';
import { api } from '../../api';
import { useGitStore } from '../../stores/git';
import { useProjectStore } from '../../stores/project';
import { useSettingsStore } from '../../stores/settings';
import { useWorkspaceEditorStore, type WorkspaceDocument } from '../../stores/workspaceEditor';
import { joinAbsolutePath } from '../../utils/workspacePath';
import {
  areLineMarkersEqual,
  isEmptyLineMarkers,
  mergeLineMarkers,
  parseUnifiedDiffLineMarkers,
  toDisplayLineMarkers,
  type EditorLineMarkers,
} from '../../utils/editorGitMarkers';
import LightweightEditor from './LightweightEditor.vue';
import ImageDocumentView from './ImageDocumentView.vue';
import type { WorkspaceSearchMode } from './WorkspaceSearchModal.vue';
import { useI18n } from 'vue-i18n';
import { getFileIconClass } from '../../utils/fileTypes';

/***********************编辑器状态*********************/
const props = defineProps<{
  project: Project;
  revealTarget?: { relativePath: string; line?: number } | null;
}>();
const emit = defineEmits<{
  openSearch: [mode: WorkspaceSearchMode];
  openFile: [relativePath: string, line?: number];
}>();
const { t } = useI18n();
const projectStore = useProjectStore();
const editorStore = useWorkspaceEditorStore();
const gitStore = useGitStore();
const settingsStore = useSettingsStore();
const session = computed(() => editorStore.getSession(props.project.id));
const activeDocument = computed(() => {
  const key = session.value.activePath;
  return key ? session.value.documents[key] || null : null;
});
const revealLine = computed(() => {
  const target = props.revealTarget;
  return target && activeDocument.value?.relativePath === target.relativePath ? target.line : undefined;
});
const saveBusy = ref(false);
const conflictBusy = ref(false);
let gitRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let checkingExternal = false;

const isDark = computed(() => {
  if (settingsStore.settings.themeMode === 'light') return false;
  if (settingsStore.settings.themeMode === 'dark') return true;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
});

function documentForKey(key: string): WorkspaceDocument | null {
  return session.value.documents[key] || null;
}

/**
 * 左侧文件树跟随当前编辑文档。
 *
 * 所有打开入口（资源管理器、Git 面板、文件/全文搜索、会话恢复）最终都会写
 * session.activePath，所以这里以「当前文档」为唯一信号统一发起定位，
 * 避免每个入口各自埋点、漏掉新入口。
 */
function revealActiveDocument(): void {
  const document = activeDocument.value;
  if (!document) return;
  projectStore.requestExplorerReveal(props.project.id, document.relativePath);
}

/** KeepAlive 缓存的编辑器在后台时不抢文件树，等重新激活再定位 */
const editorActive = ref(false);

watch(
  () => activeDocument.value?.relativePath || '',
  path => {
    if (!path || !editorActive.value) return;
    revealActiveDocument();
  },
);

function selectTab(key: string): void {
  editorStore.activateDocument(props.project.id, key);
  void checkExternalChanges();
}

async function closeTab(document: WorkspaceDocument): Promise<void> {
  if (document.dirty) {
    try {
      await ElMessageBox.confirm(
        `文件「${document.name}」有未保存修改，确定关闭吗？`,
        '关闭文件',
        { type: 'warning', confirmButtonText: '关闭', cancelButtonText: '取消' },
      );
    } catch {
      return;
    }
  }
  editorStore.closeDocument(props.project.id, document.relativePath);
}

async function closeOthers(): Promise<void> {
  const activeKey = session.value.activePath;
  for (const key of [...session.value.tabs]) {
    if (key === activeKey) continue;
    const document = documentForKey(key);
    if (document) await closeTab(document);
  }
}

async function closeSaved(): Promise<void> {
  editorStore.closeSavedDocuments(props.project.id, session.value.activePath || undefined);
}

function queueGitRefresh(): void {
  if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
  gitRefreshTimer = setTimeout(async () => {
    gitRefreshTimer = null;
    if (await gitStore.checkGitRepo(props.project.id, props.project.path, { force: true })) {
      await gitStore.ensureSummaryAndStatus(props.project.id, props.project.path, { force: true });
    }
    queueGitLineMarkers(0);
  }, 400);
}

async function saveDocument(document: WorkspaceDocument, force = false): Promise<boolean> {
  if (document.readOnly || document.kind !== 'text' || document.largeFile) return false;
  saveBusy.value = true;
  try {
    await editorStore.saveDocument(props.project, document.relativePath, force);
    queueGitLineMarkers(0);
    queueGitRefresh();
    ElMessage.success(`已保存 ${document.name}`);
    return true;
  } catch (error) {
    if (String(error).includes('external_modified') && !force) {
      await resolveConflict(document);
      return false;
    }
    ElMessage.error(String(error));
    return false;
  } finally {
    saveBusy.value = false;
  }
}

async function saveCurrent(): Promise<void> {
  if (activeDocument.value) await saveDocument(activeDocument.value);
}

async function saveAll(): Promise<void> {
  saveBusy.value = true;
  try {
    await editorStore.saveAll(props.project);
    queueGitRefresh();
    ElMessage.success('已保存全部文件');
  } catch (error) {
    ElMessage.error(String(error));
  } finally {
    saveBusy.value = false;
  }
}

async function resolveConflict(document: WorkspaceDocument): Promise<void> {
  if (conflictBusy.value) return;
  conflictBusy.value = true;
  let handled = false;
  try {
    const result = await ElMessageBox.confirm(
      `文件「${document.name}」已被其他程序修改。重新加载会丢弃本地修改，覆盖保存会覆盖磁盘版本。`,
      '检测到外部修改',
      {
        type: 'warning',
        confirmButtonText: '重新加载磁盘版本',
        cancelButtonText: '覆盖保存当前版本',
        distinguishCancelAndClose: true,
      },
    );
    if (result === 'confirm') {
      await editorStore.reloadDocument(props.project, document.relativePath);
      handled = true;
      ElMessage.info('已从磁盘更新');
    }
  } catch (error: any) {
    if (error === 'cancel') {
      handled = await saveDocument(document, true);
    } else if (error !== 'close') {
      ElMessage.error(String(error));
    }
  } finally {
    if (handled) editorStore.setExternalConflictHandled(props.project.id, document.relativePath);
    conflictBusy.value = false;
  }
}

async function checkExternalChanges(): Promise<void> {
  if (checkingExternal) return;
  checkingExternal = true;
  try {
    const result = await editorStore.checkExternalChanges(props.project);
    if (result.reloaded.length > 0) ElMessage.info('已从磁盘更新');
    for (const document of result.conflicts) await resolveConflict(document);
  } finally {
    checkingExternal = false;
  }
}

function handleWindowFocus(): void {
  if (typeof document !== 'undefined' && document.hidden) return;
  void checkExternalChanges();
}

async function openExternal(document: WorkspaceDocument): Promise<void> {
  try {
    await api.openPath(joinAbsolutePath(props.project.path, document.relativePath));
  } catch (error) {
    console.error('Failed to open document externally', error);
    ElMessage.error(String(error));
  }
}

async function retryDocument(document: WorkspaceDocument): Promise<void> {
  await editorStore.reloadDocument(props.project, document.relativePath);
}

function documentErrorLabel(document: WorkspaceDocument): string {
  if (document.error === 'file_missing') return '文件已不存在。';
  if (document.error === 'file_too_large') return '文件超过 5 MB，已禁止加载到 CodeMirror。';
  return document.error.replace(/^Error:\s*/i, '') || '未知错误';
}

/** KeepAlive 缓存的 Editor 在 deactivate 时不会 unmount，必须按激活状态绑定 focus。 */
let focusBound = false;
let unlistenTauriFocus: (() => void) | null = null;
let externalCheckTimer: ReturnType<typeof setInterval> | null = null;

function startAutoCheck(): void {
  stopAutoCheck();
  externalCheckTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (session.value.tabs.length === 0) return;
    void checkExternalChanges();
  }, 2500);
}

function stopAutoCheck(): void {
  if (externalCheckTimer) {
    clearInterval(externalCheckTimer);
    externalCheckTimer = null;
  }
}

async function bindFocusListener(): Promise<void> {
  if (focusBound) return;
  window.addEventListener('focus', handleWindowFocus);
  document.addEventListener('visibilitychange', handleWindowFocus);
  try {
    unlistenTauriFocus = await api.onWindowFocus(handleWindowFocus);
  } catch (e) {
    console.warn('Failed to listen to window focus', e);
  }
  startAutoCheck();
  focusBound = true;
}

function unbindFocusListener(): void {
  if (!focusBound) return;
  window.removeEventListener('focus', handleWindowFocus);
  document.removeEventListener('visibilitychange', handleWindowFocus);
  if (unlistenTauriFocus) {
    unlistenTauriFocus();
    unlistenTauriFocus = null;
  }
  stopAutoCheck();
  focusBound = false;
}

onMounted(() => {
  editorActive.value = true;
  void bindFocusListener();
  void checkExternalChanges();
});

onActivated(() => {
  editorActive.value = true;
  void bindFocusListener();
  void checkExternalChanges();
  queueGitLineMarkers(120);
  // 打开/切回编辑器页时，文件树立即定位到当前正在编辑的文件
  revealActiveDocument();
});

onDeactivated(() => {
  editorActive.value = false;
  unbindFocusListener();
});

onBeforeUnmount(() => {
  unbindFocusListener();
  if (gitRefreshTimer) clearTimeout(gitRefreshTimer);
  if (gitMarkersTimer) clearTimeout(gitMarkersTimer);
});

/***********************Git 修改行标记*********************/
const gitLineMarkers = ref<EditorLineMarkers | null>(null);
let gitMarkersTimer: ReturnType<typeof setTimeout> | null = null;
let gitMarkersToken = 0;
let lastActiveDocumentKey = '';

async function refreshGitLineMarkers(): Promise<void> {
  const document = activeDocument.value;
  const currentKey = document ? `${props.project.id}:${document.relativePath}` : '';

  // 仅在切换到不同文件时才重置之前的标记；在当前文件保存/刷新时平滑保留，避免画面闪烁
  if (currentKey !== lastActiveDocumentKey) {
    lastActiveDocumentKey = currentKey;
    gitLineMarkers.value = null;
  }

  if (!document || document.kind !== 'text' || document.loading || document.error || document.largeFile) {
    if (gitLineMarkers.value !== null) gitLineMarkers.value = null;
    return;
  }

  const isRepo = await gitStore.checkGitRepo(props.project.id, props.project.path);
  if (!isRepo) {
    if (gitLineMarkers.value !== null) gitLineMarkers.value = null;
    return;
  }

  const token = ++gitMarkersToken;
  try {
    // 直接读 diff，不写入 git 选中桶，避免污染 Diff 页状态
    const [unstaged, staged] = await Promise.all([
      api.gitDiff(props.project.path, document.relativePath, false).catch(() => ''),
      api.gitDiff(props.project.path, document.relativePath, true).catch(() => ''),
    ]);
    if (token !== gitMarkersToken) return;
    // unstaged 与 staged 行号坐标系不完全一致，合并结果为近似显示
    // deleted 存「删除块前一行」，编辑器画在两行之间
    const display = toDisplayLineMarkers(mergeLineMarkers(
      parseUnifiedDiffLineMarkers(unstaged),
      parseUnifiedDiffLineMarkers(staged),
    ));
    const nextMarkers = isEmptyLineMarkers(display) ? null : display;
    if (!areLineMarkersEqual(gitLineMarkers.value, nextMarkers)) {
      gitLineMarkers.value = nextMarkers;
    }
  } catch {
    if (token === gitMarkersToken && gitLineMarkers.value !== null) {
      gitLineMarkers.value = null;
    }
  }
}

function queueGitLineMarkers(delay = 350): void {
  if (gitMarkersTimer) clearTimeout(gitMarkersTimer);
  gitMarkersTimer = setTimeout(() => {
    gitMarkersTimer = null;
    void refreshGitLineMarkers();
  }, delay);
}

watch(
  () => [props.project.id, activeDocument.value?.relativePath, activeDocument.value?.loading],
  () => queueGitLineMarkers(80),
  { immediate: true },
);

defineExpose({ refreshGitLineMarkers: () => queueGitLineMarkers(0) });

/***********************外部链接*********************/
async function handleOpenUrl(url: string): Promise<void> {
  try {
    await api.openUrl(url);
  } catch (error) {
    ElMessage.error(String(error));
  }
}
</script>

<template>
  <div class="workspace-editor flex h-full min-h-0 flex-col" @pointerenter="handleWindowFocus">
    <div class="workspace-editor-toolbar flex shrink-0 items-center gap-1 border-b px-2 py-1">
      <div class="workspace-editor-tabs flex min-w-0 flex-1 items-center overflow-x-auto">
        <button
          v-for="key in session.tabs"
          :key="key"
          type="button"
          class="workspace-editor-tab"
          :class="{ active: session.activePath === key }"
          @click="selectTab(key)"
        >
          <div :class="getFileIconClass(documentForKey(key)?.name || key, false)" class="text-xs shrink-0" />
          <span class="truncate">{{ documentForKey(key)?.name }}</span>
          <span v-if="documentForKey(key)?.dirty" class="workspace-editor-dirty" title="未保存">●</span>
          <span class="workspace-editor-close" title="关闭" @click.stop="documentForKey(key) && closeTab(documentForKey(key)!)">×</span>
        </button>
      </div>
      <button type="button" class="editor-action-btn" :title="t('editor.searchFilesTitle')" @click="emit('openSearch', 'files')">
        <div class="i-mdi-file-find-outline" />
      </button>
      <button type="button" class="editor-action-btn" :title="t('editor.searchContentTitle')" @click="emit('openSearch', 'content')">
        <div class="i-mdi-text-search" />
      </button>
      <button type="button" class="editor-action-btn" :disabled="saveBusy" title="保存当前文件" @click="saveCurrent">
        <div class="i-mdi-content-save-outline" />
      </button>
      <button type="button" class="editor-action-btn" :disabled="saveBusy" title="保存全部" @click="saveAll">
        <div class="i-mdi-content-save-all-outline" />
      </button>
      <button type="button" class="editor-action-btn" title="关闭其他" @click="closeOthers">
        <div class="i-mdi-close-box-multiple-outline" />
      </button>
      <button type="button" class="editor-action-btn" title="关闭已保存" @click="closeSaved">
        <div class="i-mdi-close-box-outline" />
      </button>
    </div>

    <div v-if="!activeDocument" class="workspace-editor-empty flex min-h-0 flex-1 items-center justify-center">
      <div class="text-sm text-slate-400">双击左侧文件开始编辑</div>
    </div>
    <template v-else>
      <div v-if="activeDocument.loading" class="editor-state flex min-h-0 flex-1 flex-col items-center justify-center gap-3" aria-live="polite">
        <div class="editor-loading-spinner" aria-hidden="true" />
        <div class="editor-state-title">正在加载 {{ activeDocument.name }}</div>
        <div class="editor-state-detail">请稍候…</div>
      </div>
      <div v-else-if="activeDocument.kind === 'text' && activeDocument.largeFile" class="editor-state flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
        <div class="i-mdi-file-alert-outline editor-state-icon" aria-hidden="true" />
        <div class="editor-state-title">文件超过 5 MB</div>
        <div class="editor-state-detail">为保持编辑器流畅，该文件未加载到 CodeMirror。</div>
        <button type="button" class="editor-external-btn" @click="openExternal(activeDocument)">用系统程序打开</button>
      </div>
      <div v-else-if="activeDocument.error" class="editor-state flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
        <div class="i-mdi-alert-circle-outline editor-state-icon is-error" aria-hidden="true" />
        <div class="editor-state-title">加载失败</div>
        <div class="editor-state-detail">{{ documentErrorLabel(activeDocument) }}</div>
        <div class="editor-state-actions">
          <button type="button" class="editor-external-btn" @click="retryDocument(activeDocument)">重试</button>
          <button type="button" class="editor-external-btn" @click="openExternal(activeDocument)">外部打开</button>
        </div>
      </div>
      <div v-else-if="activeDocument.kind === 'text' && activeDocument.readOnly" class="editor-notice flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <div class="i-mdi-lock-outline" />
        <span v-if="activeDocument.protectedFile">文件大于 2 MB，已以只读模式打开。</span>
        <span v-else-if="activeDocument.encoding === 'other'">该文件不是 UTF-8，当前仅预览，保存请使用外部编辑器。</span>
        <span v-else>该文件当前为只读，保存请使用外部编辑器。</span>
        <button type="button" class="editor-external-btn" @click="openExternal(activeDocument)">外部打开</button>
      </div>
      <ImageDocumentView v-if="activeDocument.kind === 'image' && !activeDocument.loading && !activeDocument.error" :document="activeDocument" />
      <LightweightEditor
        v-else-if="activeDocument.kind === 'text' && !activeDocument.loading && !activeDocument.error && !activeDocument.largeFile"
        :key="activeDocument.relativePath"
        :model-value="activeDocument.content"
        :language="activeDocument.language"
        :read-only="activeDocument.readOnly || !!activeDocument.missing"
        :dark="isDark"
        :line-markers="gitLineMarkers"
        :initial-line="revealLine"
        :project-path="props.project.path"
        :current-path="activeDocument.relativePath"
        @update:model-value="editorStore.updateContent(props.project.id, activeDocument.relativePath, $event)"
        @save="saveCurrent"
        @jump-to-file="emit('openFile', $event.relativePath, $event.line)"
        @open-url="handleOpenUrl"
      />
    </template>
  </div>
</template>

<style scoped>
.workspace-editor {
  background: var(--app-surface);
}
.workspace-editor-toolbar {
  min-height: 38px;
  background: var(--app-surface-soft);
}
.workspace-editor-tabs {
  gap: 2px;
}
.workspace-editor-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 96px;
  max-width: 190px;
  height: var(--app-control-height-sm);
  padding: 0 8px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--app-text-muted);
  font-size: var(--app-font-control);
  line-height: var(--app-line-height-control);
  text-align: left;
}
.workspace-editor-tab.active {
  border-bottom-color: var(--app-primary);
  background: var(--app-surface);
  color: var(--app-text);
}
.workspace-editor-dirty {
  color: var(--app-warning);
  font-size: var(--app-font-meta);
}
.workspace-editor-close {
  margin-left: auto;
  color: var(--app-text-muted);
  font-size: 16px;
  line-height: 1;
}
.workspace-editor-close:hover {
  color: var(--app-danger);
}
.editor-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--app-text-secondary);
}
.editor-action-btn:hover:not(:disabled) {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}
.editor-action-btn:disabled {
  opacity: 0.45;
}
.workspace-editor-empty {
  background: var(--app-surface);
}
.editor-state {
  background: var(--app-surface);
  color: var(--app-text-secondary);
  text-align: center;
}
.editor-state-title {
  color: var(--app-text);
  font-size: var(--app-font-body);
  line-height: var(--app-line-height-body);
  font-weight: 600;
}
.editor-state-detail {
  max-width: 420px;
  color: var(--app-text-muted);
  font-size: var(--app-font-meta);
  line-height: var(--app-line-height-body);
}
.editor-state-icon {
  color: var(--app-warning);
  font-size: 28px;
}
.editor-state-icon.is-error {
  color: var(--app-danger);
}
.editor-state-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.editor-loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid color-mix(in srgb, var(--app-primary) 22%, transparent);
  border-top-color: var(--app-primary);
  border-radius: 50%;
  animation: editor-spin 0.8s linear infinite;
}
@keyframes editor-spin {
  to { transform: rotate(360deg); }
}
.editor-notice {
  color: var(--app-warning);
  font-size: var(--app-font-control);
}
.editor-external-btn {
  margin-left: auto;
  padding: 4px 8px;
  border: 1px solid var(--app-border);
  border-radius: 4px;
  background: var(--app-surface-soft);
  color: var(--app-text-secondary);
  font-size: var(--app-font-control);
  line-height: var(--app-line-height-control);
}
.editor-external-btn:hover {
  border-color: var(--app-primary);
  color: var(--app-primary);
}
</style>
