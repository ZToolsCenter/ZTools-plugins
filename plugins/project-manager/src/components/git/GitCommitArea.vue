<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, useTemplateRef } from 'vue';
import { useGitStore } from '../../stores/git.ts';
import { useSettingsStore } from '../../stores/settings.ts';
import { useI18n } from 'vue-i18n';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { Project } from '../../types.ts';
import { showPersistentGitError } from './message.ts';
import { applyGeneratedCommitMessage } from './aiCommitMessageTarget.ts';
import { buildAiAttempts } from '../../utils/aiFallback.ts';

/***********************组件输入与依赖*********************/

const props = defineProps<{
  project: Project;
}>();

const { t } = useI18n();
const gitStore = useGitStore();
const settingsStore = useSettingsStore();

/***********************提交信息状态*********************/

const commitMessage = computed({
  get: () => gitStore.commitMessage[props.project.id] || '',
  set: (v: string) => { gitStore.commitMessage[props.project.id] = v; },
});
const aiGenerating = computed(() => gitStore.isAiCommitMessageGenerating(props.project.id));
const menuOpen = ref(false);
const menuRef = useTemplateRef<HTMLElement>('menuRef');

const status = computed(() => gitStore.getStatus(props.project.id));
const summary = computed(() => gitStore.getSummary(props.project.id));

const stagedFiles = computed(() => status.value?.staged || []);
const unstagedCount = computed(() =>
  (status.value?.unstaged?.length || 0) + (status.value?.untracked?.length || 0)
);
const hasConflicts = computed(() =>
  Boolean(summary.value?.has_conflicts) || (status.value?.conflicted?.length || 0) > 0
);
/** 无 staged 但有未暂存变更时，提交将自动暂存 */
const willAutoStage = computed(() =>
  !hasConflicts.value && stagedFiles.value.length === 0 && unstagedCount.value > 0
);
const canCommit = computed(() =>
  !hasConflicts.value && (
    stagedFiles.value.length > 0 || willAutoStage.value
  )
);
/** amend：无冲突、有远程时仅 ahead 可改写；无远程也可 */
const canAmend = computed(() => {
  if (hasConflicts.value) return false;
  const s = summary.value;
  if (!s || s.is_detached) return false;
  if (!s.has_remote) return true;
  return s.ahead > 0 && s.behind === 0;
});

const aiEnabled = computed(() => settingsStore.settings.gitAiEnabled);

const commitHint = computed(() => {
  if (hasConflicts.value) return t('git.commitBlockedByConflict');
  if (willAutoStage.value) return t('git.commitAutoStageHint', { count: unstagedCount.value });
  return '';
});

/***********************通用判断*********************/

function isCancelledError(error: unknown): boolean {
  return String(error).toLowerCase().includes('cancelled');
}

function closeMenu() {
  menuOpen.value = false;
}

function onDocClick(e: MouseEvent) {
  if (!menuRef.value) return;
  if (!menuRef.value.contains(e.target as Node)) closeMenu();
}

onMounted(() => document.addEventListener('click', onDocClick));
onUnmounted(() => document.removeEventListener('click', onDocClick));

/***********************提交操作*********************/

async function handleCommit() {
  if (!commitMessage.value.trim()) {
    ElMessage.warning(t('git.commitEmpty'));
    return;
  }
  if (!canCommit.value) {
    if (hasConflicts.value) {
      ElMessage.warning(t('git.commitBlockedByConflict'));
    } else {
      ElMessage.warning(t('git.commitNoStaged'));
    }
    return;
  }
  try {
    await gitStore.commitWithAutoStage(
      props.project.id,
      props.project.path,
      commitMessage.value.trim(),
    );
    commitMessage.value = '';
    ElMessage.success(t('git.commitSuccess'));
  } catch (e: any) {
    if (String(e).includes('has_conflicts')) {
      ElMessage.warning(t('git.commitBlockedByConflict'));
      return;
    }
    if (isCancelledError(e)) {
      ElMessage.info(t('git.operationCancelled'));
      return;
    }
    showPersistentGitError(t('git.operationFailed', { error: String(e) }));
  }
}

async function handleCommitAndPush() {
  if (!commitMessage.value.trim()) {
    ElMessage.warning(t('git.commitEmpty'));
    return;
  }
  if (!canCommit.value) {
    if (hasConflicts.value) {
      ElMessage.warning(t('git.commitBlockedByConflict'));
    } else {
      ElMessage.warning(t('git.commitNoStaged'));
    }
    return;
  }
  try {
    await gitStore.commitWithAutoStage(
      props.project.id,
      props.project.path,
      commitMessage.value.trim(),
    );
    commitMessage.value = '';
    const s = summary.value;
    if (s && !s.has_remote) {
      await gitStore.push(props.project.id, props.project.path, 'origin', s.branch, false, true);
    } else {
      await gitStore.push(props.project.id, props.project.path);
    }
    ElMessage.success(t('git.commitAndPushSuccess'));
  } catch (e: any) {
    if (String(e).includes('has_conflicts')) {
      ElMessage.warning(t('git.commitBlockedByConflict'));
      return;
    }
    if (isCancelledError(e)) {
      ElMessage.info(t('git.operationCancelled'));
      return;
    }
    showPersistentGitError(t('git.operationFailed', { error: String(e) }));
  }
}

