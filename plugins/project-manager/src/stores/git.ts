import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../api';
import { requestAiTextWithFallback, type AiFallbackResult } from '../utils/aiFallback.ts';
import {
  compactDiffForAi,
  isContextOverflowError,
  AI_DIFF_FALLBACK_TOTAL_BUDGET,
  AI_DIFF_FALLBACK_PER_FILE_BUDGET,
} from '../utils/aiDiff.ts';
import {
  readDiffSelection,
  writeDiffSelection,
  clearDiffSelection,
  pruneDiffSelections,
  type GitDiffSelection,
  type GitDiffSelectionByProject,
} from '../utils/gitDiffSelection.ts';
import type {
  AiAttempt,
  GitStatusResult,
  GitBranch,
  GitCommit,
  GitCommitFile,
  GitSubTab,
  GitSummary,
  GitStashEntry,
  GitTag,
  GitResetMode,
  GitPullStrategy,
} from '../types';
import { summarizeGitStatus, type ProjectGitOverview } from '../utils/projectGitOverview.ts';
import { notifyProjectFilesChanged } from '../utils/projectFilesChanged.ts';

const REPO_CHECK_MAX_AGE = 60_000;
const SUMMARY_STATUS_MAX_AGE = 15_000;
const HISTORY_MAX_AGE = 45_000;
/** 后台检查远程更新的最小间隔（同一仓库）：切换项目、切回前台都会触发一次，靠它压重复 */
const AUTO_FETCH_MIN_INTERVAL = 3 * 60_000;
/** 连续失败后的最大退避倍数：离线时不要每轮都硬打网络 */
const AUTO_FETCH_MAX_BACKOFF = 4;
/** 单次后台检查的超时：超过就终止，避免认证弹窗/断网把该仓库永久卡住 */
const AUTO_FETCH_TIMEOUT = 60_000;
/** 启动瞬间会同时探测多个项目；并发太高时 git 进程可能创建失败，限制同时探测数 */
const REPO_CHECK_CONCURRENCY = 4;
/** 探测失败（不是「不是仓库」）后的重试间隔，用完后等下一次交互再试 */
const REPO_CHECK_RETRY_DELAYS = [1_000, 3_000, 8_000] as const;
/** 单次仓库探测超时：网络盘 / 休眠磁盘上的 rev-parse 可能一直不返回 */
const REPO_CHECK_TIMEOUT_MS = 10_000;
type GitOperationKind =
  | 'stage'
  | 'unstage'
  | 'stageAll'
  | 'unstageAll'
  | 'commit'
  | 'amend'
  | 'pull'
  | 'push'
  | 'fetch'
  | 'switchBranch'
  | 'createBranch'
  | 'deleteBranch'
  | 'renameBranch'
  | 'merge'
  | 'rebase'
  | 'reset'
  | 'cherryPick'
  | 'revertCommit'
  | 'stash'
  | 'tag'
  | 'stageHunk'
  | 'unstageHunk'
  | 'discardHunk'
  | 'ignore'
  | 'stopTracking'
  | 'revertHunk'
  | 'discard'
  | 'discardUntracked';

