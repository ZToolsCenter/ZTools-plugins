<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import type { Project } from '../../types';
import { useProjectStore } from '../../stores/project';
import { useNavMemoryStore } from '../../stores/navMemory.ts';
import { useAppShortcuts } from '../../composables/useAppShortcuts.ts';
import { useProjectExternalActions } from '../../composables/useProjectExternalActions';
import { useI18n } from 'vue-i18n';
import type { ProjectGitOverview } from '../../utils/projectGitOverview';
import { formatProjectDisplayName } from '../../utils/projectDisplayName';
import WorkspaceProjectExplorer from './WorkspaceProjectExplorer.vue';
import ProjectManagementPanel from './ProjectManagementPanel.vue';
import ProjectSwitcherPopover from './ProjectSwitcherPopover.vue';
import SubProjectScanModal from '../SubProjectScanModal.vue';

/***********************项目选择与切换*********************/
const props = defineProps<{
  rootId: string;
  targetProjectId?: string | null;
  gitOverviewById?: Readonly<Record<string, ProjectGitOverview | undefined>>;
  runningCountByProjectId?: Readonly<Record<string, number>>;
}>();

const emit = defineEmits<{
  (e: 'back'): void;
  (e: 'edit', project: Project): void;
  (e: 'open-project', project: Project): void;
}>();

const { t } = useI18n();
const projectStore = useProjectStore();
const navMemory = useNavMemoryStore();
const selectedProjectId = ref<string | null>(null);
const scanTarget = ref<Project | null>(null);
const showScanModal = ref(false);
const switcherVisible = ref(false);
const switcherPopoverRef = useTemplateRef<InstanceType<typeof ProjectSwitcherPopover>>('switcherPopoverRef');
const managementPanel = useTemplateRef<InstanceType<typeof ProjectManagementPanel>>('managementPanel');

const rootProject = computed(() => projectStore.projects.find(project => project.id === props.rootId) || null);
const currentNode = rootProject;
const selectedLeafId = selectedProjectId;

function isProjectInWorkspace(project: Project | null): boolean {
  const root = rootProject.value;
  if (!project || !root) return false;
  let current: Project | undefined = project;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    if (current.id === root.id) return true;
    seen.add(current.id);
    current = current.parentId
      ? projectStore.projects.find(candidate => candidate.id === current?.parentId)
      : undefined;
  }
  return false;
}

const activeLeaf = computed<Project | null>(() => {
  if (!selectedLeafId.value) return currentNode.value;
  const selected = projectStore.projects.find(project => project.id === selectedLeafId.value) || null;
  return selected && isProjectInWorkspace(selected) ? selected : currentNode.value;
});
const workspaceProject = computed<Project | null>(() => activeLeaf.value || currentNode.value);
const selectedProject = workspaceProject;

function syncActiveProject(): void {
  projectStore.activeRootId = rootProject.value?.id || null;
  projectStore.activeProjectId = selectedProject.value?.id || null;
}

function resolveSelection(): void {
  const root = rootProject.value;
  if (!root) {
    selectedProjectId.value = null;
    syncActiveProject();
    return;
  }
  const target = props.targetProjectId
    ? projectStore.projects.find(project => project.id === props.targetProjectId) || null
    : null;
  const remembered = navMemory.getLevelLeaf(root.id, rememberedId => {
    const project = projectStore.projects.find(candidate => candidate.id === rememberedId) || null;
    return isProjectInWorkspace(project);
  });
  const nextProjectId = target && isProjectInWorkspace(target)
    ? target.id
    : remembered || root.id;
  selectedProjectId.value = nextProjectId;
  navMemory.rememberLevelLeaf(root.id, nextProjectId === root.id ? null : nextProjectId);
  syncActiveProject();
}

function selectProject(project: Project): void {
  if (!isProjectInWorkspace(project)) return;
  selectedProjectId.value = project.id;
  if (rootProject.value) {
    navMemory.rememberLevelLeaf(rootProject.value.id, project.id === rootProject.value.id ? null : project.id);
  }
  syncActiveProject();
}

function selectSwitcherProject(project: Project): void {
  switcherVisible.value = false;
  if (isProjectInWorkspace(project)) {
    selectProject(project);
    return;
  }
  emit('open-project', project);
}

function openScan(project: Project): void {
  scanTarget.value = project;
  showScanModal.value = true;
}

