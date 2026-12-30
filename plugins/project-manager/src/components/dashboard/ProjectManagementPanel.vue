<script setup lang="ts">
/***********************项目管理共用面板*********************/
import { computed, nextTick, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ElMessage } from 'element-plus';
import { api } from '../../api';
import type { Project, WorkspaceTab } from '../../types';
import { useProjectStore } from '../../stores/project';
import { useRunHistoryStore } from '../../stores/runHistory';
import { useGitStore } from '../../stores/git';
import { useNavMemoryStore } from '../../stores/navMemory.ts';
import { useWorkspaceEditorStore } from '../../stores/workspaceEditor';
import { resolveWorkspaceTabFallback } from '../../utils/workspaceTabFallback.ts';
import ConsoleView from '../ConsoleView.vue';
import GitView from '../git/GitView.vue';
import FileManager from '../FileManager.vue';
import ProjectMemo from '../ProjectMemo.vue';
import FrontendEnvPanel from '../FrontendEnvPanel.vue';
import WorkspaceEditor from './WorkspaceEditor.vue';
import WorkspaceSearchModal, { type WorkspaceSearchMode } from './WorkspaceSearchModal.vue';
import { fileKind } from '../../utils/fileTypes';
import { joinAbsolutePath } from '../../utils/workspacePath';
import { getRunnableProjectScripts } from '../../utils/projectCommands';
import { formatProjectDisplayName } from '../../utils/projectDisplayName';
import { createFrameScheduler } from '../../utils/frameScheduler.ts';

const KEEP_ALIVE_MAX = 15;

const props = withDefaults(defineProps<{
  /** 当前右侧管理面板绑定的项目。 */
  project: Project | null;
  /** 打开面板时希望优先进入的页签；不传时复用导航记忆与默认回退规则。 */
  initialTab?: WorkspaceTab | null;
  /** 完整工作区需要标题，快速管理弹窗的标题由弹窗头部负责。 */
  showTitle?: boolean;
  /** 完整工作区启用轻量编辑器，快速管理弹窗显式关闭。 */
  editorEnabled?: boolean;
}>(), {
  initialTab: null,
  showTitle: true,
  editorEnabled: true,
});

const { t } = useI18n();
const projectStore = useProjectStore();
const runHistoryStore = useRunHistoryStore();
const gitStore = useGitStore();
const editorStore = useWorkspaceEditorStore();
const navMemory = useNavMemoryStore();

/***********************项目能力与页签回退*********************/
const activeProject = computed(() => props.project);
const hasGitRepo = computed(() => {
  const projectId = activeProject.value?.id;
  return projectId ? gitStore.isGitRepo[projectId] === true : false;
});
const gitCapabilityKnown = computed(() => {
  const projectId = activeProject.value?.id;
  return !projectId || gitStore.isGitCapabilityKnown(projectId);
});
const hasRunnableCommands = computed(() => {
  const project = activeProject.value;
  if (!project) return false;
  return getRunnableProjectScripts(project).length > 0
    || (project.customCommands?.some(command => command.name && command.command) ?? false)
    || runHistoryStore.projectHistory(project.id).length > 0;
});
const hasFrontendEnv = computed(() => (activeProject.value?.frontendEnvGroups?.length || 0) > 0);
const leafTabsDisabled = computed(() => !activeProject.value);
const tabCapabilities = computed(() => ({
  leafTabsDisabled: leafTabsDisabled.value,
  hasRunnableCommands: hasRunnableCommands.value,
  hasGitRepo: hasGitRepo.value,
  hasFrontendEnv: hasFrontendEnv.value,
  editorEnabled: props.editorEnabled,
}));
const defaultTab = computed<WorkspaceTab>(() => {
  if (hasRunnableCommands.value) return 'console';
  if (hasGitRepo.value) return 'git';
  return 'files';
});
const activeTab = ref<WorkspaceTab>(
  props.initialTab ?? (props.project?.id ? navMemory.getLeafTab(props.project.id) : null) ?? 'files',
);
const isResolvingTab = ref(false);
let preserveTabForProjectId: string | null = null;

function resolveInitialTab(tab?: WorkspaceTab | null): WorkspaceTab {
  const project = activeProject.value;
  const remembered = project ? navMemory.getLeafTab(project.id) : null;
  return resolveWorkspaceTabFallback(
    tab ?? remembered ?? defaultTab.value,
    tabCapabilities.value,
  );
}

