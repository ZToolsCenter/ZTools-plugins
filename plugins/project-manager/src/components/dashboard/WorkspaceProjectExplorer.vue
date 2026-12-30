<script setup lang="ts">
import { computed, nextTick, onDeactivated, onMounted, onUnmounted, ref, watch, useTemplateRef } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useI18n } from 'vue-i18n';
import type { GitFileStatus, Project } from '../../types';
import { api } from '../../api';
import { useGitStore } from '../../stores/git';
import { useProjectStore } from '../../stores/project';
import { useSettingsStore } from '../../stores/settings';
import { useWorkspaceEditorStore } from '../../stores/workspaceEditor';
import { useProjectExternalActions } from '../../composables/useProjectExternalActions';
import { useOverlayZIndex } from '../../composables/useOverlayZIndex';
import { fileKind } from '../../utils/fileTypes';
import { getProjectCommandRunId } from '../../utils/projectCommands';
import { getProjectQuickCommandLabel, resolveProjectQuickCommands } from '../../utils/projectQuickCommands';
import { clampContextMenuPosition } from '../../utils/contextMenuPosition';
import {
  clampWorkspaceExplorerWidth,
  persistWorkspaceExplorerWidth,
  readWorkspaceExplorerWidth,
  WORKSPACE_EXPLORER_MAX_WIDTH,
  WORKSPACE_EXPLORER_MIN_WIDTH,
} from '../../utils/workspaceExplorerLayout';
import { joinAbsolutePath, joinWorkspacePath, normalizeWorkspaceRelativePath, parentWorkspacePath, relativePathUnder } from '../../utils/workspacePath';
import { cleanupRemovedExplorerProjects, setExplorerExpanded } from '../../utils/workspaceExplorerState';
import { explorerVisibilityForPath } from '../../utils/explorerVisibility';
import { notifyProjectFilesChanged } from '../../utils/projectFilesChanged';
import ProjectExplorerNode, { type ExplorerContextPayload, type ExplorerOpenProjectMenu, type ExplorerProjectAction } from './ProjectExplorerNode.vue';

const props = defineProps<{
  rootId: string;
  targetProjectId?: string | null;
  selectedProjectId: string | null;
}>();

const emit = defineEmits<{
  selectProject: [project: Project];
  editProject: [project: Project];
  scanProject: [project: Project];
}>();

const projectStore = useProjectStore();
const settingsStore = useSettingsStore();
const editorStore = useWorkspaceEditorStore();
const gitStore = useGitStore();
const { t } = useI18n();
const rootProject = computed(() => projectStore.projects.find(project => project.id === props.rootId) || null);
const workspaceRootKey = computed(() => rootProject.value?.path || props.rootId);
const showHidden = ref(false);
const showHeavy = ref(false);
const refreshToken = ref(0);
const isRefreshing = ref(false);

async function refreshExplorer(): Promise<void> {
  if (isRefreshing.value) return;
  isRefreshing.value = true;
  try {
    refreshToken.value += 1;
    if (rootProject.value) {
      void gitStore.refreshStatus(rootProject.value.id, rootProject.value.path);
      // 用户主动刷新文件列表时一并重新识别项目类型：
      // 在外部 clone / pull 完代码后，点这里就能立刻收到更新提示，不必等轮询
      notifyProjectFilesChanged(rootProject.value.path);
    }
  } finally {
    setTimeout(() => {
      isRefreshing.value = false;
    }, 400);
  }
}
const selectedFileKey = ref<string | null>(null);
/** 定位请求序号：连续 reveal 时丢弃过期的等待，避免旧请求把列表滚到错位置 */
let revealToken = 0;
const treeRef = useTemplateRef<HTMLElement>('treeRef');

/***********************共用操作菜单*********************/
const contextMenuRef = useTemplateRef<HTMLElement>('contextMenuRef');
const contextMenu = ref<{ x: number; y: number; payload: ExplorerContextPayload } | null>(null);
const contextMenuStyle = ref({ left: '0px', top: '0px' });
const openProjectMenu = computed<ExplorerOpenProjectMenu | null>(() => {
  const payload = contextMenu.value?.payload;
  return payload?.buttonMenu ? { projectId: payload.project.id, trigger: payload.buttonMenu.trigger } : null;
});
const menuQuickCommands = computed(() => {
  const payload = contextMenu.value?.payload;
  if (payload?.kind !== 'project') return [];
  const project = payload.project;
  return resolveProjectQuickCommands(project).map(command => {
    const key = getProjectCommandRunId(project.id, command.type, command.id);
    const running = !!projectStore.runningStatus[key];
    const label = t(running ? 'dashboard.stopCommand' : 'dashboard.runCommand', {
      command: getProjectQuickCommandLabel(project, command, t),
    });
    return { command, key, running, label };
  });
});
/***********************浮层层级*********************/
const contextMenuZIndex = useOverlayZIndex(() => contextMenu.value !== null);