async function handleAmend() {
  closeMenu();
  if (!canAmend.value) {
    ElMessage.warning(t('git.amendDisabled'));
    return;
  }
  const msg = commitMessage.value.trim();
  try {
    await gitStore.amend(props.project.id, props.project.path, msg || undefined);
    if (msg) commitMessage.value = '';
    ElMessage.success(t('git.amendSuccess'));
  } catch (e: any) {
    if (isCancelledError(e)) {
      ElMessage.info(t('git.operationCancelled'));
      return;
    }
    showPersistentGitError(t('git.operationFailed', { error: String(e) }));
  }
}

async function handleUndoLastCommit(mode: 'soft' | 'mixed') {
  closeMenu();
  try {
    if (mode === 'mixed') {
      await ElMessageBox.confirm(t('git.undoCommitMixedConfirm'), t('common.warning'), {
        type: 'warning',
      });
    }
    await gitStore.resetTo(props.project.id, props.project.path, mode, 'HEAD~1');
    ElMessage.success(t('git.undoCommitSuccess'));
  } catch (e: any) {
    if (e === 'cancel' || e?.toString?.().includes('cancel')) return;
    if (isCancelledError(e)) {
      ElMessage.info(t('git.operationCancelled'));
      return;
    }
    showPersistentGitError(t('git.operationFailed', { error: String(e) }));
  }
}

/***********************AI提交信息生成*********************/

async function handleAiGenerate() {
  if (aiGenerating.value) return;

  const s = settingsStore.settings;
  // 槽位是否可用的判断收敛在 buildAiAttempts 里：
  // 空列表 = 压根没配好任何一个渠道
  const attempts = buildAiAttempts(s);
  if (attempts.length === 0) {
    ElMessage.warning(t('git.aiConfigMissing'));
    return;
  }

  const requestProjectId = props.project.id;
  try {
    // 自动暂存、diff 读取、取消令牌都在 store 里，
    // 组件被页签切换卸载后生成仍会继续，回来后仍显示进行中
    const result = await gitStore.generateAiCommitMessage(requestProjectId, props.project.path, {
      attempts,
      promptTemplate: s.gitAiPromptTemplate,
      stream: s.gitAiStream,
    });
    if (applyGeneratedCommitMessage(gitStore.commitMessage, requestProjectId, result.text)) {
      // 发生回退时要告诉用户实际用的不是首选渠道，否则他会以为首选一直正常
      if (result.didFallback) {
        ElMessage.success(t('git.aiSuccessFallback', { target: result.usedAttempt.label }));
      } else {
        ElMessage.success(t('git.aiSuccess'));
      }
    }
  } catch (e: any) {
    const msg = String(e);
    if (msg.includes('ai_cancelled')) {
      ElMessage.info(t('git.aiCancelled'));
      return;
    }
    // 另一个实例已经在生成（按钮此时是取消态），不重复提示
    if (msg.includes('ai_busy')) return;
    if (msg.includes('no_staged')) {
      ElMessage.warning(t('git.aiNoStaged'));
    } else {
      showPersistentGitError(t('git.aiError', { error: msg }));
    }
  }
}

/** 取消正在进行的生成：中止请求，状态由 store 统一收尾 */
function handleAiCancel() {
  gitStore.cancelAiCommitMessage(props.project.id);
}
</script>