async function activate(
  tab?: WorkspaceTab | null,
  options: { forceGitCheck?: boolean } = {},
): Promise<void> {
  const project = activeProject.value;
  isResolvingTab.value = true;
  try {
    // 先确认仓库能力，避免切项目时 Git 先被当作不可用而丢掉当前页签。
    if (project && (options.forceGitCheck || !gitCapabilityKnown.value)) {
      await gitStore.checkGitRepo(project.id, project.path, { force: options.forceGitCheck });
      if (activeProject.value?.id !== project.id) return;
    }
    activeTab.value = resolveInitialTab(tab);
    if (tab && project?.id) {
      navMemory.rememberLeafTab(project.id, activeTab.value);
    }
    void nextTick(checkTabOverflow);
  } finally {
    isResolvingTab.value = false;
  }
}

function selectTab(tab: WorkspaceTab, remember = true): void {
  activeTab.value = resolveWorkspaceTabFallback(tab, tabCapabilities.value);
  const projectId = activeProject.value?.id;
  if (remember && projectId) {
    navMemory.rememberLeafTab(projectId, activeTab.value);
  }
}

/***********************工作区搜索与编辑器定位*********************/
const workspaceEditor = useTemplateRef<InstanceType<typeof WorkspaceEditor>>('workspaceEditor');
const searchMode = ref<WorkspaceSearchMode>('files');
const searchOpen = ref(false);
const editorLocation = shallowRef<{ projectId: string; relativePath: string; line?: number } | null>(null);

function openSearch(mode: WorkspaceSearchMode): void {
  if (!props.editorEnabled || !activeProject.value) return;
  searchMode.value = mode;
  searchOpen.value = true;
}

function closeSearch(): void {
  searchOpen.value = false;
}

watch(() => props.project?.id, closeSearch);
onDeactivated(closeSearch);

/** 搜索和编辑器内的文件链接共用打开入口，选中结果后才切换到编辑器。 */
async function openEditorFile(relativePath: string, line?: number): Promise<void> {
  const project = activeProject.value;
  if (!project) return;
  closeSearch();
  try {
    if (fileKind(relativePath) === 'binary') {
      await api.openPath(joinAbsolutePath(project.path, relativePath));
      return;
    }
    const opening = editorStore.openFile(project, relativePath);
    editorLocation.value = { projectId: project.id, relativePath, line };
    selectTab('editor');
    projectStore.requestExplorerReveal(project.id, relativePath);
    await opening;
  } catch (error) {
    ElMessage.error(String(error));
  }
}

/***********************项目切换与导航记忆*********************/
watch(
  () => [activeProject.value?.id, activeProject.value?.path] as const,
  ([projectId, projectPath], previous) => {
  const [previousProjectId, previousProjectPath] = previous || [];
  const firstActivation = previous === undefined;
  const projectChanged = !firstActivation && projectId !== previousProjectId;
  const pathChanged = !firstActivation
    && projectId === previousProjectId
    && projectPath !== previousProjectPath;
  // 切项目时优先恢复目标项目上次选中的 Tab；首次激活时若有 initialTab 则使用，否则恢复记住的 Tab
  const rememberedTab = projectId ? navMemory.getLeafTab(projectId) : null;
  const preferredTab = projectChanged
    ? rememberedTab
    : (firstActivation ? (props.initialTab ?? rememberedTab) : activeTab.value);
  if (!firstActivation && projectId) preserveTabForProjectId = projectId;
  void activate(preferredTab, { forceGitCheck: pathChanged }).finally(() => {
    if (preserveTabForProjectId === projectId) preserveTabForProjectId = null;
  });

  const project = activeProject.value;
  if (project) {
    void gitStore.ensureSummaryAndStatus(project.id, project.path, { force: pathChanged });
  }
  },
  { immediate: true },
);

watch(() => props.initialTab, (tab, previous) => {
  if (tab !== previous && tab) {
    void activate(tab);
    if (activeProject.value?.id) {
      navMemory.rememberLeafTab(activeProject.value.id, tab);
    }
  }
});

/**
 * 从托盘恢复时 git 探测处于冷存储跳过状态。
 * 若当前项目的仓库能力仍未确认（例如启动瞬间探测失败），
 * 回到前台后补一次探测，否则 Git 页签会一直缺席到重启。
 */
watch(() => gitStore.coldStorage, (cold) => {
  if (cold || !activeProject.value || gitCapabilityKnown.value) return;
  void activate(activeTab.value);
});

watch([hasRunnableCommands, hasGitRepo, hasFrontendEnv, leafTabsDisabled, activeTab, () => props.editorEnabled], () => {
  if (isResolvingTab.value || !gitCapabilityKnown.value) return;
  const next = resolveWorkspaceTabFallback(activeTab.value, tabCapabilities.value);
  if (next !== activeTab.value) activeTab.value = next;
});

