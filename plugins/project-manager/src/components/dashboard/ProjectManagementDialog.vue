<script setup lang="ts">
/***********************快速管理弹窗*********************/
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Project, WorkspaceTab } from '../../types';
import type { ProjectGitOverview } from '../../utils/projectGitOverview';
import { createFrameScheduler } from '../../utils/frameScheduler';
import { formatProjectDisplayName } from '../../utils/projectDisplayName';
import ProjectManagementPanel from './ProjectManagementPanel.vue';
import ProjectSwitcherPopover from './ProjectSwitcherPopover.vue';
import SubProjectSwitcher from './SubProjectSwitcher.vue';
import { useProjectExternalActions } from '../../composables/useProjectExternalActions';

const props = withDefaults(defineProps<{
  modelValue: boolean;
  project: Project | null;
  projects: readonly Project[];
  gitOverviewById?: Readonly<Record<string, ProjectGitOverview | undefined>>;
  runningCountByProjectId?: Readonly<Record<string, number>>;
  initialTab?: WorkspaceTab | null;
}>(), {
  initialTab: null,
  gitOverviewById: undefined,
  runningCountByProjectId: undefined,
});

const emit = defineEmits<{
  (event: 'update:modelValue', value: boolean): void;
  (event: 'select-project', project: Project): void;
  (event: 'open-workspace', project: Project): void;
  (event: 'edit', project: Project): void;
}>();

const { t } = useI18n();
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
});
const managementPanel = useTemplateRef<InstanceType<typeof ProjectManagementPanel>>('managementPanel');
const { openEditor, openTerminal, openFolder } = useProjectExternalActions(() => props.project);
const switcherVisible = ref(false);
const dialogSwitcherRef = useTemplateRef<InstanceType<typeof ProjectSwitcherPopover>>('dialogSwitcherRef');

/**
 * 下拉框只选一级项目：当前项目是子项目时，回溯到它所在的一级项目作为下拉的选中项，
 * 具体子项目交给右侧的子级项目切换器高亮。
 */
const rootProject = computed<Project | null>(() => {
  const byId = new Map(props.projects.map(project => [project.id, project]));
  let current: Project | undefined = props.project ?? undefined;
  const seen = new Set<string>();
  while (current?.parentId && !seen.has(current.id)) {
    seen.add(current.id);
    const parent: Project | undefined = byId.get(current.parentId);
    if (!parent) break;
    current = parent;
  }
  return current ?? null;
});
const projectTitle = computed(() => rootProject.value?.name || props.project?.name || '');

/***********************弹窗尺寸*********************/
/**
 * 通过组件样式直接约束 Element Plus 的 dialog 本体，避免仅依赖 scoped deep
 * 选择器时被组件默认布局覆盖，导致弹窗按内容高度收缩。
 */
const dialogStyle = {
  height: 'min(80vh, calc(100vh - 32px))',
  maxHeight: 'calc(100vh - 32px)',
  minHeight: '0',
};

/***********************打开状态同步*********************/
function activatePanel(): void {
  void nextTick(() => managementPanel.value?.activate(props.initialTab));
}

watch(() => props.modelValue, (opened) => {
  if (opened) activatePanel();
});

watch(() => props.project?.id, () => {
  switcherVisible.value = false;
});

watch(() => props.initialTab, () => {
  if (props.modelValue) activatePanel();
});

function openWorkspace(): void {
  if (!props.project) return;
  emit('open-workspace', props.project);
  visible.value = false;
}

function selectProject(project: Project): void {
  switcherVisible.value = false;
  emit('select-project', project);
}

function editProject(): void {
  if (!props.project) return;
  // 只打开编辑弹窗，不关闭快速管理弹窗，便于改完继续操作
  emit('edit', props.project);
}

function handleDialogSwitcherShow(): void {
  dialogSwitcherRef.value?.scrollToActive();
}

