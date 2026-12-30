<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useI18n } from 'vue-i18n';
import type { GitFileStatus, Project, ProjectQuickCommand } from '../../types';
import { api } from '../../api';
import { useGitStore } from '../../stores/git';
import { useProjectStore } from '../../stores/project';
import { getProjectCommandRunId } from '../../utils/projectCommands';
import { getProjectQuickCommandLabel, resolveProjectQuickCommands } from '../../utils/projectQuickCommands';
import { formatProjectDisplayName } from '../../utils/projectDisplayName';
import { shouldAppendLogicalExplorerChild } from '../../utils/workspacePath';
import { explorerStateVersion, isExplorerExpanded, setExplorerExpanded } from '../../utils/workspaceExplorerState';
import { isExplorerEntryVisible } from '../../utils/explorerVisibility';
import FileTreeNode from './FileTreeNode.vue';

/***********************节点事件和菜单*********************/
export type ExplorerMenuTrigger = 'more' | 'commands';

export interface ExplorerOpenProjectMenu {
  projectId: string;
  trigger: ExplorerMenuTrigger;
}

export interface ExplorerContextPayload {
  kind: 'project' | 'file';
  project: Project;
  relativePath: string;
  name: string;
  isDirectory: boolean;
  buttonMenu?: { anchor: HTMLElement; trigger: ExplorerMenuTrigger };
}

export type ExplorerProjectAction = 'git' | 'terminal' | 'editor' | 'folder' | 'edit' | 'scan' | 'pin' | 'delete' | ProjectQuickCommand;

const props = defineProps<{
  project: Project;
  workspaceRootId: string;
  depth: number;
  selectedProjectId: string | null;
  selectedFileKey?: string | null;
  showHidden: boolean;
  showHeavy: boolean;
  gitStatusMaps: Readonly<Record<string, ReadonlyMap<string, GitFileStatus>>>;
  openProjectMenu?: ExplorerOpenProjectMenu | null;
}>();

const emit = defineEmits<{
  selectProject: [project: Project];
  editProject: [project: Project];
  scanProject: [project: Project];
  selectFile: [project: Project, relativePath: string];
  openFile: [project: Project, relativePath: string];
  projectAction: [project: Project, action: ExplorerProjectAction];
  contextMenu: [event: MouseEvent, payload: ExplorerContextPayload];
}>();

const { t } = useI18n();
const projectStore = useProjectStore();
const gitStore = useGitStore();
const entries = ref<{ name: string; isDirectory: boolean; size?: number }[]>([]);
const loading = ref(false);
const loaded = ref(false);
const nodeKey = computed(() => `project:${props.project.id}`);
const expanded = computed(() => {
  void explorerStateVersion.value;
  return isExplorerExpanded(props.workspaceRootId, nodeKey.value, props.depth === 0);
});
const children = computed(() => projectStore.getChildren(props.project.id));
const visibleEntries = computed(() => entries.value.filter(entry =>
  isExplorerEntryVisible(entry, { showHidden: props.showHidden, showHeavy: props.showHeavy }),
));
/** 路径落在当前项目文件系统子树内的注册子项目由目录节点渲染，不再额外追加 logical child。 */
const logicalChildren = computed(() =>
  children.value.filter(child => shouldAppendLogicalExplorerChild(props.project.path, child.path)),
);
const gitSummary = computed(() => gitStore.getSummary(props.project.id));
const gitKnown = computed(() => gitStore.isGitRepo[props.project.id] === true);
const gitDirtyCount = computed(() => gitStore.getTotalChanges(props.project.id));
const running = computed(() => (projectStore.runningSubtreeCount[props.project.id] || 0) > 0);

/***********************行内操作*********************/
const quickCommands = computed(() => resolveProjectQuickCommands(props.project));
const menuTrigger = computed(() =>
  props.openProjectMenu?.projectId === props.project.id ? props.openProjectMenu.trigger : null,
);
const singleQuickCommand = computed(() => quickCommands.value.length === 1 ? quickCommands.value[0] : undefined);
const quickCommandRunning = computed(() => {
  const command = singleQuickCommand.value;
  return !!command && !!projectStore.runningStatus[getProjectCommandRunId(props.project.id, command.type, command.id)];
});
const quickCommandTitle = computed(() => {
  const command = singleQuickCommand.value;
  return command
    ? t(quickCommandRunning.value ? 'dashboard.stopCommand' : 'dashboard.runCommand', {
        command: getProjectQuickCommandLabel(props.project, command, t),
      })
    : t('dashboard.quickCommandMenu');
});