/** 运行命令或其他面板发起的切页请求只作用于目标项目。 */
watch(() => projectStore.requestedRightTabToken, () => {
  const project = activeProject.value;
  const requestedProjectId = projectStore.requestedRightTabProjectId;
  const requestedTab = projectStore.requestedRightTab;
  if (project && requestedProjectId === project.id && requestedTab) {
    void activate(requestedTab);
  }
});

/** 另一个同项目面板手动切页后，当前实例跟随同一份导航记忆。 */
watch(() => {
  const projectId = activeProject.value?.id;
  return projectId ? navMemory.memory.leafTab[projectId] : undefined;
}, (tab) => {
  if (isResolvingTab.value || !gitCapabilityKnown.value) return;
  if (preserveTabForProjectId === activeProject.value?.id) {
    preserveTabForProjectId = null;
    return;
  }
  if (tab) selectTab(tab, false);
});

/***********************Git 状态与页签栏*********************/
const gitChangesCount = computed(() => {
  const projectId = activeProject.value?.id;
  return projectId ? gitStore.getTotalChanges(projectId) : 0;
});

const tabScrollContainer = useTemplateRef<HTMLElement>('tabScrollContainer');
const tabGroup = useTemplateRef<HTMLElement>('tabGroup');
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let tabResizeObserver: ResizeObserver | null = null;

function checkTabOverflow(): void {
  const element = tabScrollContainer.value;
  if (!element) return;
  // 比较后再写，避免无意义的 reactive 触发
  const nextCanScrollLeft = element.scrollLeft > 0;
  const nextCanScrollRight = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
  if (nextCanScrollLeft !== canScrollLeft.value) canScrollLeft.value = nextCanScrollLeft;
  if (nextCanScrollRight !== canScrollRight.value) canScrollRight.value = nextCanScrollRight;
}

/**
 * 左右按钮 v-show 会挤占 tab 容器可用宽度；若在 ResizeObserver 回调内同步改按钮显隐，
 * 可能与容器宽度形成同帧反馈。因此 RO 路径的测量结果延迟到下一 frame 再应用。
 */
const tabOverflowScheduler = createFrameScheduler<void>(
  () => checkTabOverflow(),
  (cb) => requestAnimationFrame(cb),
  (id) => cancelAnimationFrame(id),
);

function scrollTabs(direction: 'left' | 'right'): void {
  const element = tabScrollContainer.value;
  if (!element) return;
  element.scrollBy({ left: direction === 'left' ? -120 : 120, behavior: 'smooth' });
}

onMounted(() => {
  void nextTick(checkTabOverflow);
  if (tabScrollContainer.value) {
    const observer = new ResizeObserver(() => tabOverflowScheduler.schedule());
    observer.observe(tabScrollContainer.value);
    if (tabGroup.value) observer.observe(tabGroup.value);
    tabResizeObserver = observer;
  }
});

onBeforeUnmount(() => {
  tabOverflowScheduler.cancel();
  tabResizeObserver?.disconnect();
  tabResizeObserver = null;
});

watch([activeProject, hasRunnableCommands, hasGitRepo, hasFrontendEnv, () => props.editorEnabled], () => {
  void nextTick(checkTabOverflow);
});

defineExpose({ activate, openSearch });
</script>