const actionProject = ref<Project | null>(null);
const explorerWidth = ref(readWorkspaceExplorerWidth(settingsStore.settings));
const resizingExplorer = ref(false);
const explorerResizeStartX = ref(0);
const explorerResizeStartWidth = ref(explorerWidth.value);
let previousBodyCursor = '';
let previousBodyUserSelect = '';
const { openEditor, openTerminal, openFolder } = useProjectExternalActions(() => actionProject.value);
const gitStatusMaps = computed<Record<string, ReadonlyMap<string, GitFileStatus>>>(() => {
  const maps: Record<string, ReadonlyMap<string, GitFileStatus>> = {};
  for (const project of projectStore.projects) {
    if (!gitStore.isGitRepo[project.id]) continue;
    const status = gitStore.getStatus(project.id);
    if (!status) continue;
    const map = new Map<string, GitFileStatus>();
    for (const file of [...status.staged, ...status.unstaged, ...status.untracked, ...status.conflicted]) {
      map.set(file.path.replace(/\\/g, '/'), file);
    }
    maps[project.id] = map;
  }
  return maps;
});

function projectById(id: string | null | undefined): Project | null {
  return id ? projectStore.projects.find(project => project.id === id) || null : null;
}

function isGitProject(project: Project): boolean {
  return gitStore.isGitRepo[project.id] === true;
}

function reportExplorerError(operation: string, error: unknown): void {
  console.error(`Explorer ${operation} failed`, error);
  ElMessage.error(`${t('common.error')}: ${String(error)}`);
}

function expandTargetAncestors(projectId: string | null): void {
  const root = rootProject.value;
  if (!root) return;
  setExplorerExpanded(workspaceRootKey.value, `project:${root.id}`, true);
  const seen = new Set<string>();
  let current = projectById(projectId);
  while (current && current.id !== root.id && !seen.has(current.id)) {
    seen.add(current.id);
    setExplorerExpanded(workspaceRootKey.value, `project:${current.id}`, true);
    current = projectById(current.parentId);
  }
}

function clampExplorerWidth(width: number): number {
  return clampWorkspaceExplorerWidth(width);
}

function persistExplorerWidth(): void {
  persistWorkspaceExplorerWidth(settingsStore.settings, explorerWidth.value);
}

function resizeExplorer(event: PointerEvent): void {
  if (!resizingExplorer.value) return;
  explorerWidth.value = clampExplorerWidth(explorerResizeStartWidth.value + event.clientX - explorerResizeStartX.value);
}

function finishExplorerResize(shouldPersist: boolean): void {
  if (!resizingExplorer.value) return;
  document.removeEventListener('pointermove', resizeExplorer, true);
  document.removeEventListener('pointerup', finishExplorerResizeOnPointerUp, true);
  document.removeEventListener('pointercancel', finishExplorerResizeOnPointerCancel, true);
  if (!shouldPersist) explorerWidth.value = explorerResizeStartWidth.value;
  if (shouldPersist) persistExplorerWidth();
  document.body.style.cursor = previousBodyCursor;
  document.body.style.userSelect = previousBodyUserSelect;
  resizingExplorer.value = false;
}

function finishExplorerResizeOnPointerUp(): void {
  finishExplorerResize(true);
}

function finishExplorerResizeOnPointerCancel(): void {
  finishExplorerResize(false);
}

function startExplorerResize(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  explorerResizeStartX.value = event.clientX;
  explorerResizeStartWidth.value = explorerWidth.value;
  previousBodyCursor = document.body.style.cursor;
  previousBodyUserSelect = document.body.style.userSelect;
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  resizingExplorer.value = true;
  document.addEventListener('pointermove', resizeExplorer, true);
  document.addEventListener('pointerup', finishExplorerResizeOnPointerUp, true);
  document.addEventListener('pointercancel', finishExplorerResizeOnPointerCancel, true);
}