/***********************顶栏操作与可用宽度*********************/
const headerActions = computed(() => [
  { icon: 'i-mdi-code-tags', label: t('dashboard.openInEditor'), run: openEditor },
  { icon: 'i-mdi-console-line', label: t('dashboard.openInTerminal'), run: openTerminal },
  { icon: 'i-mdi-folder-open', label: t('dashboard.openInExplorer'), run: openFolder },
  { icon: 'i-mdi-pencil', label: t('project.editProject'), run: editProject },
  { icon: 'i-mdi-open-in-new', label: t('dashboard.openFullWorkspace'), run: openWorkspace },
]);
const headerRef = useTemplateRef<HTMLElement>('headerRef');
const identityRef = useTemplateRef<HTMLElement>('identityRef');
const labeledActionsRef = useTemplateRef<HTMLElement>('labeledActionsRef');
const subProjectsWidth = shallowRef(0);
const availableWidthWithActionLabels = shallowRef<{ width: number; gap: number }>();
const actionLabelsFit = computed(() => {
  const available = availableWidthWithActionLabels.value;
  if (!available) return false;
  const subProjectsNeeded = subProjectsWidth.value > 0 ? subProjectsWidth.value + available.gap : 0;
  return subProjectsNeeded <= available.width;
});

watch([headerRef, identityRef, labeledActionsRef], ([header, identity, labeledActions], _, onCleanup) => {
  if (!header || !identity || !labeledActions) return;
  const layout = createFrameScheduler<void>(() => {
    const gap = parseFloat(getComputedStyle(header).columnGap);
    // 按带文字时的宽度判断，避免图标腾出的空间又立即触发文字显示。
    availableWidthWithActionLabels.value = {
      width: header.clientWidth - identity.offsetWidth - labeledActions.offsetWidth - gap,
      gap,
    };
  }, requestAnimationFrame, cancelAnimationFrame);
  const observer = new ResizeObserver(() => layout.schedule());
  observer.observe(header);
  observer.observe(identity);
  observer.observe(labeledActions);
  onCleanup(() => {
    observer.disconnect();
    layout.cancel();
  });
}, { flush: 'post' });
</script>

<template>
  <el-dialog
    v-model="visible"
    class="project-management-dialog"
    width="min(80vw, calc(100vw - 32px))"
    :style="dialogStyle"
    align-center
    :close-on-press-escape="true"
    :destroy-on-close="false"
    append-to-body
  >
    <template #header>
      <div ref="headerRef" class="project-management-dialog-header">
        <div class="project-management-dialog-heading">
          <div ref="identityRef" class="project-management-dialog-identity">
            <el-popover
              v-model:visible="switcherVisible"
              placement="bottom-start"
              :width="360"
              :disabled="!project"
              popper-class="project-switcher-popper"
              @show="handleDialogSwitcherShow"
            >
              <ProjectSwitcherPopover
                ref="dialogSwitcherRef"
                :projects="projects"
                :current-project-id="project?.id"
                :git-overview-by-id="gitOverviewById"
                :running-count-by-project-id="runningCountByProjectId"
                :visible="switcherVisible"
                @select="selectProject"
              />
              <template #reference>
                <button
                  type="button"
                  class="project-management-dialog-title"
                  :title="projectTitle"
                  :aria-label="projectTitle"
                  :disabled="!project"
                  @click.stop
                >
                  <span class="truncate">{{ formatProjectDisplayName(projectTitle) }}</span>
                  <div class="i-mdi-chevron-down text-sm shrink-0" aria-hidden="true" />
                </button>
              </template>
            </el-popover>
            <div class="project-management-dialog-path truncate" :title="project?.path">{{ project?.path }}</div>
          </div>
          <SubProjectSwitcher
            class="project-management-dialog-subprojects"
            :projects="projects"
            :root-id="rootProject?.id || null"
            :current-project-id="project?.id"
            :running-count-by-project-id="runningCountByProjectId"
            @content-width="subProjectsWidth = $event"
            @select="selectProject"
          />
        </div>
        <div class="project-management-dialog-actions" :class="{ 'is-icon-only': !actionLabelsFit }" @click.stop>
          <button
            v-for="action in headerActions"
            :key="action.icon"
            type="button"
            class="project-management-dialog-action"
            :title="action.label"
            :aria-label="action.label"
            @click.stop="action.run()"
          >
            <span :class="action.icon" class="text-sm" aria-hidden="true" />
            <span class="project-management-dialog-action-label">{{ action.label }}</span>
          </button>
        </div>
        <!-- 始终保留带文字版本的尺寸，供顶栏计算可用宽度。 -->
        <div ref="labeledActionsRef" class="project-management-dialog-action-measure" aria-hidden="true">
          <span v-for="action in headerActions" :key="action.icon" class="project-management-dialog-action">
            <span :class="action.icon" class="text-sm" />
            <span>{{ action.label }}</span>
          </span>
        </div>
      </div>
    </template>

    <div class="project-management-dialog-body">
      <ProjectManagementPanel
        v-if="project"
        ref="managementPanel"
        :project="project"
        :initial-tab="initialTab"
        :show-title="false"
        :editor-enabled="false"
      />
    </div>
  </el-dialog>