<template>
  <div class="project-management-panel flex-1 min-w-0 w-full h-full min-h-0 flex flex-col overflow-hidden app-workspace-panel">
    <div
      class="workspace-topbar app-workspace-topbar flex items-center border-b shrink-0 min-w-0"
      :class="{ 'project-management-panel-titleless': !showTitle }"
    >
      <div v-if="showTitle" class="project-title-group min-w-0" :title="activeProject?.name">
        <h3 class="text-sm font-semibold text-slate-700 dark:text-slate-200 truncate tracking-tight">
          {{ formatProjectDisplayName(activeProject?.name ?? '') }}
        </h3>
      </div>
      <button v-show="canScrollLeft" @click="scrollTabs('left')" class="toolbar-scroll-btn shrink-0" :title="t('dashboard.scrollTabsLeft')">
        <div class="i-mdi-chevron-left text-base" />
      </button>
      <div ref="tabScrollContainer" @scroll="checkTabOverflow" class="flex items-center overflow-x-auto scrollbar-none min-w-0 flex-1">
        <div ref="tabGroup" class="workspace-tab-group">
          <button
            v-if="hasRunnableCommands"
            @click="selectTab('console')"
            class="workspace-tab-btn"
            :class="{ 'workspace-tab-btn-active': activeTab === 'console' }"
            :disabled="leafTabsDisabled"
            :title="t('dashboard.console')"
            :aria-label="t('dashboard.console')"
            :aria-pressed="activeTab === 'console'"
          >
            <div class="i-mdi-console text-sm" />
            <span class="workspace-tab-label">{{ t('dashboard.console') }}</span>
          </button>
          <button
            v-if="hasGitRepo"
            @click="selectTab('git')"
            class="workspace-tab-btn"
            :class="{ 'workspace-tab-btn-active': activeTab === 'git' }"
            :disabled="leafTabsDisabled"
            :title="t('git.title')"
            :aria-label="gitChangesCount ? `${t('git.title')} · ${gitChangesCount}` : t('git.title')"
            :aria-pressed="activeTab === 'git'"
          >
            <div class="i-mdi-git text-sm" />
            <span class="workspace-tab-label">{{ t('git.title') }}</span>
            <span v-if="hasGitRepo && gitChangesCount > 0" class="workspace-tab-badge">{{ gitChangesCount }}</span>
          </button>
          <button
            v-if="editorEnabled"
            @click="selectTab('editor')"
            class="workspace-tab-btn"
            :class="{ 'workspace-tab-btn-active': activeTab === 'editor' }"
            :disabled="leafTabsDisabled"
            :title="t('dashboard.editor')"
            :aria-label="t('dashboard.editor')"
            :aria-pressed="activeTab === 'editor'"
          >
            <div class="i-mdi-file-edit-outline text-sm" />
            <span class="workspace-tab-label">{{ t('dashboard.editor') }}</span>
          </button>
          <button
            v-if="hasFrontendEnv"
            @click="selectTab('env')"
            class="workspace-tab-btn"
            :class="{ 'workspace-tab-btn-active': activeTab === 'env' }"
            :disabled="leafTabsDisabled"
            :title="t('dashboard.envSwitcher')"
            :aria-label="t('dashboard.envSwitcher')"
            :aria-pressed="activeTab === 'env'"
          >
            <div class="i-mdi-tune-variant text-sm" />
            <span class="workspace-tab-label">{{ t('dashboard.envSwitcher') }}</span>
          </button>
          <button @click="selectTab('files')" class="workspace-tab-btn" :class="{ 'workspace-tab-btn-active': activeTab === 'files' }" :title="t('dashboard.files')" :aria-label="t('dashboard.files')" :aria-pressed="activeTab === 'files'">
            <div class="i-mdi-folder-outline text-sm" />
            <span class="workspace-tab-label">{{ t('dashboard.files') }}</span>
          </button>
          <button @click="selectTab('memo')" class="workspace-tab-btn" :class="{ 'workspace-tab-btn-active': activeTab === 'memo' }" :title="t('dashboard.memo')" :aria-label="t('dashboard.memo')" :aria-pressed="activeTab === 'memo'">
            <div class="i-mdi-note-text-outline text-sm" />
            <span class="workspace-tab-label">{{ t('dashboard.memo') }}</span>
          </button>
        </div>
      </div>
      <button v-show="canScrollRight" @click="scrollTabs('right')" class="toolbar-scroll-btn shrink-0" :title="t('dashboard.scrollTabsRight')">
        <div class="i-mdi-chevron-right text-base" />
      </button>
      <!-- 顶栏操作放在页签滚动区外，始终留在同一行右侧。 -->
      <slot name="toolbar-actions" />
    </div>

    <div class="flex-1 min-w-0 overflow-hidden relative">
      <div
        v-if="!activeProject"
        class="absolute inset-0 z-10 flex flex-col items-center justify-center app-workspace-panel text-slate-400 dark:text-slate-500"
      >
        <div class="i-mdi-gesture-tap text-5xl mb-3 opacity-20" />
        <p class="text-sm">{{ t('dashboard.selectSubProjectHint') }}</p>
      </div>
      <Transition name="tab-fade" mode="out-in">
        <KeepAlive :max="KEEP_ALIVE_MAX">
          <ConsoleView
            v-if="activeTab === 'console' && activeProject"
            :key="`console:${activeProject.id}`"
            :project="activeProject"
          />
          <GitView
            v-else-if="activeTab === 'git' && activeProject && hasGitRepo"
            :key="`git:${activeProject.id}`"
            :project="activeProject"
          />
          <WorkspaceEditor
            v-else-if="activeTab === 'editor' && activeProject && editorEnabled"
            :key="`editor:${activeProject.id}`"
            ref="workspaceEditor"
            :project="activeProject"
            :reveal-target="editorLocation?.projectId === activeProject.id ? editorLocation : null"
            @open-search="openSearch"
            @open-file="openEditorFile"
          />
          <FrontendEnvPanel
            v-else-if="activeTab === 'env' && activeProject"
            :key="`env:${activeProject.id}`"
            :project="activeProject"
          />
          <FileManager
            v-else-if="activeTab === 'files' && activeProject"
            :key="`files:${activeProject.id}`"
            :project="activeProject"
          />
          <ProjectMemo
            v-else-if="activeTab === 'memo' && activeProject"
            :key="`memo:${activeProject.id}`"
            :project="activeProject"
          />
        </KeepAlive>
      </Transition>
    </div>
    <WorkspaceSearchModal
      v-if="editorEnabled && activeProject"
      :project="activeProject"
      :mode="searchMode"
      :open="searchOpen"
      @close="closeSearch"
      @open-file="openEditorFile"
      @replaced="workspaceEditor?.refreshGitLineMarkers()"
    />
  </div>