function handleExplorerResizeKeydown(event: KeyboardEvent): void {
  const step = event.shiftKey ? 40 : 16;
  let nextWidth: number | null = null;
  if (event.key === 'ArrowLeft') {
    nextWidth = explorerWidth.value - step;
  } else if (event.key === 'ArrowRight') {
    nextWidth = explorerWidth.value + step;
  } else if (event.key === 'Home') {
    nextWidth = WORKSPACE_EXPLORER_MIN_WIDTH;
  } else if (event.key === 'End') {
    nextWidth = WORKSPACE_EXPLORER_MAX_WIDTH;
  }
  if (nextWidth !== null) {
    explorerWidth.value = clampExplorerWidth(nextWidth);
    persistExplorerWidth();
    event.preventDefault();
  }
}

watch(() => settingsStore.settings.workspaceExplorerWidth, value => {
  if (!resizingExplorer.value) explorerWidth.value = readWorkspaceExplorerWidth({ workspaceExplorerWidth: value });
});

/***********************项目选择与文件定位*********************/
// 进入工作区时定位目标。行内操作也能切换右侧面板，但由选择触发的更新不改变目录状态。
watch([() => props.rootId, () => props.targetProjectId], () => {
  expandTargetAncestors(props.selectedProjectId);
}, { immediate: true });
watch(() => props.rootId, () => {
  revealToken += 1;
  selectedFileKey.value = null;
  contextMenu.value = null;
  refreshToken.value += 1;
});
watch(
  () => projectStore.projects.map(project => project.id).join('|'),
  () => cleanupRemovedExplorerProjects(workspaceRootKey.value, new Set(projectStore.projects.map(project => project.id))),
  { immediate: true },
);

function selectProject(project: Project, expandTree = false): void {
  if (expandTree && project.id !== props.selectedProjectId) expandTargetAncestors(project.id);
  selectedFileKey.value = null;
  emit('selectProject', project);
}

function selectFile(project: Project, relativePath: string): void {
  selectedFileKey.value = `${project.id}:${relativePath}`;
}

/** 沿路径展开项目与目录节点，便于 reveal 选中 */
function expandPathForReveal(projectId: string, relativePath: string): void {
  const rootKey = workspaceRootKey.value;
  // 展开从根到目标项目的祖先链
  let current: Project | undefined = projectById(projectId) || undefined;
  const chain: Project[] = [];
  const seen = new Set<string>();
  while (current && !seen.has(current.id) && chain.length < 16) {
    seen.add(current.id);
    chain.unshift(current);
    current = current.parentId ? projectById(current.parentId) || undefined : undefined;
  }
  for (const node of chain) {
    setExplorerExpanded(rootKey, `project:${node.id}`, true);
  }
  // 物理目录下的子项目由目录节点渲染，需要逐级展开父项目中的目录才能露出项目行
  for (let i = 1; i < chain.length; i += 1) {
    const parent = chain[i - 1];
    const child = chain[i];
    if (!parent || !child) continue;
    const relative = relativePathUnder(parent.path, child.path);
    if (!relative) continue;
    let projectAcc = '';
    for (const segment of relative.split('/').filter(Boolean)) {
      projectAcc = projectAcc ? `${projectAcc}/${segment}` : segment;
      setExplorerExpanded(rootKey, `dir:${parent.id}:${projectAcc}`, true);
    }
  }
  // 展开目标文件所在目录前缀
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  let acc = '';
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    setExplorerExpanded(rootKey, `dir:${projectId}:${acc}`, true);
  }
}

/** 目标路径落在默认隐藏/重目录里时，自动打开对应显示开关，否则行永远不会被渲染 */
function ensureRevealVisibility(relativePath: string): void {
  const required = explorerVisibilityForPath(relativePath);
  if (required.showHidden && !showHidden.value) showHidden.value = true;
  if (required.showHeavy && !showHeavy.value) showHeavy.value = true;
}

/** 展开是逐层异步 readDir，行出现的时间不确定，按帧轮询直到超时 */
async function waitForRevealedRow(token: number, timeout = 2000): Promise<HTMLElement | null> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (token !== revealToken) return null;
    // 先等一次渲染：否则会先命中上一次选中、尚未移除 is-selected 的旧行
    await nextTick();
    const row = treeRef.value?.querySelector<HTMLElement>('.explorer-file-row.is-selected');
    if (row) return row;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return null;
}

/** 只在行不可见时滚动，避免用户双击已可见文件时列表跳动 */
function scrollRevealedRowIntoView(row: HTMLElement): void {
  const container = treeRef.value;
  if (!container) return;
  const rowRect = row.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  if (rowRect.top >= containerRect.top && rowRect.bottom <= containerRect.bottom) return;
  const offset = rowRect.top - containerRect.top;
  container.scrollTop += offset - container.clientHeight / 2 + rowRect.height / 2;
}