</template>

<style scoped>
.project-management-dialog-header {
  container: project-dialog-header / inline-size;
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--app-toolbar-gap);
  min-width: 0;
  width: 100%;
}
.project-management-dialog-heading {
  display: flex;
  align-items: center;
  gap: var(--app-toolbar-gap);
  flex: 1 1 auto;
  min-width: 0;
}
.project-management-dialog-identity {
  min-width: 0;
  max-width: min(260px, 36cqw);
}
.project-management-dialog-subprojects {
  flex: 1 1 0;
  min-width: 0;
}
.project-management-dialog-actions,
.project-management-dialog-action-measure {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--app-toolbar-gap);
  flex-shrink: 0;
  flex-wrap: nowrap;
}
.project-management-dialog-action-measure {
  position: absolute;
  inset-inline-end: 0;
  width: max-content;
  visibility: hidden;
  pointer-events: none;
}
.project-management-dialog-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  max-width: 100%;
  padding: 0 4px;
  border: none;
  border-radius: var(--app-radius-sm);
  background: transparent;
  color: var(--app-text);
  font-size: var(--app-font-subheading);
  font-weight: 700;
  text-align: left;
}
.project-management-dialog-title:hover:not(:disabled) {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}
.project-management-dialog-title:disabled {
  cursor: default;
}
.project-management-dialog-path {
  padding: 0 4px;
  color: var(--app-text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  font-size: var(--app-font-meta);
}
.project-management-dialog-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-shrink: 0;
  min-height: 30px;
  min-width: var(--app-control-height-sm);
  padding: 0 var(--project-dialog-action-padding, 10px);
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius-md);
  background: var(--app-surface-soft);
  color: var(--app-text-secondary);
  font-family: inherit;
  font-size: var(--app-font-control);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.project-management-dialog-action:hover {
  border-color: color-mix(in srgb, var(--app-primary) 40%, transparent);
  color: var(--app-primary);
}
.project-management-dialog-body {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.project-management-dialog-body > .project-management-panel {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.project-management-dialog-action-label {
  display: var(--project-dialog-action-label, inline);
}
.project-management-dialog-actions.is-icon-only {
  --project-dialog-action-label: none;
  --project-dialog-action-padding: 4px;
}
@media (max-height: 720px) {
  .project-management-dialog-actions {
    --project-dialog-action-label: none;
    --project-dialog-action-padding: 4px;
  }
}
</style>

<!-- append-to-body 后弹层挂到 body，Element Plus 外层样式需使用非 scoped 选择器命中 -->
<style>
.project-management-dialog.el-dialog {
  display: flex;
  flex-direction: column;
  width: min(80vw, calc(100vw - 32px));
  height: min(80vh, calc(100vh - 32px));
  min-height: 0;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  overflow: hidden;
}

.project-management-dialog.el-dialog .el-dialog__header {
  flex-shrink: 0;
  width: 100%;
  box-sizing: border-box;
  margin-right: 0;
  padding: var(--app-toolbar-padding-y) calc(var(--app-toolbar-control-size) + var(--app-toolbar-padding-x))
    var(--app-toolbar-padding-y) var(--app-toolbar-padding-x);
}

.project-management-dialog .el-dialog__headerbtn {
  top: var(--app-toolbar-padding-y);
  right: 4px;
  width: var(--app-toolbar-control-size);
  height: var(--app-toolbar-control-size);
}

html[data-ui-size='compact'] .project-management-dialog-action {
  min-height: var(--app-control-height-sm);
  gap: 4px;
  padding: 0 var(--project-dialog-action-padding, 8px);
}

.project-management-dialog .el-dialog__body {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  height: auto;
  min-height: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 0;
  overflow: hidden;
}

.project-switcher-popper {
  max-width: calc(100vw - 48px) !important;
  box-sizing: border-box;
}
</style>