<template>
  <div class="git-commit-area flex flex-col shrink-0 font-sans">
    <!-- Header -->
    <div class="git-commit-header flex items-center justify-between gap-2 px-2.5 py-0.5 shrink-0">
      <div class="flex min-w-0 items-center gap-2">
        <span class="app-text-meta font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1 shrink-0 whitespace-nowrap">
          <span class="i-mdi-message-text-outline text-xs text-blue-500/60" aria-hidden="true" />
          {{ t('git.commitMessage') }}
        </span>
        <span
          v-if="commitHint"
          class="git-commit-hint app-text-meta truncate"
          :class="{ 'is-conflict': hasConflicts }"
          :title="commitHint"
        >{{ commitHint }}</span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <button
          v-if="aiEnabled && aiGenerating"
          @click="handleAiCancel"
          class="git-ai-button git-ai-cancel app-outline-action app-text-control flex items-center gap-0.5 px-1.5 py-0.5 transition-colors cursor-pointer"
          :title="t('git.aiCancel')"
          :aria-label="t('git.aiCancel')"
        >
          <div class="i-mdi-stop text-xs" aria-hidden="true" />
          <span class="git-ai-label">{{ t('git.aiCancel') }}</span>
        </button>
        <button
          v-else-if="aiEnabled"
          @click="handleAiGenerate"
          :disabled="hasConflicts"
          class="git-ai-button app-outline-action app-text-control flex items-center gap-0.5 px-1.5 py-0.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          :title="t('git.aiGenerate')"
          :aria-label="t('git.aiGenerate')"
        >
          <div class="i-mdi-auto-fix text-xs" aria-hidden="true" />
          <span class="git-ai-label">{{ t('git.aiGenerate') }}</span>
        </button>
        <span
          v-if="stagedFiles.length > 0 && !hasConflicts"
          class="git-staged-pill app-text-caption px-1.5 py-0.5 rounded-full leading-none font-medium whitespace-nowrap"
        >{{ stagedFiles.length }} {{ t('git.staged') }}</span>
      </div>
    </div>

    <!-- Textarea -->
    <div class="git-commit-input-wrap px-1.5 py-0.5 flex-1 min-h-0 overflow-hidden">
      <textarea
        v-model="commitMessage"
        :placeholder="t('git.commitPlaceholder')"
        class="git-commit-textarea app-text-body block w-full h-full box-border px-2 py-1 rounded-md resize-none focus:outline-none transition-all duration-150"
        @keydown.ctrl.enter="handleCommit"
      />
    </div>

    <!-- Commit buttons -->
    <div class="git-commit-actions px-1.5 pb-1.5 shrink-0 flex gap-1.5">
      <button
        @click="handleCommit"
        :disabled="!commitMessage.trim() || !canCommit"
        class="git-commit-primary app-text-control flex-1 py-1.5 whitespace-nowrap rounded-md font-medium transition-all duration-200 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-1"
      >
        <div class="i-mdi-check text-xs" />
        {{ t('git.commit') }}
      </button>
      <button
        @click="handleCommitAndPush"
        :disabled="!commitMessage.trim() || !canCommit"
        class="git-commit-success app-text-control flex-1 py-1.5 whitespace-nowrap rounded-md font-medium transition-all duration-200 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-1"
        :title="t('git.commitAndPush')"
      >
        <div class="i-mdi-source-commit text-xs" />
        {{ t('git.commitAndPush') }}
      </button>
      <!-- 更多：amend / undo -->
      <div ref="menuRef" class="relative shrink-0">
        <button
          type="button"
          class="git-commit-more app-text-control h-full px-2 rounded-md cursor-pointer"
          :title="t('git.moreCommitActions')"
          @click.stop="menuOpen = !menuOpen"
        >
          <div class="i-mdi-dots-vertical text-sm" />
        </button>
        <div v-if="menuOpen" class="git-commit-menu">
          <button type="button" :disabled="!canAmend" @click="handleAmend">
            {{ t('git.amend') }}
          </button>
          <button type="button" @click="handleUndoLastCommit('soft')">
            {{ t('git.undoCommitSoft') }}
          </button>
          <button type="button" @click="handleUndoLastCommit('mixed')">
            {{ t('git.undoCommitMixed') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.git-commit-area {
  background: var(--app-surface);
  color: var(--app-text);
}

.git-ai-button {
  appearance: none;
  color: var(--app-primary);
}

.git-ai-label {
  display: var(--git-toolbar-action-label, inline);
  white-space: nowrap;
}

.git-ai-cancel {
  color: var(--app-danger);
}

.git-staged-pill {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}

.git-commit-hint {
  color: var(--app-text-muted);
}

.git-commit-hint.is-conflict {
  color: var(--app-danger);
}

.git-commit-textarea {
  border: 1px solid var(--app-border);
  background: var(--app-surface-soft);
  color: var(--app-text-secondary);
}

.git-commit-textarea:focus {
  border-color: color-mix(in srgb, var(--app-primary) 36%, transparent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--app-primary) 20%, transparent);
}

.git-commit-textarea::placeholder {
  color: var(--app-text-muted);
}

.git-commit-primary {
  background: var(--app-primary);
  color: white;
  box-shadow: var(--app-shadow-sm);
}

.git-commit-primary:hover:not(:disabled) {
  background: var(--app-primary-hover);
}

.git-commit-success {
  background: var(--app-success);
  color: white;
  box-shadow: var(--app-shadow-sm);
}

.git-commit-success:hover:not(:disabled) {
  background: color-mix(in srgb, var(--app-success) 86%, black);
}

.git-commit-more {
  border: 1px solid var(--app-border);
  background: var(--app-surface-soft);
  color: var(--app-text-secondary);
}

.git-commit-more:hover {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}

.git-commit-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 4px);
  width: max-content;
  min-width: 220px;
  max-width: min(320px, calc(100vw - 16px));
  padding: 4px;
  border-radius: 8px;
  border: 1px solid var(--app-border);
  background: var(--app-surface-raised, var(--app-surface));
  box-shadow: var(--app-shadow-md, 0 8px 24px rgba(0, 0, 0, 0.12));
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
}

.git-commit-menu button {
  display: flex;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  border: none;
  background: transparent;
  text-align: left;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: var(--app-font-control);
  color: var(--app-text-secondary);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.git-commit-menu button:hover:not(:disabled) {
  background: var(--app-primary-soft);
  color: var(--app-primary);
}

.git-commit-menu button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
