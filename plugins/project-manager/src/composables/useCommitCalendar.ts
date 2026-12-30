import { computed, shallowRef } from 'vue';
import { api } from '../api/index.ts';
import { useProjectStore } from '../stores/project.ts';
import {
  buildCommitCalendarDays,
  canGoToNextCalendarMonth,
  groupCommitCalendarItemsByDate,
  isCurrentCalendarMonth,
  resolveCurrentMonthRange,
  resolveMonthRange,
  shiftCalendarMonth,
  type CommitCalendarDay,
  type CommitCalendarItem,
  type MonthRange,
} from '../utils/commitCalendar.ts';
import type { Project } from '../types.ts';

export function useCommitCalendar() {
  const projectStore = useProjectStore();
  const loading = shallowRef(false);
  const loaded = shallowRef(false);
  const items = shallowRef<CommitCalendarItem[]>([]);
  /** 当前查看的月份范围（默认为本月，可切换到历史月） */
  const range = shallowRef<MonthRange>(resolveCurrentMonthRange());

  const groupedItems = computed(() =>
    groupCommitCalendarItemsByDate(items.value, range.value.startDate, range.value.endDate)
  );

  const calendarDays = computed<CommitCalendarDay[]>(() =>
    buildCommitCalendarDays(range.value.year, range.value.month, groupedItems.value)
  );

  const totalCommits = computed(() => items.value.length);

  /** 下月按钮：仅当下一月不晚于「今天所在月」时可点 */
  const canGoNextMonth = computed(() =>
    canGoToNextCalendarMonth(range.value.year, range.value.month)
  );

  const isViewingCurrentMonth = computed(() =>
    isCurrentCalendarMonth(range.value.year, range.value.month)
  );

  /** 跨项目提交加载 */

  // 每个项目是否 Git 仓库在一次会话内基本不变；缓存后切换月份不再重复检查 62 个项目。
  const gitRepoCache = new Map<string, Promise<boolean>>();
  // 已加载过的月份直接复用，来回切换月份无需重新跑 git log。
  const monthCache = new Map<string, CommitCalendarItem[]>();
  let cachedProjectsSignature = '';

  function buildProjectsSignature(): string {
    return projectStore.projects
      .map(project => `${project.id}\0${project.path}\0${project.name}`)
      .join('\n');
  }

  function checkGitRepo(project: Project): Promise<boolean> {
    let pending = gitRepoCache.get(project.path);
    if (!pending) {
      pending = api.gitCheck(project.path).catch(error => {
        gitRepoCache.delete(project.path);
        throw error;
      });
      gitRepoCache.set(project.path, pending);
    }
    return pending;
  }

  async function loadProjectCommits(
    project: Project,
    monthRange: MonthRange,
  ): Promise<CommitCalendarItem[]> {
    try {
      const isGitRepo = await checkGitRepo(project);
      if (!isGitRepo) return [];
      const result = await api.gitOwnCommits(
        project.path,
        monthRange.startDate,
        monthRange.endDate,
      );
      return result.commits.map(commit => ({
        ...commit,
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
      }));
    } catch {
      // 单个项目无法读取时，其他项目的提交仍可正常显示。
      return [];
    }
  }

  /**
   * 按指定月份拉取数据。不传则刷新当前 range。
   * 注意：不会自动跳回「本月」，便于在历史月点刷新。
   * force 为 true 时跳过缓存重新读取（用户手动点刷新）。
   */
  async function refresh(target?: { year: number; month: number }, force = false): Promise<void> {
    loading.value = true;

    if (target) {
      range.value = resolveMonthRange(target.year, target.month);
    }

    const monthRange = range.value;
    const cacheKey = `${monthRange.startDate}|${monthRange.endDate}`;
    const projectsSignature = buildProjectsSignature();

    try {
      if (projectsSignature !== cachedProjectsSignature) {
        monthCache.clear();
        gitRepoCache.clear();
        cachedProjectsSignature = projectsSignature;
      }
      if (force) {
        monthCache.delete(cacheKey);
        gitRepoCache.clear();
      } else {
        const cached = monthCache.get(cacheKey);
        if (cached) {
          items.value = cached;
          loaded.value = true;
          return;
        }
      }
      const results = await Promise.all(
        projectStore.projects.map(project => loadProjectCommits(project, monthRange)),
      );
      const nextItems = results
        .flat()
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      monthCache.set(cacheKey, nextItems);
      items.value = nextItems;
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  /***********************月份切换*********************/

  async function goPrevMonth(): Promise<void> {
    if (loading.value) return;
    const prev = shiftCalendarMonth(range.value.year, range.value.month, -1);
    await refresh(prev);
  }

  async function goNextMonth(): Promise<void> {
    if (loading.value || !canGoNextMonth.value) return;
    const next = shiftCalendarMonth(range.value.year, range.value.month, 1);
    // 双保险：目标月若已超过当前自然月则忽略
    if (!canGoToNextCalendarMonth(range.value.year, range.value.month)) return;
    await refresh(next);
  }

  /** 一键回到本月 */
  async function goCurrentMonth(): Promise<void> {
    if (loading.value) return;
    if (isViewingCurrentMonth.value) {
      await refresh(undefined, true);
      return;
    }
    const current = resolveCurrentMonthRange();
    await refresh({ year: current.year, month: current.month }, true);
  }

  return {
    loading,
    loaded,
    range,
    items,
    calendarDays,
    totalCommits,
    canGoNextMonth,
    isViewingCurrentMonth,
    refresh,
    goPrevMonth,
    goNextMonth,
    goCurrentMonth,
  };
}