function runQuickCommand(event: MouseEvent): void {
  const command = singleQuickCommand.value;
  if (command) emitProjectAction(command);
  else showProjectMenu(event, 'commands');
}

function emitProjectAction(action: ExplorerProjectAction): void {
  emit('projectAction', props.project, action);
}

function showProjectMenu(event: MouseEvent, trigger?: ExplorerMenuTrigger): void {
  const project = props.project;
  emit('contextMenu', event, {
    kind: 'project',
    project,
    relativePath: '',
    name: project.name,
    isDirectory: true,
    buttonMenu: trigger ? { anchor: event.currentTarget as HTMLElement, trigger } : undefined,
  });
}

/***********************目录读取与事件转发*********************/
async function loadEntries(): Promise<void> {
  if (loaded.value || loading.value) return;
  loading.value = true;
  try {
    entries.value = await api.workspaceReadDir(props.project.path, '');
    loaded.value = true;
  } catch (error) {
    console.error('Failed to load project Explorer entries', error);
    ElMessage.error(String(error));
  } finally {
    loading.value = false;
  }
}

async function toggle(): Promise<void> {
  const next = !expanded.value;
  setExplorerExpanded(props.workspaceRootId, nodeKey.value, next);
  if (next) await loadEntries();
}

// reveal 时可能对已挂载但未展开过的节点直接 setExplorerExpanded
watch(expanded, (open) => {
  if (open) void loadEntries();
});

function selectProject(): void {
  emit('selectProject', props.project);
}

function forwardSelectFile(project: Project, relativePath: string): void {
  emit('selectFile', project, relativePath);
}

function forwardOpenFile(project: Project, relativePath: string): void {
  emit('openFile', project, relativePath);
}

function forwardProjectAction(project: Project, action: ExplorerProjectAction): void {
  emit('projectAction', project, action);
}

function forwardContextMenu(event: MouseEvent, payload: ExplorerContextPayload): void {
  emit('contextMenu', event, payload);
}

function forwardEditProject(project: Project): void {
  emit('editProject', project);
}

function forwardScanProject(project: Project): void {
  emit('scanProject', project);
}

onMounted(() => {
  if (expanded.value) void loadEntries();
  void gitStore.ensureSummaryAndStatus(props.project.id, props.project.path);
});
</script>