</template>

<style scoped>
.scrollbar-none::-webkit-scrollbar {
  display: none;
}
.scrollbar-none {
  -ms-overflow-style: none;
  scrollbar-width: none;
}
.tab-fade-enter-active,
.tab-fade-leave-active {
  transition: opacity var(--app-duration-base) var(--app-ease);
}
.tab-fade-enter-from,
.tab-fade-leave-to {
  opacity: 0;
}
.workspace-topbar {
  min-height: calc(var(--app-toolbar-control-size) + 2 * var(--app-toolbar-padding-y) + 1px);
  padding: calc(var(--app-toolbar-padding-y) - 2px) var(--app-toolbar-padding-x);
  box-shadow: none;
}
.project-management-panel-titleless {
  padding-left: var(--app-panel-padding-x);
  padding-right: var(--app-panel-padding-x);
}
.project-management-panel {
  container: project-management-panel / inline-size;
  flex: 1 1 0%;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
}
.project-title-group {
  max-width: min(180px, 28%);
  margin-right: var(--app-toolbar-gap);
}
.toolbar-scroll-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--app-toolbar-control-size);
  width: var(--app-toolbar-control-size);
  border: none;
  border-radius: var(--app-radius-md);
  background: var(--app-surface-soft);
  color: var(--app-text-secondary);
  box-shadow: inset 0 0 0 1px var(--app-border);
  transition: background-color var(--app-duration-fast) var(--app-ease), color var(--app-duration-fast) var(--app-ease);
}
.toolbar-scroll-btn:hover {
  color: var(--app-primary);
  background: var(--app-primary-soft);
}
.workspace-tab-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--app-radius-lg);
  background: var(--app-surface-soft);
  box-shadow: inset 0 0 0 1px var(--app-border);
}
.workspace-tab-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--app-toolbar-gap);
  min-height: var(--app-toolbar-control-size);
  min-width: var(--app-toolbar-control-size);
  padding: 0 var(--app-control-padding-x);
  border: none;
  border-radius: var(--app-radius-md);
  background: transparent;
  color: var(--app-text-secondary);
  font-size: var(--app-font-control);
  font-weight: 600;
  white-space: nowrap;
  transition: background-color var(--app-duration-fast) var(--app-ease), color var(--app-duration-fast) var(--app-ease);
}
.workspace-tab-label {
  display: var(--workspace-tab-label-display, inline);
}

@container project-management-panel (max-width: 760px) {
  .workspace-tab-group {
    --workspace-tab-label-display: none;
  }
  .workspace-tab-btn {
    padding-inline: 6px;
  }
}

@media (max-height: 720px) {
  .workspace-tab-group {
    --workspace-tab-label-display: none;
  }
  .workspace-tab-btn {
    padding-inline: 6px;
  }
}
.workspace-tab-btn:hover:not(:disabled) {
  color: var(--app-text);
  background: color-mix(in srgb, var(--app-surface) 74%, transparent);
}
.workspace-tab-btn:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}
.workspace-tab-btn-active {
  background: var(--app-surface);
  color: var(--app-primary);
  box-shadow: var(--app-shadow-sm), inset 0 0 0 1px color-mix(in srgb, var(--app-primary) 26%, transparent);
}
.workspace-tab-badge {
  margin-left: 2px;
  min-width: 18px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--app-warning) 14%, transparent);
  padding: 0 6px;
  color: var(--app-warning);
  font-size: var(--app-font-caption);
  font-weight: 700;
  line-height: 18px;
  text-align: center;
}
</style>