export const useGitStore = defineStore('git', () => {
  // ─── State ───────────────────────────────────────────────────────────────
  const isGitRepo = ref<Record<string, boolean>>({});
  const summary = ref<Record<string, GitSummary>>({});
  const status = ref<Record<string, GitStatusResult>>({});
  const history = ref<Record<string, GitCommit[]>>({});
  const fileHistory = ref<Record<string, Record<string, GitCommit[]>>>({});
  const branches = ref<Record<string, GitBranch[]>>({});
  const commitDetails = ref<Record<string, Record<string, GitCommit>>>({});

  // 当前正在查看的 diff：**按 projectId 分桶**。
  // 原先是三个全局单值 ref，配合被 KeepAlive 缓存的多个 GitView 实例
  // 会互相清掉对方的 diff（缓存实例跟着全局 activeProjectId 一起变，
  // 清的正是即将要显示的那一份）。分桶后各项目互不可见、互不干扰。
  const diffSelections = ref<GitDiffSelectionByProject>({});
  // 最近使用顺序，用于超限淘汰；非响应式，与上面的 *Tasks 容器同一风格
  const diffSelectionOrder: string[] = [];

  // Commit file lists cached by projectId -> hash -> files
  const commitFiles = ref<Record<string, Record<string, GitCommitFile[]>>>({});
  // Currently selected commit hash in history
  const selectedCommitHash = ref<Record<string, string>>({});

  /**
   * Git 模块内的子页签（文件状态 / 提交历史），按项目分桶。
   *
   * 不能放在 GitView 组件里：快速管理弹窗和完整工作区是两个独立实例，
   * 弹窗里停在「提交历史」，进入完整工作区后局部状态是默认的「文件状态」，
   * 用户会以为自己点错了。放 store 后两处共享同一份选择。
   */
  const subTab = ref<Record<string, GitSubTab>>({});

  // Commit message per project (survives tab switches)
  const commitMessage = ref<Record<string, string>>({});

  // AI 提交信息生成状态按项目分桶：生成期间切走页签/项目再回来，
  // 进行中的状态不能丢（组件卸载不该等于任务结束）。
  const aiCommitGenerating = ref<Record<string, boolean>>({});
  const aiCommitControllers = new Map<string, AbortController>();

  // Loading states
  const loading = ref(false);
  const operationLoading = ref(false);
  const activeOperationKind = ref<GitOperationKind | null>(null);
  const activeOperationId = ref<string | null>(null);
  // projectId that owns the in-flight operation; UI gates loading display by
  // comparing this to the currently viewed project so a long-running pull/push
  // on project A does not paint a fake loading state onto project B when the
  // user switches projects mid-operation.
  const activeOperationProjectId = ref<string | null>(null);
  const operationCancellable = ref(false);
  const operationCancelling = ref(false);
  const coldStorage = ref(false);

  // 缓存时间戳
  const repoCheckedAt = ref<Record<string, number>>({});
  const summaryStatusLoadedAt = ref<Record<string, number>>({});
  const historyLoadedAt = ref<Record<string, number>>({});

  // 探测失败的项目：与「确认不是仓库」区分开。
  // 失败结果不写进 isGitRepo，否则一次瞬时失败（git 尚未可用、进程创建失败）
  // 会让 Git 模块在整个会话里消失，只能重启恢复。
  const repoCheckFailures = ref<Record<string, boolean>>({});

  /**
   * 后台远程检查（定时静默 fetch）状态。
   * 只更新远端跟踪分支，不动工作区，因此可以和用户操作并存；
   * autoFetchAt 同时充当节流时间戳与列表轮转的「最久未检查」排序依据。
   */
  const autoFetchAt = ref<Record<string, number>>({});
  const autoFetching = ref<Record<string, boolean>>({});
  const autoFetchFailures = ref<Record<string, number>>({});

  // In-flight request dedupe
  const repoCheckTasks = new Map<string, Promise<boolean>>();
  const summaryStatusTasks = new Map<string, Promise<void>>();
  const listOverviews = ref<Record<string, { path: string; updated: number; value: ProjectGitOverview }>>({});
  const listTasks = new Map<string, { path: string; task: Promise<void> }>();
  const repoPaths = new Map<string, string>();
  const statusRequests = new Map<string, symbol>();
  const summaryRequests = new Map<string, symbol>();
  const historyTasks = new Map<string, Promise<void>>();
  const fileHistoryTasks = new Map<string, Promise<void>>();
  let loadingCount = 0;

  // git rev-parse 并发闸门；非响应式，和上面的 *Tasks 容器同一风格
  const repoCheckQueue: (() => void)[] = [];
  let repoCheckActive = 0;
  // 失败重试定时器 / 已重试次数
  const repoRetryTimers = new Map<string, number>();
  const repoRetryCounts = new Map<string, number>();

  // ─── Getters ─────────────────────────────────────────────────────────────

  function getSummary(projectId: string): GitSummary | undefined {
    return summary.value[projectId];
  }

  function getStatus(projectId: string): GitStatusResult | undefined {
    return status.value[projectId];
  }

  function getFileHistory(projectId: string, file: string): GitCommit[] {
    return fileHistory.value[projectId]?.[file] || [];
  }

  /** 该项目当前正在查看的 diff；没有则返回共享空桶 */
  function getDiffSelection(projectId: string): GitDiffSelection {
    return readDiffSelection(diffSelections.value, projectId);
  }

  function getBranches(projectId: string): GitBranch[] {
    return branches.value[projectId] || [];
  }

  function getLocalBranches(projectId: string): GitBranch[] {
    return getBranches(projectId).filter(b => !b.is_remote);
  }

  function getRemoteBranches(projectId: string): GitBranch[] {
    return getBranches(projectId).filter(b => b.is_remote);
  }

  function getTotalChanges(projectId: string): number {
    const s = status.value[projectId];
    return summarizeGitStatus(s, isGitRepo.value[projectId])?.total ?? 0;
  }

  /**
   * 取 Git 子页签。未选择过时回落到「文件状态」。
   *
   * 不做可用性校验（是否真的是仓库），那是调用方/页签兜底逻辑的职责。
   */
  function getSubTab(projectId: string): GitSubTab {
    return subTab.value[projectId] ?? 'changes';
  }

  /**
   * 记住 Git 子页签。
   *
   * 弹窗与完整工作区共享这份选择：在弹窗里点到「提交历史」，
   * 进入完整工作区时应直接落在提交历史，而不是被重置回文件状态。
   */
  function rememberSubTab(projectId: string, tab: GitSubTab): void {
    subTab.value[projectId] = tab;
  }

  function isFresh(record: Record<string, number>, projectId: string, maxAgeMs: number): boolean {
    const timestamp = record[projectId];
    return typeof timestamp === 'number' && (Date.now() - timestamp) < maxAgeMs;
  }

  function beginLoading() {
    loadingCount += 1;
    loading.value = loadingCount > 0;
  }

  function endLoading() {
    loadingCount = Math.max(0, loadingCount - 1);
    loading.value = loadingCount > 0;
  }

  function setColdStorage(enabled: boolean): void {
    coldStorage.value = enabled;
  }

  function waitForUiPaint(): Promise<void> {
    return new Promise(resolve => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        setTimeout(resolve, 0);
        return;
      }
      window.requestAnimationFrame(() => resolve());
    });
  }

  async function withOperationLoading<T>(
    projectId: string | null,
    kind: GitOperationKind,
    task: (operationId?: string) => Promise<T>,
    options: { cancellable?: boolean } = {},
  ): Promise<T> {
    operationLoading.value = true;
    activeOperationKind.value = kind;
    activeOperationProjectId.value = projectId;
    operationCancellable.value = options.cancellable ?? false;
    operationCancelling.value = false;
    activeOperationId.value = operationCancellable.value ? crypto.randomUUID() : null;
    await waitForUiPaint();
    try {
      return await task(activeOperationId.value || undefined);
    } finally {
      operationLoading.value = false;
      activeOperationKind.value = null;
      activeOperationProjectId.value = null;
      activeOperationId.value = null;
      operationCancellable.value = false;
      operationCancelling.value = false;
    }
  }

  async function cancelActiveOperation(): Promise<void> {
    if (!activeOperationId.value || !operationCancellable.value || operationCancelling.value) {
      return;
    }

    operationCancelling.value = true;
    try {
      await api.gitCancelOperation(activeOperationId.value);
    } finally {
      operationCancelling.value = false;
    }
  }

  // ─── Refresh Actions (on-demand) ────────────────────────────────────────

  /***********************仓库探测的并发与重试*********************/

  function acquireRepoCheckSlot(): Promise<() => void> {
    return new Promise((resolve) => {
      const release = () => {
        repoCheckActive = Math.max(0, repoCheckActive - 1);
        const next = repoCheckQueue.shift();
        if (next) next();
      };
      const start = () => {
        repoCheckActive += 1;
        resolve(release);
      };
      if (repoCheckActive < REPO_CHECK_CONCURRENCY) start();
      else repoCheckQueue.push(start);
    });
  }

  async function gitCheckLimited(path: string): Promise<boolean> {
    const release = await acquireRepoCheckSlot();
    try {
      // 网络盘/休眠磁盘上的 git 可能长时间不返回；加超时避免一个探测把并发槽位永久占住，
      // 也避免调用方（页签解析）一直等下去。
      return await withRepoCheckTimeout(api.gitCheck(path));
    } finally {
      release();
    }
  }

  function withRepoCheckTimeout(task: Promise<boolean>): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error(`Git repository check timed out after ${REPO_CHECK_TIMEOUT_MS}ms`));
      }, REPO_CHECK_TIMEOUT_MS);
      task.then(
        (value) => {
          window.clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  function clearRepoRetry(projectId: string): void {
    const timer = repoRetryTimers.get(projectId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      repoRetryTimers.delete(projectId);
    }
    repoRetryCounts.delete(projectId);
  }

  /**
   * 探测失败后自动补一次检查。
   *
   * 首次启动时 git 可能还没准备好（PATH 未注入、并发创建进程失败），
   * 这类失败不该让 Git 模块消失到下次重启；退避重试几次，成功即自动恢复。
   */
  function scheduleRepoRetry(projectId: string, path: string): void {
    if (repoRetryTimers.has(projectId)) return;
    const attempt = repoRetryCounts.get(projectId) ?? 0;
    const delay = REPO_CHECK_RETRY_DELAYS[attempt];
    if (delay === undefined) return;

    repoRetryCounts.set(projectId, attempt + 1);
    const timer = window.setTimeout(() => {
      repoRetryTimers.delete(projectId);
      void checkGitRepo(projectId, path, { force: true });
    }, delay);
    repoRetryTimers.set(projectId, timer);
  }

  /** 仓库能力是否已经确认过（失败不算确认，调用方应重新探测） */
  function isGitCapabilityKnown(projectId: string): boolean {
    return projectId in isGitRepo.value && !repoCheckFailures.value[projectId];
  }

  async function checkGitRepo(
    projectId: string,
    path: string,
    options: { force?: boolean; maxAgeMs?: number } = {},
  ): Promise<boolean> {
    const force = options.force ?? false;
    const maxAgeMs = options.maxAgeMs ?? REPO_CHECK_MAX_AGE;
    if (repoPaths.get(projectId) !== path) {
      repoPaths.set(projectId, path);
      repoCheckTasks.delete(projectId);
      listTasks.delete(projectId);
      statusRequests.delete(projectId);
      summaryRequests.delete(projectId);
      summaryStatusTasks.delete(projectId);
      clearRepoRetry(projectId);
      delete listOverviews.value[projectId];
      delete isGitRepo.value[projectId];
      delete repoCheckedAt.value[projectId];
      delete summaryStatusLoadedAt.value[projectId];
      delete status.value[projectId];
      delete summary.value[projectId];
    }

    if (!force && coldStorage.value) {
      return isGitRepo.value[projectId] || false;
    }

    if (!force && projectId in isGitRepo.value && !repoCheckFailures.value[projectId] && isFresh(repoCheckedAt.value, projectId, maxAgeMs)) {
      return isGitRepo.value[projectId];
    }

    const pendingTask = repoCheckTasks.get(projectId);
    if (pendingTask) {
      return pendingTask;
    }

    const task = (async () => {
      try {
        const result = await gitCheckLimited(path);
        if (repoPaths.get(projectId) !== path) return false;
        if (!result) {
          delete listOverviews.value[projectId];
          delete summaryStatusLoadedAt.value[projectId];
          delete status.value[projectId];
          delete summary.value[projectId];
        }
        isGitRepo.value[projectId] = result;
        repoCheckedAt.value[projectId] = Date.now();
        if (repoCheckFailures.value[projectId]) {
          delete repoCheckFailures.value[projectId];
        }
        clearRepoRetry(projectId);
        return result;
      } catch (e) {
        // 失败不等于「不是仓库」：保留上一次的结论，标记为未确认并安排重试
        if (repoPaths.get(projectId) !== path) return false;
        console.error('Failed to check git repo:', e);
        repoCheckFailures.value[projectId] = true;
        scheduleRepoRetry(projectId, path);
        return isGitRepo.value[projectId] === true;
      }
    })();

    repoCheckTasks.set(projectId, task);

    try {
      return await task;
    } finally {
      if (repoCheckTasks.get(projectId) === task) {
        repoCheckTasks.delete(projectId);
      }
    }
  }

  // The dashboard keeps counts only. Opening Git still loads the actual file list.
  function getOverview(id: string): ProjectGitOverview | undefined {
    return listOverviews.value[id]?.value ?? summarizeGitStatus(status.value[id], isGitRepo.value[id], summary.value[id]);
  }

  async function ensureListOverview(id: string, path: string, force = false): Promise<void> {
    if (!force && coldStorage.value) return;
    const cached = listOverviews.value[id];
    if (!force && cached?.path === path && Date.now() - cached.updated < SUMMARY_STATUS_MAX_AGE) return;
    if (!force && repoPaths.get(id) === path && status.value[id] && isFresh(summaryStatusLoadedAt.value, id, SUMMARY_STATUS_MAX_AGE)) return;
    const pending = listTasks.get(id);
    if (pending?.path === path && !force) return pending.task;
    const probe = checkGitRepo(id, path, { force });
    const task = probe.then(async isRepo => {
      if (!isRepo || listTasks.get(id)?.task !== task) return;
      const files = await api.gitStatus(path);
      if (listTasks.get(id)?.task !== task || repoPaths.get(id) !== path) return;
      const value = summarizeGitStatus(files, true);
      if (value) listOverviews.value[id] = { path, value, updated: Date.now() };
    }).catch(error => {
      if (listTasks.get(id)?.task !== task) return;
      repoCheckFailures.value[id] = true;
      console.warn('Failed to load Git overview:', error);
    });
    listTasks.set(id, { path, task });
    try { await task; } finally {
      if (listTasks.get(id)?.task === task) listTasks.delete(id);
    }
  }

  async function initRepo(projectId: string, path: string): Promise<void> {
    await api.gitInit(path);
    isGitRepo.value[projectId] = true;
    repoCheckedAt.value[projectId] = Date.now();
    if (repoCheckFailures.value[projectId]) {
      delete repoCheckFailures.value[projectId];
    }
    clearRepoRetry(projectId);
    await refreshSummaryAndStatus(projectId, path);
  }

  async function refreshSummary(projectId: string, path: string): Promise<void> {
    const request = Symbol();
    summaryRequests.set(projectId, request);
    try {
      const result = await api.gitSummary(path);
      if (summaryRequests.get(projectId) !== request) return;
      summary.value[projectId] = result;
      // 后台 autoFetch 只刷新 summary：同步回写列表概览的 ahead/behind，避免列表徽标停在旧缓存。
      const existingOverview = listOverviews.value[projectId];
      if (existingOverview && existingOverview.path === path) {
        listOverviews.value[projectId] = {
          ...existingOverview,
          value: {
            ...existingOverview.value,
            ahead: result.ahead,
            behind: result.behind,
          },
        };
      }
    } catch (e) {
      console.error('Failed to get git summary:', e);
    }
  }

  async function refreshStatus(projectId: string, path: string): Promise<void> {
    const request = Symbol();
    statusRequests.set(projectId, request);
    try {
      const files = await api.gitStatus(path);
      if (statusRequests.get(projectId) !== request) return;
      listTasks.delete(projectId);
      delete listOverviews.value[projectId];
      status.value[projectId] = files;
      statusLoadedAt(projectId);
      // 选中的文件已不在 status 里就清掉该项目的 diff。
      // 比对的是**该项目自己**那一桶——原先用全局单值比对，会出现
      // 「在 B 刷新 status 却清掉了 A 正在看的 diff」。
      const selection = getDiffSelection(projectId);
      if (selection.file && selection.source === 'worktree') {
        const s = status.value[projectId];
        const fileStillExists = s && [
          ...s.staged,
          ...s.unstaged,
          ...s.untracked,
          ...s.conflicted,
        ].some(f => f.path === selection.file);
        if (!fileStillExists) {
          clearDiff(projectId);
        }
      }
    } catch (e) {
      console.error('Failed to get git status:', e);
    }
  }

  async function refreshAfterMutation(projectId: string, path: string): Promise<void> {
    await Promise.all([
      refreshSummary(projectId, path),
      refreshStatus(projectId, path),
    ]);
    summaryStatusLoadedAt.value[projectId] = Date.now();
  }

  async function refreshSummaryAndStatus(projectId: string, path: string): Promise<void> {
    if (!(await checkGitRepo(projectId, path, { force: true }))) {
      return;
    }
    beginLoading();
    try {
      await Promise.all([
        refreshSummary(projectId, path),
        refreshStatus(projectId, path),
      ]);
      summaryStatusLoadedAt.value[projectId] = Date.now();
    } finally {
      endLoading();
    }
  }

  async function refreshHistory(projectId: string, path: string, maxCount?: number): Promise<void> {
    try {
      history.value[projectId] = await api.gitHistory(path, maxCount);
      historyLoadedAt.value[projectId] = Date.now();
    } catch (e) {
      console.error('Failed to get git history:', e);
    }
  }

  async function refreshFileHistory(projectId: string, path: string, file: string, maxCount?: number): Promise<void> {
    try {
      const commits = await api.gitFileHistory(path, file, maxCount);
      if (!fileHistory.value[projectId]) fileHistory.value[projectId] = {};
      fileHistory.value[projectId][file] = commits;
    } catch (e) {
      console.error('Failed to get file history:', e);
    }
  }

  function statusLoadedAt(projectId: string): void {
    summaryStatusLoadedAt.value[projectId] = Date.now();
  }

  async function ensureSummaryAndStatus(
    projectId: string,
    path: string,
    options: { force?: boolean; maxAgeMs?: number } = {},
  ): Promise<void> {
    const force = options.force ?? false;
    const maxAgeMs = options.maxAgeMs ?? SUMMARY_STATUS_MAX_AGE;

    if (!force && coldStorage.value) {
      return;
    }

    if (!(await checkGitRepo(projectId, path, { force }))) {
      return;
    }

    if (!force && isFresh(summaryStatusLoadedAt.value, projectId, maxAgeMs)) {
      return;
    }

    const pendingTask = summaryStatusTasks.get(projectId);
    if (pendingTask) {
      return pendingTask;
    }

    const task = (async () => {
      beginLoading();
      try {
        await Promise.all([
          refreshSummary(projectId, path),
          refreshStatus(projectId, path),
        ]);
        summaryStatusLoadedAt.value[projectId] = Date.now();
      } finally {
        endLoading();
      }
    })();

    summaryStatusTasks.set(projectId, task);

    try {
      await task;
    } finally {
      if (summaryStatusTasks.get(projectId) === task) {
        summaryStatusTasks.delete(projectId);
      }
    }
  }

  async function ensureHistory(
    projectId: string,
    path: string,
    options: { force?: boolean; maxAgeMs?: number; maxCount?: number } = {},
  ): Promise<void> {
    const force = options.force ?? false;
    const maxAgeMs = options.maxAgeMs ?? HISTORY_MAX_AGE;
    const maxCount = options.maxCount;

    if (!force && coldStorage.value) {
      return;
    }

    if (!(await checkGitRepo(projectId, path, { force }))) {
      return;
    }

    if (!force && isFresh(historyLoadedAt.value, projectId, maxAgeMs)) {
      return;
    }

    const pendingTask = historyTasks.get(projectId);
    if (pendingTask) {
      return pendingTask;
    }

    const task = refreshHistory(projectId, path, maxCount);
    historyTasks.set(projectId, task);

    try {
      await task;
    } finally {
      if (historyTasks.get(projectId) === task) {
        historyTasks.delete(projectId);
      }
    }
  }

  async function ensureFileHistory(
    projectId: string,
    path: string,
    file: string,
    options: { force?: boolean; maxCount?: number } = {},
  ): Promise<void> {
    if (!options.force && coldStorage.value) return;
    if (!(await checkGitRepo(projectId, path, { force: options.force }))) return;

    const key = `${projectId}:${file}`;
    const existing = fileHistory.value[projectId]?.[file];
    if (!options.force && existing) return;
    const pendingTask = fileHistoryTasks.get(key);
    if (pendingTask) return pendingTask;

    const task = refreshFileHistory(projectId, path, file, options.maxCount);
    fileHistoryTasks.set(key, task);
    try {
      await task;
    } finally {
      if (fileHistoryTasks.get(key) === task) fileHistoryTasks.delete(key);
    }
  }

  async function refreshBranches(projectId: string, path: string): Promise<void> {
    try {
      branches.value[projectId] = await api.gitListBranches(path);
    } catch (e) {
      console.error('Failed to get branches:', e);
    }
  }

  async function refreshRepositoryState(
    projectId: string,
    path: string,
    options: { includeHistory?: boolean; includeBranches?: boolean } = {},
  ): Promise<void> {
    await refreshSummaryAndStatus(projectId, path);

    const tasks: Promise<void>[] = [];
    if (options.includeHistory) {
      tasks.push(refreshHistory(projectId, path));
    }
    if (options.includeBranches) {
      tasks.push(refreshBranches(projectId, path));
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  // ─── Git Operations ──────────────────────────────────────────────────────

  async function stageFiles(projectId: string, path: string, files: string[]): Promise<void> {
    await withOperationLoading(projectId, 'stage', async () => {
      await api.gitStage(path, files);
      await refreshAfterMutation(projectId, path);
    });
  }

  async function unstageFiles(projectId: string, path: string, files: string[]): Promise<void> {
    await withOperationLoading(projectId, 'unstage', async () => {
      await api.gitUnstage(path, files);
      await refreshAfterMutation(projectId, path);
    });
  }

  async function stageAll(projectId: string, path: string): Promise<void> {
    await withOperationLoading(projectId, 'stageAll', async () => {
      await api.gitStageAll(path);
      await refreshAfterMutation(projectId, path);
    });
  }

  async function unstageAll(projectId: string, path: string): Promise<void> {
    await withOperationLoading(projectId, 'unstageAll', async () => {
      await api.gitUnstageAll(path);
      await refreshAfterMutation(projectId, path);
    });
  }

  async function commit(projectId: string, path: string, message: string): Promise<string> {
    return withOperationLoading(projectId, 'commit', async () => {
      const result = await api.gitCommit(path, message);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      return result;
    });
  }

  /**
   * 无 staged 时自动 stage 全部再提交；有冲突时拒绝。
   * 供工作区「一键提交」使用。
   */
  async function commitWithAutoStage(
    projectId: string,
    path: string,
    message: string,
  ): Promise<string> {
    const s = status.value[projectId];
    const summaryState = summary.value[projectId];
    if (summaryState?.has_conflicts || (s?.conflicted?.length ?? 0) > 0) {
      throw new Error('has_conflicts');
    }
    const stagedCount = s?.staged?.length ?? 0;
    const dirtyCount =
      (s?.unstaged?.length ?? 0) + (s?.untracked?.length ?? 0);
    if (stagedCount === 0 && dirtyCount > 0) {
      await stageAll(projectId, path);
    }
    return commit(projectId, path, message);
  }

  async function amend(projectId: string, path: string, message?: string): Promise<string> {
    return withOperationLoading(projectId, 'amend', async () => {
      const result = await api.gitAmend(path, message);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      return result;
    });
  }

  async function pull(
    projectId: string,
    path: string,
    remote?: string,
    branch?: string,
    strategy?: GitPullStrategy,
  ): Promise<string> {
    return withOperationLoading(projectId, 'pull', async (operationId) => {
      const result = await api.gitPull(path, remote, branch, operationId, strategy);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      // 拉取可能带来 package.json / pom.xml：立即触发项目类型检测
      notifyProjectFilesChanged(path);
      return result;
    }, { cancellable: true });
  }

  async function push(
    projectId: string,
    path: string,
    remote?: string,
    branch?: string,
    force?: boolean,
    setUpstream?: boolean,
    forceWithLease?: boolean,
  ): Promise<string> {
    return withOperationLoading(projectId, 'push', async (operationId) => {
      const result = await api.gitPush(
        path,
        remote,
        branch,
        force,
        setUpstream,
        operationId,
        forceWithLease,
      );
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      return result;
    }, { cancellable: true });
  }

  async function fetch(projectId: string, path: string, remote?: string): Promise<string> {
    return withOperationLoading(projectId, 'fetch', async (operationId) => {
      const result = await api.gitFetch(path, remote, operationId);
      // 手动拉过就不必再让后台检查重复跑同一仓库
      autoFetchAt.value[projectId] = Date.now();
      autoFetchFailures.value[projectId] = 0;
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      return result;
    }, { cancellable: true });
  }

  /**
   * 静默检查远程更新：只 `git fetch` 更新远端跟踪分支，不动工作区。
   *
   * 与手动 fetch 的区别：不进 operationLoading（不显示加载态、不可取消）、
   * 失败不弹错（离线 / 无权限 / 远端已删都是常态），同一仓库有最短间隔与失败退避。
   * 返回 true 表示这一轮确实发起了检查。
   */
  async function autoFetch(
    projectId: string,
    path: string,
    options: { force?: boolean } = {},
  ): Promise<boolean> {
    if (coldStorage.value) return false;
    if (autoFetching.value[projectId]) return false;
    // 用户正在这个项目上做 git 操作（pull/push/commit…）时不要插一脚
    if (operationLoading.value && activeOperationProjectId.value === projectId) return false;

    let current = summary.value[projectId];
    if (!current) {
      await refreshSummary(projectId, path);
      current = summary.value[projectId];
    }
    // 没有远程 / 没有上游分支时，fetch 拿不到有意义的结果
    if (!current || !current.has_remote) return false;

    const failures = autoFetchFailures.value[projectId] || 0;
    const backoff = Math.min(2 ** Math.min(failures, 2), AUTO_FETCH_MAX_BACKOFF);
    const last = autoFetchAt.value[projectId] || 0;
    if (!(options.force ?? false) && Date.now() - last < AUTO_FETCH_MIN_INTERVAL * backoff) {
      return false;
    }

    autoFetching.value[projectId] = true;
    // 先占时间戳：项目快速来回切换时不会重复发起同一仓库的检查
    autoFetchAt.value[projectId] = Date.now();
    // 后台检查必须自己收尾：认证弹窗 / 断网时 git 可能一直不返回，
    // 超时就终止这次 fetch，避免该仓库此后再也轮不到检查。
    const operationId = `git-auto-fetch-${projectId}-${Date.now()}`;
    const watchdog = setTimeout(() => {
      void api.gitCancelOperation(operationId).catch(() => {});
    }, AUTO_FETCH_TIMEOUT);
    try {
      await api.gitFetch(path, current.remote_name || undefined, operationId);
      autoFetchFailures.value[projectId] = 0;
      // 只需要 ahead/behind，刷新 summary 就够，不用重扫工作区文件状态
      await refreshSummary(projectId, path);
      return true;
    } catch {
      autoFetchFailures.value[projectId] = failures + 1;
      return false;
    } finally {
      clearTimeout(watchdog);
      autoFetching.value[projectId] = false;
    }
  }

  /** 上次后台检查时间，列表轮转时用来挑「最久没检查」的仓库 */
  function getAutoFetchAt(projectId: string): number {
    return autoFetchAt.value[projectId] || 0;
  }

  async function switchBranch(projectId: string, path: string, branch: string): Promise<string> {
    return withOperationLoading(projectId, 'switchBranch', async () => {
      const result = await api.gitSwitchBranch(path, branch);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      // 分支切换会整体替换工作区文件
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function createAndSwitchBranch(projectId: string, path: string, name: string, startPoint?: string): Promise<string> {
    return withOperationLoading(projectId, 'createBranch', async () => {
      const result = await api.gitCreateAndSwitchBranch(path, name, startPoint);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      return result;
    });
  }

  async function deleteBranch(projectId: string, path: string, name: string, force?: boolean): Promise<string> {
    return withOperationLoading(projectId, 'deleteBranch', async () => {
      const result = await api.gitDeleteBranch(path, name, force);
      await refreshRepositoryState(projectId, path, { includeBranches: true });
      return result;
    });
  }

  async function renameBranch(projectId: string, path: string, oldName: string, newName: string): Promise<string> {
    return withOperationLoading(projectId, 'renameBranch', async () => {
      const result = await api.gitRenameBranch(path, oldName, newName);
      await refreshRepositoryState(projectId, path, { includeBranches: true });
      return result;
    });
  }

  async function mergeBranch(projectId: string, path: string, branch: string): Promise<string> {
    return withOperationLoading(projectId, 'merge', async () => {
      const result = await api.gitMerge(path, branch);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function mergeContinue(projectId: string, path: string): Promise<string> {
    return withOperationLoading(projectId, 'merge', async () => {
      const result = await api.gitMergeContinue(path);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function mergeAbort(projectId: string, path: string): Promise<string> {
    return withOperationLoading(projectId, 'merge', async () => {
      const result = await api.gitMergeAbort(path);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function rebaseBranch(projectId: string, path: string, branch: string): Promise<string> {
    return withOperationLoading(projectId, 'rebase', async () => {
      const result = await api.gitRebase(path, branch);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function resetTo(
    projectId: string,
    path: string,
    mode: GitResetMode,
    target?: string,
  ): Promise<string> {
    return withOperationLoading(projectId, 'reset', async () => {
      const result = await api.gitReset(path, mode, target);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function cherryPick(projectId: string, path: string, hash: string): Promise<string> {
    return withOperationLoading(projectId, 'cherryPick', async () => {
      const result = await api.gitCherryPick(path, hash);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  async function revertCommit(projectId: string, path: string, hash: string): Promise<string> {
    return withOperationLoading(projectId, 'revertCommit', async () => {
      const result = await api.gitRevertCommit(path, hash);
      clearDiff(projectId);
      await refreshRepositoryState(projectId, path, { includeHistory: true, includeBranches: true });
      notifyProjectFilesChanged(path);
      return result;
    });
  }

  // ─── Stash / Tags ───────────────────────────────────────────────────────

  async function listStashes(path: string): Promise<GitStashEntry[]> {
    return api.gitStashList(path);
  }

  async function stashSave(projectId: string, path: string, message?: string): Promise<string> {
    return withOperationLoading(projectId, 'stash', async () => {
      const result = await api.gitStashSave(path, message);
      await refreshStatus(projectId, path);
      return result;
    });
  }

  async function stashPop(projectId: string, path: string, index?: number): Promise<string> {
    return withOperationLoading(projectId, 'stash', async () => {
      const result = await api.gitStashPop(path, index);
      await refreshRepositoryState(projectId, path, { includeHistory: true });
      return result;
    });
  }

  async function stashApply(projectId: string, path: string, index?: number): Promise<string> {
    return withOperationLoading(projectId, 'stash', async () => {
      const result = await api.gitStashApply(path, index);
      await refreshStatus(projectId, path);
      return result;
    });
  }

  async function stashDrop(projectId: string, path: string, index: number): Promise<string> {
    return withOperationLoading(projectId, 'stash', async () => {
      return api.gitStashDrop(path, index);
    });
  }

  async function listTags(path: string): Promise<GitTag[]> {
    return api.gitTags(path);
  }

  async function createTag(
    projectId: string,
    path: string,
    name: string,
    message?: string,
    target?: string,
  ): Promise<string> {
    return withOperationLoading(projectId, 'tag', async () => {
      return api.gitCreateTag(path, name, message, target);
    });
  }

  async function deleteTag(projectId: string, path: string, name: string): Promise<string> {
    return withOperationLoading(projectId, 'tag', async () => {
      return api.gitDeleteTag(path, name);
    });
  }

  async function getDiff(
    projectId: string,
    path: string,
    file?: string,
    staged?: boolean,
    oldPath?: string,
  ): Promise<string> {
    try {
      const result = await api.gitDiff(path, file, staged);
      writeDiffSelection(diffSelections.value, diffSelectionOrder, projectId, {
        content: result,
        file: file || '',
        staged: staged || false,
        oldPath,
        source: 'worktree',
      });
      return result;
    } catch (e) {
      // 加载diff失败时清除当前diff状态，避免显示过期内容
      clearDiff(projectId);
      throw e;
    }
  }

  async function getDiffCommit(projectId: string, path: string, hash: string): Promise<string> {
    const result = await api.gitDiffCommit(path, hash);
    // 显式写全 file/staged，避免只覆盖 content 而留下上一次的文件名（既有脏状态）
    writeDiffSelection(diffSelections.value, diffSelectionOrder, projectId, {
      content: result,
      file: '',
      staged: false,
      source: { commit: hash },
    });
    return result;
  }

  async function refreshCommitFiles(projectId: string, path: string, hash: string): Promise<GitCommitFile[]> {
    try {
      const files = await api.gitCommitFiles(path, hash);
      if (!commitFiles.value[projectId]) {
        commitFiles.value[projectId] = {};
      }
      commitFiles.value[projectId][hash] = files;
      return files;
    } catch {
      return [];
    }
  }

  async function refreshCommitDetail(projectId: string, path: string, hash: string): Promise<GitCommit> {
    const detail = await api.gitCommitDetail(path, hash);
    if (!commitDetails.value[projectId]) {
      commitDetails.value[projectId] = {};
    }
    commitDetails.value[projectId][hash] = detail;
    return detail;
  }

  function getCommitFiles(projectId: string, hash: string): GitCommitFile[] {
    return commitFiles.value[projectId]?.[hash] || [];
  }

  function getCommitDetail(projectId: string, hash: string): GitCommit | undefined {
    return commitDetails.value[projectId]?.[hash];
  }

  async function getDiffCommitFile(
    projectId: string,
    path: string,
    hash: string,
    file: string,
    oldPath?: string,
  ): Promise<string> {
    const result = await api.gitDiffCommitFile(path, hash, file);
    // 显式写 staged: false —— 原先漏写，会留下上一次工作区 diff 的 staged 值
    writeDiffSelection(diffSelections.value, diffSelectionOrder, projectId, {
      content: result,
      file,
      staged: false,
      oldPath,
      source: { commit: hash },
    });
    return result;
  }

  async function getImageDiff(
    projectId: string,
    path: string,
    file: string,
    staged?: boolean,
    commit?: string,
    oldPath?: string,
  ) {
    void projectId;
    return api.gitGetImageDiff(path, file, staged, commit, oldPath);
  }

  async function getBinaryDiffMeta(
    path: string,
    file: string,
    staged?: boolean,
    commit?: string,
    oldPath?: string,
  ) {
    return api.gitGetBinaryDiffMeta(path, file, staged, commit, oldPath);
  }

  async function revertHunk(projectId: string, path: string, patch: string, staged?: boolean): Promise<string> {
    return withOperationLoading(projectId, 'revertHunk', async () => {
      const result = await api.gitRevertHunk(path, patch, staged);
      await refreshAfterMutation(projectId, path);
      const selection = getDiffSelection(projectId);
      if (selection.file && selection.source === 'worktree') {
        await getDiff(projectId, path, selection.file, selection.staged, selection.oldPath);
      }
      return result;
    });
  }

  async function applyHunk(
    projectId: string,
    path: string,
    patch: string,
    mode: 'stage' | 'unstage' | 'discard',
  ): Promise<string> {
    return withOperationLoading(projectId, `${mode}Hunk`, async () => {
      const result = await api.gitApplyHunk(path, patch, mode);
      await refreshAfterMutation(projectId, path);
      const selection = getDiffSelection(projectId);
      if (selection.file && selection.source === 'worktree') {
        await getDiff(projectId, path, selection.file, selection.staged, selection.oldPath);
      }
      return result;
    });
  }

  async function addIgnorePattern(
    projectId: string,
    path: string,
    files: string[],
    kind: 'file' | 'filename' | 'extension' | 'directory',
    local?: boolean,
  ): Promise<string[]> {
    return withOperationLoading(projectId, 'ignore', async () => {
      const patterns = await api.gitAddIgnorePattern(path, files, kind, local);
      await refreshAfterMutation(projectId, path);
      return patterns;
    });
  }

  async function stopTracking(
    projectId: string,
    path: string,
    files: string[],
    kind: 'file' | 'filename' | 'extension' | 'directory',
    local?: boolean,
  ): Promise<string> {
    return withOperationLoading(projectId, 'stopTracking', async () => {
      const result = await api.gitStopTracking(path, files, kind, local);
      await refreshAfterMutation(projectId, path);
      return result;
    });
  }

  async function discardFiles(projectId: string, path: string, files: string[]): Promise<void> {
    await withOperationLoading(projectId, 'discard', async () => {
      await api.gitDiscard(path, files);
      await refreshAfterMutation(projectId, path);
    });
  }

  /**
   * 生成 AI 提交信息，按配置的槽位顺序回退。
   *
   * 返回实际生效的那次尝试，调用方可以据此提示用户「用的不是首选渠道」。
   *
   * 生成状态与取消令牌都由 store 持有：组件（GitCommitArea）会被页签切换卸载，
   * 局部状态会跟着丢失，导致「正在生成」显示不回来、还能再点一次发起第二个请求。
   */
  async function generateAiCommitMessageV3(
    projectId: string,
    path: string,
    settings: {
      attempts: AiAttempt[];
      promptTemplate?: string;
      stream?: boolean;
    }
  ): Promise<AiFallbackResult> {
    if (aiCommitGenerating.value[projectId]) {
      throw new Error('ai_busy');
    }

    const controller = new AbortController();
    aiCommitControllers.set(projectId, controller);
    // 同步置位，抢在第一个 await 之前拦住重复点击
    aiCommitGenerating.value[projectId] = true;

    const throwIfCancelled = () => {
      if (controller.signal.aborted) throw new Error('ai_cancelled');
    };

    try {
      /***********************无 staged 时先自动暂存，便于 AI 读取 diff*********************/
      const s = status.value[projectId];
      const stagedCount = s?.staged?.length ?? 0;
      const dirtyCount = (s?.unstaged?.length ?? 0) + (s?.untracked?.length ?? 0);
      if (stagedCount === 0 && dirtyCount > 0) {
        await stageAll(projectId, path);
      }
      throwIfCancelled();

      /***********************AI 提交信息仅使用已暂存内容*********************/
      const rawDiff = await api.gitDiffForAi(path);
      throwIfCancelled();
      if (!rawDiff.trim()) {
        throw new Error('no_staged');
      }

      const systemPrompt = settings.promptTemplate?.trim() ||
        `Generate a git commit message with these rules:
1. The first line must use Conventional Commits format: <type>(<scope>): <short summary>.
2. Use one of these types: feat, fix, refactor, chore, docs, style, test, perf.
3. Add a blank line after the first line, then write a concise body describing the concrete changes.
4. Write the body in Chinese. The first line may be in Chinese or English.
5. Keep each line within 72 characters.
6. Output only the commit message itself, with no extra explanation.`;

      // 大改动 / 大文件 / 二进制先压缩，避免请求体超过模型最大输入 token
      const buildMessages = (diff: string) => [
        { role: 'system' as const, content: systemPrompt },
        { role: 'user' as const, content: `Git diff:\n\`\`\`\n${diff}\n\`\`\`` },
      ];
      const requestOptions = {
        maxTokens: 200,
        temperature: 0.3,
        stream: settings.stream,
        signal: controller.signal,
      };

      // 槽位是否可用的判断收敛在 buildAiAttempts 里，这里只负责空列表兜底
      let result: AiFallbackResult;
      try {
        result = await requestAiTextWithFallback(settings.attempts, {
          ...requestOptions,
          messages: buildMessages(compactDiffForAi(rawDiff)),
        });
      } catch (error) {
        throwIfCancelled();
        // 模型上下文比默认预算还小（如 4k 模型）：更激进地压缩后重试一次
        if (!isContextOverflowError(error)) throw error;
        result = await requestAiTextWithFallback(settings.attempts, {
          ...requestOptions,
          messages: buildMessages(compactDiffForAi(rawDiff, {
            totalBudget: AI_DIFF_FALLBACK_TOTAL_BUDGET,
            perFileBudget: AI_DIFF_FALLBACK_PER_FILE_BUDGET,
          })),
        });
      }
      throwIfCancelled();
      return result;
    } catch (error) {
      // 统一成稳定错误码，调用方不必区分各渠道抛出的 AbortError 形态
      throwIfCancelled();
      throw error;
    } finally {
      if (aiCommitControllers.get(projectId) === controller) {
        aiCommitControllers.delete(projectId);
      }
      delete aiCommitGenerating.value[projectId];
    }
  }

  function isAiCommitMessageGenerating(projectId: string): boolean {
    return aiCommitGenerating.value[projectId] === true;
  }

  /** 取消某项目正在进行的 AI 生成；没有在跑时是空操作 */
  function cancelAiCommitMessage(projectId: string): void {
    aiCommitControllers.get(projectId)?.abort();
  }

  async function discardUntracked(projectId: string, path: string, files: string[]): Promise<void> {
    await withOperationLoading(projectId, 'discardUntracked', async () => {
      await api.gitDiscardUntracked(path, files);
      await refreshAfterMutation(projectId, path);
    });
  }

  /** 清掉某项目的 diff 选中态（delete 键，不留空对象长期占位） */
  function clearDiff(projectId: string): void {
    clearDiffSelection(diffSelections.value, diffSelectionOrder, projectId);
  }

  /**
   * 裁掉已删除项目的全部缓存。
   *
   * 这些 Record 今天在项目删除后会永久驻留（history/diff 可能很大）。
   * 由 stores/project.ts 的 removeProject 调用，批量删除也走那里，一处即全覆盖。
   */
  function cleanupRemovedProjects(activeProjectIds: string[]): void {
    const alive = new Set(activeProjectIds);
    const prune = (record: Record<string, unknown>) => {
      for (const projectId of Object.keys(record)) {
        if (!alive.has(projectId)) delete record[projectId];
      }
    };

    prune(listOverviews.value);
    for (const id of repoPaths.keys()) {
      if (alive.has(id)) continue;
      repoPaths.delete(id);
      listTasks.delete(id);
      statusRequests.delete(id);
      summaryRequests.delete(id);
    }
    prune(isGitRepo.value);
    prune(summary.value);
    prune(status.value);
    prune(history.value);
    prune(fileHistory.value);
    prune(branches.value);
    prune(commitDetails.value);
    prune(commitFiles.value);
    prune(selectedCommitHash.value);
    prune(subTab.value);
    prune(commitMessage.value);
    prune(repoCheckedAt.value);
    prune(repoCheckFailures.value);
    prune(summaryStatusLoadedAt.value);
    prune(historyLoadedAt.value);
    prune(aiCommitGenerating.value);
    prune(autoFetchAt.value);
    prune(autoFetching.value);
    prune(autoFetchFailures.value);
    pruneDiffSelections(diffSelections.value, diffSelectionOrder, activeProjectIds);

    for (const [projectId, controller] of [...aiCommitControllers.entries()]) {
      if (alive.has(projectId)) continue;
      controller.abort();
      aiCommitControllers.delete(projectId);
    }

    for (const projectId of [...repoRetryTimers.keys()]) {
      if (!alive.has(projectId)) clearRepoRetry(projectId);
    }
    for (const projectId of [...repoRetryCounts.keys()]) {
      if (!alive.has(projectId)) repoRetryCounts.delete(projectId);
    }
  }

  return {
    // State
    isGitRepo,
    repoCheckFailures,
    summary,
    status,
    history,
    fileHistory,
    branches,
    commitDetails,
    diffSelections,
    commitFiles,
    selectedCommitHash,
    subTab,
    commitMessage,
    aiCommitGenerating,
    loading,
    operationLoading,
    activeOperationKind,
    activeOperationProjectId,
    operationCancellable,
    operationCancelling,
    coldStorage,

    // Getters
    getOverview,
    getSummary,
    getStatus,
    getFileHistory,
    getBranches,
    getLocalBranches,
    getRemoteBranches,
    getTotalChanges,
    getSubTab,
    rememberSubTab,
    getCommitFiles,
    getCommitDetail,
    isGitCapabilityKnown,

    // Refresh
    ensureListOverview,
    checkGitRepo,
    initRepo,
    refreshSummary,
    refreshStatus,
    refreshSummaryAndStatus,
    refreshHistory,
    refreshFileHistory,
    refreshRepositoryState,
    ensureSummaryAndStatus,
    ensureHistory,
    ensureFileHistory,
    refreshBranches,
    refreshCommitFiles,
    refreshCommitDetail,
    setColdStorage,

    // Operations
    stageFiles,
    unstageFiles,
    stageAll,
    unstageAll,
    commit,
    commitWithAutoStage,
    amend,
    pull,
    push,
    fetch,
    autoFetch,
    getAutoFetchAt,
    switchBranch,
    createAndSwitchBranch,
    deleteBranch,
    renameBranch,
    mergeBranch,
    mergeContinue,
    mergeAbort,
    rebaseBranch,
    resetTo,
    cherryPick,
    revertCommit,
    listStashes,
    stashSave,
    stashPop,
    stashApply,
    stashDrop,
    listTags,
    createTag,
    deleteTag,
    getDiff,
    getDiffCommit,
    getDiffCommitFile,
    getImageDiff,
    getBinaryDiffMeta,
    applyHunk,
    addIgnorePattern,
    stopTracking,
    revertHunk,
    discardFiles,
    discardUntracked,
    cancelActiveOperation,
    clearDiff,
    getDiffSelection,
    cleanupRemovedProjects,
    generateAiCommitMessage: generateAiCommitMessageV3,
    isAiCommitMessageGenerating,
    cancelAiCommitMessage,
  };
});