async function applyExplorerReveal(projectId: string, rawRelativePath: string): Promise<void> {
  const target = projectById(projectId);
  if (!target || !rootProject.value) return;
  const relativePath = rawRelativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const token = ++revealToken;
  if (target.id !== props.selectedProjectId) emit('selectProject', target);
  ensureRevealVisibility(relativePath);
  expandPathForReveal(projectId, relativePath);
  selectFile(target, relativePath);
  const row = await waitForRevealedRow(token);
  if (!row) return;
  scrollRevealedRowIntoView(row);
}

function consumePendingReveal(): void {
  if (projectStore.requestedRevealToken <= 0) return;
  const request = projectStore.consumeExplorerReveal();
  if (!request) return;
  void applyExplorerReveal(request.projectId, request.relativePath);
}

watch(() => projectStore.requestedRevealToken, () => {
  const request = projectStore.consumeExplorerReveal();
  if (!request) return;
  void applyExplorerReveal(request.projectId, request.relativePath);
});

async function openFile(project: Project, relativePath: string): Promise<void> {
  selectProject(project);
  selectFile(project, relativePath);
  try {
    if (fileKind(relativePath) === 'binary') {
      await api.openPath(joinAbsolutePath(project.path, relativePath));
      return;
    }
    const opening = editorStore.openFile(project, relativePath);
    projectStore.requestRightTab('editor', project.id);
    await opening;
  } catch (error) {
    reportExplorerError('open file', error);
  }
}

function updateContextMenuPosition(): void {
  const menu = contextMenu.value;
  const element = contextMenuRef.value;
  if (!menu || !element) return;
  const { offsetWidth, offsetHeight } = element;
  const anchor = menu.payload.buttonMenu?.anchor.getBoundingClientRect();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const x = anchor ? anchor.right - offsetWidth : menu.x;
  // 按钮下方空间不足时优先向上打开，避免菜单盖住触发按钮。
  const y = anchor
    ? (anchor.bottom + offsetHeight + 12 <= viewport.height ? anchor.bottom + 4 : anchor.top - offsetHeight - 4)
    : menu.y;
  const position = clampContextMenuPosition(x, y, offsetWidth, offsetHeight, viewport);
  contextMenuStyle.value = { left: `${position.left}px`, top: `${position.top}px` };
}

function showContextMenu(event: MouseEvent, payload: ExplorerContextPayload): void {
  // 三点、右键和快捷命令选择共用一个菜单槽，点击同一个按钮时收起。
  const anchor = payload.buttonMenu?.anchor;
  if (anchor && contextMenu.value?.payload.buttonMenu?.anchor === anchor) {
    closeContextMenu();
    return;
  }
  contextMenu.value = { x: event.clientX, y: event.clientY, payload };
  void nextTick(updateContextMenuPosition);
}

function closeContextMenu(): void {
  contextMenu.value = null;
}

function closeOnViewportChange(event: Event): void {
  if (event.target instanceof Node && contextMenuRef.value?.contains(event.target)) return;
  closeContextMenu();
}

function menuTargetDirectory(payload: ExplorerContextPayload): string {
  return payload.isDirectory ? payload.relativePath : parentWorkspacePath(payload.relativePath);
}

function promptValue(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object' && 'value' in raw) return String((raw as { value: unknown }).value).trim();
  return '';
}

async function promptName(title: string, value = ''): Promise<string | null> {
  try {
    const result = await ElMessageBox.prompt('请输入名称', title, {
      inputValue: value,
      inputPattern: /.+/,
      inputErrorMessage: '名称不能为空',
      confirmButtonText: '确定',
      cancelButtonText: '取消',
    });
    const next = promptValue(result);
    return next || null;
  } catch {
    return null;
  }
}

async function createItem(kind: 'file' | 'directory'): Promise<void> {
  const menu = contextMenu.value;
  if (!menu) return;
  const { payload } = menu;
  closeContextMenu();
  const name = await promptName(kind === 'file' ? '新建文件' : '新建文件夹');
  if (!name) return;
  try {
    const relativePath = joinWorkspacePath(menuTargetDirectory(payload), name);
    if (kind === 'file') await api.workspaceCreateFile(payload.project.path, relativePath);
    else await api.workspaceCreateDirectory(payload.project.path, relativePath);
    refreshToken.value += 1;
    ElMessage.success(t('common.created'));
  } catch (error) {
    reportExplorerError(kind === 'file' ? 'create file' : 'create folder', error);
  }
}