function handleScanClosed(): void {
  scanTarget.value = null;
}

function openHeaderScan(): void {
  const project = selectedProject.value || rootProject.value;
  if (project) openScan(project);
}

function handleSwitcherShow(): void {
  switcherPopoverRef.value?.scrollToActive();
}

function handleBack(): void {
  emit('back');
}

const breadcrumb = computed(() => {
  const root = rootProject.value;
  const selected = selectedProject.value;
  if (!root || !selected) return root ? [root] : [];
  const result: Project[] = [];
  const seen = new Set<string>();
  let current: Project | undefined = selected;
  while (current && !seen.has(current.id)) {
    result.unshift(current);
    if (current.id === root.id) break;
    seen.add(current.id);
    current = current.parentId
      ? projectStore.projects.find(candidate => candidate.id === current?.parentId)
      : undefined;
  }
  return result[0]?.id === root.id ? result : [root];
});

watch(
  () => [props.rootId, props.targetProjectId, projectStore.projects.map(project => project.id).join('|')],
  resolveSelection,
  { immediate: true },
);
watch(() => props.rootId, () => {
  switcherVisible.value = false;
});
watch(selectedProject, syncActiveProject, { immediate: true });

onBeforeUnmount(() => {
  if (projectStore.activeRootId === props.rootId) projectStore.activeRootId = null;
  if (selectedProjectId.value && projectStore.activeProjectId === selectedProjectId.value) {
    projectStore.activeProjectId = null;
  }
});

/***********************当前项目的顶栏快捷操作*********************/
const { openTerminal, openFolder, openEditor } = useProjectExternalActions(workspaceProject);
const workspaceActions = computed(() => {
  const project = workspaceProject.value;
  if (!project) return [];
  return [
    { icon: 'i-mdi-console-line', label: t('dashboard.openInTerminal'), run: openTerminal },
    { icon: 'i-mdi-folder-open', label: t('dashboard.openFolder'), run: openFolder },
    { icon: 'i-mdi-code-tags', label: t('dashboard.openInEditor'), run: openEditor },
    { icon: 'i-mdi-pencil', label: t('project.editProject'), run: () => emit('edit', project) },
  ];
});

/***********************完整工作区快捷键*********************/
useAppShortcuts([
  {
    keys: 'Escape', enabled: () => !!rootProject.value, handler: handleBack,
    allowInEditable: false,
  },
  {
    keys: 'Alt+ArrowLeft',
    allowInEditable: false,
    enabled: () => !!rootProject.value,
    handler: handleBack,
  },
]);

useAppShortcuts([
  {
    keys: 'CommandOrControl+P',
    enabled: () => !!workspaceProject.value,
    handler: () => managementPanel.value?.openSearch('files'),
  },
  {
    keys: 'CommandOrControl+Shift+F',
    enabled: () => !!workspaceProject.value,
    handler: () => managementPanel.value?.openSearch('content'),
  },
], { capture: true });
</script>