<template>
  <div class="explorer-project-group" :class="{ 'is-child-project-group': depth > 0 }">
    <div
      class="explorer-row explorer-project-row"
      :class="{
        'is-selected': selectedProjectId === project.id,
        'is-root-project': depth === 0,
        'is-child-project': depth > 0,
        'has-menu-open': menuTrigger !== null,
      }"
      @click="selectProject"
      @contextmenu.stop.prevent="showProjectMenu($event)"
    >
      <button
        type="button"
        class="explorer-chevron"
        :title="expanded ? '收起' : '展开'"
        :aria-label="expanded ? '收起' : '展开'"
        :aria-expanded="expanded"
        @click.stop="toggle"
      >
        <div :class="expanded ? 'i-mdi-chevron-down' : 'i-mdi-chevron-right'" />
      </button>
      <button type="button" class="explorer-project-name flex min-w-0 flex-1 items-center gap-2" :title="project.name" :aria-label="project.name" @click.stop="selectProject">
        <div :class="depth === 0 ? 'i-mdi-folder-home-outline' : 'i-mdi-folder-star-outline'" class="explorer-project-icon" />
        <span class="min-w-0 flex-1 truncate">{{ formatProjectDisplayName(project.name) }}</span>
      </button>
      <div class="explorer-project-meta">
        <span v-if="running" class="explorer-running-dot" title="运行中" />
        <span
          v-if="gitKnown && gitSummary && gitSummary.behind > 0"
          class="explorer-project-behind"
          :title="t('git.remoteBehind', { count: gitSummary.behind })"
        >↓{{ gitSummary.behind }}</span>
        <span v-if="gitKnown && gitDirtyCount > 0" class="explorer-project-dirty">{{ gitDirtyCount }}</span>
        <span v-else-if="gitKnown && gitSummary" class="explorer-project-branch" :title="gitSummary.branch">{{ gitSummary.branch }}</span>
      </div>
      <div class="explorer-project-actions" @click.stop @dblclick.stop>
        <button
          v-if="quickCommands.length > 0"
          type="button"
          class="explorer-project-action explorer-action-run"
          :title="quickCommandTitle"
          :aria-label="quickCommandTitle"
          :aria-expanded="singleQuickCommand ? undefined : menuTrigger === 'commands'"
          @click.stop="runQuickCommand"
        >
          <div :class="quickCommandRunning ? 'i-mdi-stop' : quickCommands.length > 1 ? 'i-mdi-play-box-multiple-outline' : 'i-mdi-play'" aria-hidden="true" />
        </button>
        <button v-if="gitKnown" type="button" class="explorer-project-action explorer-action-git" :title="gitDirtyCount > 0 ? `Git（${gitDirtyCount} 项变更）` : 'Git'" @click.stop="emitProjectAction('git')">
          <div class="i-mdi-source-branch" />
          <span v-if="gitDirtyCount > 0" class="explorer-action-count">{{ gitDirtyCount }}</span>
        </button>
        <button type="button" class="explorer-project-action explorer-action-secondary" title="终端" @click.stop="emitProjectAction('terminal')">
          <div class="i-mdi-console-line" />
        </button>
        <button type="button" class="explorer-project-action explorer-action-secondary" title="外部编辑器" @click.stop="emitProjectAction('editor')">
          <div class="i-mdi-code-tags" />
        </button>
        <button type="button" class="explorer-project-action explorer-action-secondary" title="文件夹" @click.stop="emitProjectAction('folder')">
          <div class="i-mdi-folder-open-outline" />
        </button>
        <button
          type="button"
          class="explorer-project-action explorer-action-more"
          :title="t('dashboard.moreActions')"
          :aria-expanded="menuTrigger === 'more'"
          @click.stop="showProjectMenu($event, 'more')"
        >
          <div class="i-mdi-dots-horizontal" />
        </button>
      </div>
    </div>

    <div v-if="expanded" class="explorer-project-children">
      <div v-if="loading" class="explorer-loading">加载中…</div>
      <FileTreeNode
        v-for="entry in visibleEntries"
        :key="`${project.id}:${entry.name}`"
        :project="project"
        :workspace-root-id="workspaceRootId"
        :entry="entry"
        :relative-path="entry.name"
        :depth="depth + 1"
        :show-hidden="showHidden"
        :show-heavy="showHeavy"
        :git-status-map="gitStatusMaps[project.id] || null"
        :git-status-maps="gitStatusMaps"
        :selected-file-key="selectedFileKey"
        :selected-project-id="selectedProjectId"
        :open-project-menu="openProjectMenu"
        @select-file="forwardSelectFile"
        @open-file="forwardOpenFile"
        @project-action="forwardProjectAction"
        @context-menu="forwardContextMenu"
        @select-project="emit('selectProject', $event)"
        @edit-project="forwardEditProject"
        @scan-project="forwardScanProject"
      />
      <ProjectExplorerNode
        v-for="child in logicalChildren"
        :key="child.id"
        :project="child"
        :workspace-root-id="workspaceRootId"
        :depth="depth + 1"
        :selected-project-id="selectedProjectId"
        :open-project-menu="openProjectMenu"
        :show-hidden="showHidden"
        :show-heavy="showHeavy"
        :git-status-maps="gitStatusMaps"
        :selected-file-key="selectedFileKey"
        @select-project="emit('selectProject', $event)"
        @edit-project="forwardEditProject"
        @scan-project="forwardScanProject"
        @select-file="forwardSelectFile"
        @open-file="forwardOpenFile"
        @project-action="forwardProjectAction"
        @context-menu="forwardContextMenu"
      />
    </div>
  </div>
</template>