async function renameItem(): Promise<void> {
  const menu = contextMenu.value;
  if (!menu) return;
  const { payload } = menu;
  closeContextMenu();
  const name = await promptName('重命名', payload.name);
  if (!name) return;
  try {
    const from = normalizeWorkspaceRelativePath(payload.relativePath, false);
    const to = joinWorkspacePath(parentWorkspacePath(from), name);
    await api.workspaceRename(payload.project.path, from, to);
    await editorStore.renamePath(payload.project.id, from, to, payload.project.path);
    refreshToken.value += 1;
    ElMessage.success(t('common.renamed'));
  } catch (error) {
    reportExplorerError('rename item', error);
  }
}

async function trashItem(): Promise<void> {
  const menu = contextMenu.value;
  if (!menu) return;
  const { payload } = menu;
  closeContextMenu();
  let permanent = false;
  try {
    permanent = (await api.workspaceTrashMode()) === 'permanent';
  } catch (error) {
    reportExplorerError('read delete mode', error);
    return;
  }
  try {
    await ElMessageBox.confirm(
      permanent ? `「${payload.name}」将被永久删除，确定继续吗？` : `确定将「${payload.name}」移到回收站吗？`,
      permanent ? '永久删除' : '移到回收站',
      { type: 'warning', confirmButtonText: permanent ? '永久删除' : '确定', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await api.workspaceTrash(payload.project.path, payload.relativePath);
    editorStore.markMissing(payload.project.id, payload.relativePath);
    refreshToken.value += 1;
    ElMessage.success(t('common.deleted'));
  } catch (error) {
    reportExplorerError('delete item', error);
  }
}

async function copyPath(full: boolean): Promise<void> {
  const payload = contextMenu.value?.payload;
  if (!payload) return;
  const path = full ? joinAbsolutePath(payload.project.path, payload.relativePath) : payload.relativePath;
  closeContextMenu();
  try {
    await navigator.clipboard.writeText(path);
    ElMessage.success(t('dashboard.pathCopied'));
  } catch (error) {
    reportExplorerError('copy path', error);
  }
}

async function revealItem(): Promise<void> {
  const payload = contextMenu.value?.payload;
  if (!payload) return;
  closeContextMenu();
  try {
    await api.revealInFolder(joinAbsolutePath(payload.project.path, payload.relativePath));
  } catch (error) {
    reportExplorerError('reveal item', error);
  }
}

async function externalOpen(): Promise<void> {
  const payload = contextMenu.value?.payload;
  if (!payload) return;
  closeContextMenu();
  const target = joinAbsolutePath(payload.project.path, payload.relativePath);
  try {
    if (payload.isDirectory) await api.openFolder(target);
    else await api.openPath(target);
  } catch (error) {
    reportExplorerError('open external item', error);
  }
}

async function editorOpen(): Promise<void> {
  const payload = contextMenu.value?.payload;
  if (!payload) return;
  closeContextMenu();
  await openFile(payload.project, payload.relativePath);
}

async function copyProjectPath(): Promise<void> {
  const project = contextMenu.value?.payload.project;
  if (!project) return;
  closeContextMenu();
  try {
    await navigator.clipboard.writeText(project.path);
    ElMessage.success(t('dashboard.pathCopied'));
  } catch (error) {
    reportExplorerError('copy project path', error);
  }
}

/***********************项目操作派发*********************/
async function handleProjectAction(project: Project, action: ExplorerProjectAction): Promise<void> {
  closeContextMenu();
  if (typeof action === 'object') {
    const key = getProjectCommandRunId(project.id, action.type, action.id);
    if (projectStore.runningStatus[key]) {
      await projectStore.stopProject(project, action.id, action.type);
    } else {
      if (project.id !== props.selectedProjectId) selectProject(project);
      if (action.type === 'script') await projectStore.runProject(project, action.id);
      else await projectStore.runCustomCommand(project, action.id);
    }
    return;
  }
  if (action === 'git') {
    selectProject(project);
    projectStore.requestRightTab('git', project.id);
    return;
  }
  if (action === 'pin') {
    if (project.pinned) projectStore.unpinProject(project.id);
    else projectStore.pinProject(project.id);
    return;
  }
  if (action === 'delete') {
    const hasChildren = projectStore.getChildren(project.id).length > 0;
    const projectIds = [project.id, ...projectStore.collectDescendantIds(project.id)];
    const dirtyWarning = editorStore.hasDirtyDocuments(projectIds)
      ? '\n\n该项目有未保存的编辑器内容，移除后这些文档会关闭。'
      : '';
    try {
      await ElMessageBox.confirm(
        `${hasChildren ? `项目「${project.name}」及其子项目将从项目管理器移除，不会删除磁盘文件。` : `确定从项目管理器移除项目「${project.name}」吗？不会删除磁盘文件。`}${dirtyWarning}`,
        '从列表移除',
        { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消' },
      );
      projectStore.removeProject(project.id);
      ElMessage.success('已从列表移除项目');
    } catch {
      // 用户取消确认时不打断 Explorer。
    }
    return;
  }
  if (action === 'edit') {
    emit('editProject', project);
    return;
  }
  if (action === 'scan') {
    emit('scanProject', project);
    return;
  }
  actionProject.value = project;
  if (action === 'terminal') {
    await openTerminal();
    return;
  }
  if (action === 'editor') {
    await openEditor();
    return;
  }
  if (action === 'folder') await openFolder();
}

async function handleContextProjectAction(action: ExplorerProjectAction): Promise<void> {
  const project = contextMenu.value?.payload.project;
  if (!project) return;
  await handleProjectAction(project, action);
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && contextMenu.value) {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu();
  }
}

function closeOnDocumentMouseDown(event: MouseEvent): void {
  const target = event.target;
  if (target instanceof Node && (
    contextMenuRef.value?.contains(target) || contextMenu.value?.payload.buttonMenu?.anchor.contains(target)
  )) return;
  closeContextMenu();
}

onMounted(() => {
  document.addEventListener('mousedown', closeOnDocumentMouseDown, true);
  document.addEventListener('click', closeContextMenu);
  document.addEventListener('wheel', closeOnViewportChange, true);
  document.addEventListener('scroll', closeOnViewportChange, true);
  document.addEventListener('keydown', handleKeydown, true);
  window.addEventListener('resize', closeOnViewportChange);
  // 进入工作区前（例如主页）就已经请求过定位时，挂载后补一次
  consumePendingReveal();
});

onDeactivated(closeContextMenu);

onUnmounted(() => {
  finishExplorerResize(false);
  document.removeEventListener('mousedown', closeOnDocumentMouseDown, true);
  document.removeEventListener('click', closeContextMenu);
  document.removeEventListener('wheel', closeOnViewportChange, true);
  document.removeEventListener('scroll', closeOnViewportChange, true);
  document.removeEventListener('keydown', handleKeydown, true);
  window.removeEventListener('resize', closeOnViewportChange);
});
</script>

<template>
  <aside
    class="workspace-project-explorer relative flex h-full min-h-0 shrink-0 flex-col border-r"
    :style="{ width: `${explorerWidth}px` }"
  >
    <div class="explorer-header flex shrink-0 items-center border-b">
      <span class="explorer-title">PROJECT EXPLORER</span>
      <button type="button" class="explorer-header-btn" title="显示选项" @click="showHidden = !showHidden">
        <div class="i-mdi-eye-outline" />
      </button>
      <button type="button" class="explorer-header-btn" :class="{ active: showHeavy }" title="显示依赖/构建目录" @click="showHeavy = !showHeavy">
        <div class="i-mdi-package-variant-closed" />
      </button>
      <button type="button" class="explorer-header-btn" :title="t('common.refresh') || '刷新文件列表'" @click="refreshExplorer">
        <div class="i-mdi-refresh" :class="{ 'animate-spin': isRefreshing }" />
      </button>
    </div>
    <div v-if="!rootProject" class="app-text-body flex min-h-0 flex-1 items-center justify-center text-slate-400">项目不存在</div>
    <div v-else ref="treeRef" class="explorer-tree min-h-0 flex-1 overflow-y-auto py-1 custom-scrollbar">
      <ProjectExplorerNode
        :key="`${rootProject.id}:${refreshToken}`"
        :project="rootProject"
        :workspace-root-id="workspaceRootKey"
        :depth="0"
        :selected-project-id="selectedProjectId"
        :open-project-menu="openProjectMenu"
        :selected-file-key="selectedFileKey"
        :show-hidden="showHidden"
        :show-heavy="showHeavy"
        :git-status-maps="gitStatusMaps"
        @select-project="selectProject($event, true)"
        @edit-project="emit('editProject', $event)"
        @scan-project="emit('scanProject', $event)"
        @select-file="selectFile"
        @open-file="openFile"
        @project-action="handleProjectAction"
        @context-menu="showContextMenu"
      />
    </div>
    <div
      class="explorer-resize-handle"
      :class="{ 'is-resizing': resizingExplorer }"
      role="separator"
      aria-label="调整项目浏览器宽度"
      aria-orientation="vertical"
      :aria-valuenow="explorerWidth"
      :aria-valuemin="WORKSPACE_EXPLORER_MIN_WIDTH"
      :aria-valuemax="WORKSPACE_EXPLORER_MAX_WIDTH"
      tabindex="0"
      @pointerdown="startExplorerResize"
      @keydown="handleExplorerResizeKeydown"
    />
  </aside>

  <Teleport to="body">
    <div
      v-if="contextMenu"
      ref="contextMenuRef"
      class="workspace-context-menu fixed py-1"
      :style="[contextMenuStyle, { zIndex: contextMenuZIndex }]"
      @mousedown.stop
      @click.stop
      @contextmenu.stop.prevent
    >
      <template v-if="contextMenu.payload.kind === 'project'">
        <button
          v-for="{ command, key, running, label } in menuQuickCommands"
          :key="key"
          type="button"
          class="context-item"
          :title="label"
          @click="handleContextProjectAction(command)"
        >
          <div :class="running ? 'i-mdi-stop' : 'i-mdi-play'" />
          <span>{{ label }}</span>
        </button>
        <template v-if="contextMenu.payload.buttonMenu?.trigger !== 'commands'">
          <div v-if="menuQuickCommands.length > 0" class="context-separator" />
          <button v-if="isGitProject(contextMenu.payload.project)" type="button" class="context-item" @click="handleContextProjectAction('git')">
            <div class="i-mdi-source-branch" />
            <span>Git</span>
          </button>
          <button type="button" class="context-item" @click="handleContextProjectAction('terminal')">
            <div class="i-mdi-console-line" />
            <span>{{ t('dashboard.openInTerminal') }}</span>
          </button>
          <button type="button" class="context-item" @click="handleContextProjectAction('editor')">
            <div class="i-mdi-code-tags" />
            <span>{{ t('dashboard.openInEditor') }}</span>
          </button>
          <button type="button" class="context-item" @click="handleContextProjectAction('folder')">
            <div class="i-mdi-folder-open-outline" />
            <span>{{ t('dashboard.openFolder') }}</span>
          </button>
          <button type="button" class="context-item" @click="copyProjectPath">
            <div class="i-mdi-content-copy" />
            <span>{{ t('dashboard.copyProjectPath') }}</span>
          </button>
          <button type="button" class="context-item" @click="createItem('file')">
            <div class="i-mdi-file-plus-outline" />
            <span>{{ t('dashboard.newFile') }}</span>
          </button>
          <button type="button" class="context-item" @click="createItem('directory')">
            <div class="i-mdi-folder-plus-outline" />
            <span>{{ t('dashboard.newFolder') }}</span>
          </button>
          <div class="context-separator" />
          <button type="button" class="context-item" @click="handleContextProjectAction('edit')">
            <div class="i-mdi-pencil-outline" />
            <span>{{ t('dashboard.editProject') }}</span>
          </button>
          <button type="button" class="context-item" @click="handleContextProjectAction('scan')">
            <div class="i-mdi-file-tree-outline" />
            <span>{{ t('dashboard.manageSubProjects') }}</span>
          </button>
          <button type="button" class="context-item" @click="handleContextProjectAction('pin')">
            <div :class="contextMenu.payload.project.pinned ? 'i-mdi-pin-off-outline' : 'i-mdi-pin-outline'" />
            <span>{{ contextMenu.payload.project.pinned ? t('dashboard.unpinProject') : t('dashboard.pinProject') }}</span>
          </button>
          <button type="button" class="context-item danger" @click="handleContextProjectAction('delete')">
            <div class="i-mdi-delete-outline" />
            <span>{{ t('dashboard.deleteProject') }}</span>
          </button>
        </template>
      </template>
      <template v-else>
        <button
          type="button"
          class="context-item"
          :title="t('dashboard.open')"
          @click="contextMenu.payload.isDirectory || fileKind(contextMenu.payload.relativePath) === 'binary' ? externalOpen() : editorOpen()"
        >
          <div :class="contextMenu.payload.isDirectory ? 'i-mdi-folder-open-outline' : 'i-mdi-file-open-outline'" />
          <span>{{ t('dashboard.open') }}</span>
        </button>
        <button
          v-if="!contextMenu.payload.isDirectory && fileKind(contextMenu.payload.relativePath) !== 'binary'"
          type="button"
          class="context-item"
          :title="t('dashboard.openInLightweightEditor')"
          @click="editorOpen"
        >
          <div class="i-mdi-file-edit-outline" />
          <span>{{ t('dashboard.openInLightweightEditor') }}</span>
        </button>
        <div class="context-separator" />
        <button type="button" class="context-item" @click="createItem('file')">
          <div class="i-mdi-file-plus-outline" />
          <span>{{ t('dashboard.newFile') }}</span>
        </button>
        <button type="button" class="context-item" @click="createItem('directory')">
          <div class="i-mdi-folder-plus-outline" />
          <span>{{ t('dashboard.newFolder') }}</span>
        </button>
        <div class="context-separator" />
        <button type="button" class="context-item" @click="renameItem">
          <div class="i-mdi-rename-box-outline" />
          <span>{{ t('common.rename') }}</span>
        </button>
        <button type="button" class="context-item danger" @click="trashItem">
          <div class="i-mdi-delete-outline" />
          <span>{{ t('common.delete') }}</span>
        </button>
        <div class="context-separator" />
        <button type="button" class="context-item" @click="copyPath(false)">
          <div class="i-mdi-content-copy" />
          <span>{{ t('dashboard.copyRelativePath') }}</span>
        </button>
        <button type="button" class="context-item" @click="copyPath(true)">
          <div class="i-mdi-content-copy" />
          <span>{{ t('dashboard.copyAbsolutePath') }}</span>
        </button>
        <button type="button" class="context-item" :title="t('dashboard.revealInFolder')" @click="revealItem">
          <div class="i-mdi-folder-search-outline" />
          <span>{{ t('dashboard.revealInFolder') }}</span>
        </button>
        <button type="button" class="context-item" :title="t('dashboard.openWithDefaultApp')" @click="externalOpen">
          <div class="i-mdi-open-in-new" />
          <span>{{ t('dashboard.openWithDefaultApp') }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.workspace-project-explorer {
  container-type: inline-size;
  /* 与右侧编辑区同为实色 surface，避免半透明玻璃造成左右割裂 */
  background: var(--app-surface);
  border-color: var(--app-border);
  color: var(--app-text-secondary);
  user-select: none;
  -webkit-user-select: none;
}
.explorer-resize-handle {
  position: absolute;
  top: 0;
  right: -4px;
  bottom: 0;
  z-index: 2;
  width: 8px;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}
.explorer-resize-handle::after {
  position: absolute;
  top: 0;
  right: 3px;
  bottom: 0;
  width: 2px;
  background: transparent;
  content: '';
  transition: background-color 120ms ease;
}
.explorer-resize-handle:hover::after,
.explorer-resize-handle.is-resizing::after,
.explorer-resize-handle:focus-visible::after {
  background: var(--app-primary);
}
.explorer-resize-handle:focus-visible {
  outline: none;
}
.explorer-header {
  min-height: calc(var(--app-toolbar-control-size) + 2 * var(--app-toolbar-padding-y) + 1px);
  padding: var(--app-toolbar-padding-y) var(--app-toolbar-padding-x);
  gap: var(--app-toolbar-gap);
  border-color: var(--app-border);
  background: var(--app-surface-soft);
}
.explorer-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--app-text-muted);
  font-size: var(--app-font-caption);
  font-weight: 800;
  letter-spacing: 0.08em;
}
.explorer-header-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--app-toolbar-control-size);
  height: var(--app-toolbar-control-size);
  flex-shrink: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--app-text-muted);
}
.explorer-header-btn:hover,
.explorer-header-btn.active {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}
.custom-scrollbar::-webkit-scrollbar {
  width: 5px;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--app-text-muted) 50%, transparent);
  border-radius: 3px;
}
.workspace-context-menu {
  width: max-content;
  min-width: 230px;
  max-width: min(320px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  border: 1px solid var(--app-border);
  border-radius: 6px;
  background: var(--app-surface-raised, var(--app-surface));
  box-shadow: var(--app-shadow-md, 0 8px 24px rgba(0, 0, 0, 0.2));
  color: var(--app-text-secondary);
}
.context-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: var(--app-control-height-sm);
  padding: var(--app-control-padding-y) 10px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--app-font-control);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.context-item > div {
  flex: 0 0 auto;
}
.context-item > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.context-item:hover {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}
.context-item.danger:hover {
  color: var(--app-danger);
}
.context-separator {
  height: 1px;
  margin: 4px 0;
  background: var(--app-border);
}
</style>