<template>
  <div class="project-workspace flex h-full w-full min-w-0 flex-col overflow-hidden">
    <div class="workspace-header app-section-divider flex shrink-0 items-center border-b">
      <button type="button" class="workspace-header-action" :title="t('dashboard.back')" @click="handleBack">
        <div class="i-mdi-arrow-left text-base" />
      </button>
      <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
        <template v-if="breadcrumb.length > 0">
          <el-popover
            v-model:visible="switcherVisible"
            placement="bottom-start"
            :width="360"
            :disabled="!rootProject"
            popper-class="project-switcher-popper"
            @show="handleSwitcherShow"
          >
            <ProjectSwitcherPopover
              ref="switcherPopoverRef"
              :projects="projectStore.projects"
              :current-project-id="selectedProject?.id"
              :git-overview-by-id="gitOverviewById"
              :running-count-by-project-id="runningCountByProjectId"
              :visible="switcherVisible"
              @select="selectSwitcherProject"
            />
            <template #reference>
              <button
                type="button"
                class="breadcrumb-item workspace-project-switcher shrink-0"
                :class="{ 'breadcrumb-item-active': breadcrumb.length === 1 }"
                :title="breadcrumb[0].name"
                :aria-label="breadcrumb[0].name"
                :disabled="!rootProject"
                @click.stop
              >
                <span class="truncate">{{ formatProjectDisplayName(breadcrumb[0].name) }}</span>
                <span class="i-mdi-chevron-down shrink-0 text-sm" aria-hidden="true" />
              </button>
            </template>
          </el-popover>
          <template v-for="(node, index) in breadcrumb.slice(1)" :key="node.id">
            <div class="i-mdi-chevron-right shrink-0 text-xs text-slate-400" />
            <button
              type="button"
              class="breadcrumb-item shrink-0"
              :class="{ 'breadcrumb-item-active': index === breadcrumb.length - 2 }"
              :title="node.name"
              :aria-label="node.name"
              @click="selectProject(node)"
            >
              {{ formatProjectDisplayName(node.name) }}
            </button>
          </template>
        </template>
      </div>
      <button
        type="button"
        class="workspace-header-action"
        :title="t('dashboard.manageSubProjects')"
        :disabled="!selectedProject"
        @click="openHeaderScan"
      >
        <div class="i-mdi-file-tree text-base" />
      </button>
    </div>

    <div class="flex min-h-0 flex-1 min-w-0 overflow-hidden">
      <WorkspaceProjectExplorer
        :root-id="props.rootId"
        :target-project-id="props.targetProjectId"
        :selected-project-id="selectedProject?.id || null"
        @select-project="selectProject"
        @edit-project="emit('edit', $event)"
        @scan-project="openScan"
      />
      <ProjectManagementPanel ref="managementPanel" :project="workspaceProject">
        <template #toolbar-actions>
          <div v-if="workspaceActions.length" class="workspace-project-actions">
            <button
              v-for="action in workspaceActions"
              :key="action.icon"
              type="button"
              class="workspace-header-action workspace-project-action"
              :title="action.label"
              :aria-label="action.label"
              @click.stop="action.run()"
            >
              <span :class="action.icon" class="shrink-0 text-sm" aria-hidden="true" />
              <span class="workspace-project-action-label">{{ action.label }}</span>
            </button>
          </div>
        </template>
      </ProjectManagementPanel>
    </div>

    <SubProjectScanModal
      v-if="scanTarget"
      v-model="showScanModal"
      :parent-project="scanTarget"
      @closed="handleScanClosed"
    />
  </div>
</template>

<style scoped>
.workspace-header {
  padding: var(--app-toolbar-padding-y) var(--app-toolbar-padding-x);
  gap: var(--app-toolbar-gap);
}

.workspace-header-action {
  display: inline-grid;
  place-items: center;
  width: var(--app-toolbar-control-size);
  height: var(--app-toolbar-control-size);
  flex-shrink: 0;
  border: 0;
  border-radius: var(--app-radius-sm);
  background: var(--app-surface-soft);
  color: var(--app-text-secondary);
}

.workspace-header-action:hover:not(:disabled) {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}

.workspace-project-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--app-toolbar-gap);
  margin-inline-start: var(--app-toolbar-gap);
}

.workspace-project-action {
  display: inline-flex;
  justify-content: center;
  width: auto;
  min-width: var(--app-toolbar-control-size);
  gap: var(--app-toolbar-gap);
  padding-inline: var(--workspace-action-padding-x, var(--app-control-padding-x));
  font-size: var(--app-font-control);
  font-weight: 600;
  white-space: nowrap;
}

.workspace-project-action-label {
  display: var(--workspace-action-label-display, inline);
}

@container project-management-panel (max-width: 1120px) {
  .workspace-project-actions {
    --workspace-action-label-display: none;
    --workspace-action-padding-x: 0px;
  }
}

@media (max-height: 720px) {
  .workspace-project-actions {
    --workspace-action-label-display: none;
    --workspace-action-padding-x: 0px;
  }
}

.scrollbar-none::-webkit-scrollbar {
  display: none;
}

.scrollbar-none {
  -ms-overflow-style: none;
  scrollbar-width: none;
}

.breadcrumb-item {
  border: 0;
  border-radius: var(--app-radius-sm);
  background: transparent;
  color: var(--app-text-secondary);
  cursor: pointer;
  font-size: var(--app-font-control);
  line-height: var(--app-line-height-control);
  font-weight: 600;
  padding: 3px 8px;
  white-space: nowrap;
}

.breadcrumb-item:hover {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}

.breadcrumb-item-active {
  color: var(--app-primary);
  cursor: default;
}
</style>