<style scoped>
.explorer-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: calc(var(--app-control-height-sm) + 1px);
  padding-left: 4px;
  padding-right: 8px;
  color: var(--app-text-secondary);
  font-size: var(--app-font-control);
  user-select: none;
  -webkit-user-select: none;
}
.explorer-project-row {
  min-height: calc(var(--app-control-height-sm) + 3px);
  border-left: 2px solid transparent;
  background: color-mix(in srgb, var(--app-surface-soft) 60%, transparent);
  font-weight: 700;
}
.explorer-project-row:hover,
.explorer-project-row.is-selected {
  background: color-mix(in srgb, var(--app-primary) 10%, var(--app-surface-soft));
  color: var(--app-primary);
}
.explorer-project-row.is-root-project {
  min-height: calc(var(--app-control-height-sm) + 6px);
  border-left-width: 3px;
  border-left-color: color-mix(in srgb, var(--app-primary) 72%, transparent);
  background: color-mix(in srgb, var(--app-primary) 6%, var(--app-surface-soft));
  font-weight: 800;
}
.explorer-project-row.is-child-project {
  border-left-color: color-mix(in srgb, var(--app-primary) 38%, var(--app-border));
  background: color-mix(in srgb, var(--app-primary) 3%, var(--app-surface-soft));
}
.explorer-project-row.is-selected {
  border-left-color: var(--app-primary);
  background: color-mix(in srgb, var(--app-primary) 14%, var(--app-surface-soft));
}
.explorer-project-children {
  margin-left: 14px;
  padding-left: 0;
  border-left: 1px solid color-mix(in srgb, var(--app-primary) 18%, var(--app-border));
}
.explorer-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--app-control-height-sm);
  height: var(--app-control-height-sm);
  flex: 0 0 var(--app-control-height-sm);
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--app-text-muted);
  font-size: 16px;
  line-height: 1;
}
.explorer-chevron:hover {
  background: color-mix(in srgb, var(--app-primary) 10%, transparent);
  color: var(--app-primary);
}
.explorer-chevron:focus-visible {
  outline: 2px solid var(--app-primary);
  outline-offset: -1px;
}
.explorer-project-name {
  min-width: 0;
  overflow: hidden;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  user-select: none;
  -webkit-user-select: none;
}
.explorer-project-icon {
  flex: 0 0 17px;
  font-size: 15px;
}
.is-root-project .explorer-project-icon {
  color: var(--app-primary);
  font-size: 16px;
}
.is-child-project .explorer-project-icon {
  color: color-mix(in srgb, var(--app-primary) 76%, var(--app-text-secondary));
}
.explorer-project-meta {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  flex: 0 0 auto;
  margin-left: auto;
  min-width: 0;
  max-width: 100px;
  overflow: hidden;
}
.explorer-project-branch {
  flex: 0 0 auto;
  max-width: 80px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--app-text-muted);
  font-size: var(--app-font-meta);
  font-weight: 500;
}
.explorer-project-dirty {
  color: var(--app-warning);
  font-size: var(--app-font-meta);
}
/* 远程有新提交：常驻显示，避免用户以为本地已是最新 */
.explorer-project-behind {
  flex: 0 0 auto;
  padding: 0 3px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--app-primary) 12%, transparent);
  color: var(--app-primary);
  font-size: var(--app-font-meta);
  font-weight: 600;
}
.explorer-running-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 6px;
  border-radius: 50%;
  background: var(--app-success);
}
.explorer-loading {
  min-height: var(--app-control-height-sm);
  color: var(--app-text-muted);
  font-size: var(--app-font-meta);
}
.explorer-project-actions {
  position: relative;
  display: none;
  align-items: center;
  justify-content: flex-end;
  gap: 1px;
  flex: 0 0 auto;
  margin-left: auto;
}
.explorer-project-row:hover .explorer-project-actions,
.explorer-project-row:focus-within .explorer-project-actions,
.explorer-project-row.has-menu-open .explorer-project-actions {
  display: flex;
}
.explorer-project-row:hover .explorer-project-meta,
.explorer-project-row:focus-within .explorer-project-meta,
.explorer-project-row.has-menu-open .explorer-project-meta {
  display: none;
}
.explorer-project-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--app-control-height-sm);
  height: var(--app-control-height-sm);
  flex: 0 0 var(--app-control-height-sm);
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--app-text-muted);
  font-size: var(--app-font-control);
}
.explorer-project-action:hover {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}
.explorer-action-run:hover {
  color: var(--app-success);
}
.explorer-action-git {
  position: relative;
}
.explorer-action-git:hover {
  color: var(--app-warning);
}
.explorer-action-count {
  position: absolute;
  top: 1px;
  right: 1px;
  min-width: 10px;
  padding: 0 2px;
  border-radius: 4px;
  background: var(--app-warning);
  color: var(--app-surface);
  font-size: var(--app-font-meta);
  line-height: var(--app-line-height-caption);
  text-align: center;
}
@container (max-width: 340px) {
  .explorer-project-actions {
    flex-shrink: 0;
  }
  .explorer-action-secondary {
    display: none;
  }
}
</style>
