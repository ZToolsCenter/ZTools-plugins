/**
 * Git 远程更新的后台检查调度器。
 *
 * 目的：不用手动点「获取」，也能知道线上有没有新提交。
 * 约束：低频、每轮只检查一个仓库、窗口不可见时跳过、上一轮没结束不叠加——
 * 避免多项目同时打一片网络请求，或在离线状态下反复重试拖慢界面。
 */

export interface GitAutoFetchTarget {
  projectId: string;
  path: string;
}

type TimerHandle = ReturnType<typeof setInterval>;

export interface GitAutoFetchTimerApi {
  setInterval: (handler: () => void, timeout: number) => TimerHandle;
  clearInterval: (handle: TimerHandle) => void;
}

export interface GitAutoFetchSchedulerOptions {
  /** 两轮检查的间隔，默认 5 分钟 */
  intervalMs?: number;
  timers?: GitAutoFetchTimerApi;
  /** 窗口不可见（最小化 / 后台标签）时跳过这一轮 */
  isVisible?: () => boolean;
  /** 每轮开始前决定要检查哪个仓库；返回 null 表示本轮什么都不做 */
  resolveTarget: () => GitAutoFetchTarget | null;
  onTick: (target: GitAutoFetchTarget) => unknown;
}

export interface GitAutoFetchScheduler {
  readonly intervalMs: number;
  /** 开始定时（幂等） */
  start: () => void;
  /** 停止定时，正在进行的请求不受影响 */
  stop: () => void;
  /** 立即检查一次（打开 / 切换项目、窗口重新可见时用） */
  nudge: () => void;
  /** 是否有一轮检查正在进行 */
  isRunning: () => boolean;
}

/** 默认 5 分钟：够及时发现线上更新，又不会让仓库频繁走网络 */
export const DEFAULT_AUTO_FETCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * 在一批候选中挑「最久没检查过」的仓库。
 * 用来在列表页轮转检查：一轮只查一个，避免同时对所有项目发起网络请求。
 * 从未检查过的（时间戳 0）优先；时间戳相同按传入顺序取第一个。
 */
export function pickStalestAutoFetchTarget(
  candidates: readonly GitAutoFetchTarget[],
  lastCheckedAt: (projectId: string) => number,
): GitAutoFetchTarget | null {
  let best: GitAutoFetchTarget | null = null;
  let oldest = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const checkedAt = lastCheckedAt(candidate.projectId) || 0;
    if (checkedAt < oldest) {
      oldest = checkedAt;
      best = candidate;
    }
  }
  return best;
}

const defaultTimers: GitAutoFetchTimerApi = {
  setInterval: (handler, timeout) => setInterval(handler, timeout),
  clearInterval: handle => clearInterval(handle),
};

export function createGitAutoFetchScheduler(
  options: GitAutoFetchSchedulerOptions,
): GitAutoFetchScheduler {
  const intervalMs = Math.max(30_000, options.intervalMs ?? DEFAULT_AUTO_FETCH_INTERVAL_MS);
  const timers = options.timers ?? defaultTimers;
  const isVisible = options.isVisible ?? (() => true);

  let handle: TimerHandle | null = null;
  let running = false;

  function run(): void {
    if (running) return;
    if (!isVisible()) return;
    const target = options.resolveTarget();
    if (!target) return;

    running = true;
    void Promise.resolve()
      .then(() => options.onTick(target))
      .catch(() => {
        // 检查失败是常态（离线、无权限、远端已删）：静默跳过，等下一轮
      })
      .finally(() => {
        running = false;
      });
  }

  function start(): void {
    if (handle !== null) return;
    handle = timers.setInterval(run, intervalMs);
  }

  function stop(): void {
    if (handle === null) return;
    timers.clearInterval(handle);
    handle = null;
  }

  return {
    intervalMs,
    start,
    stop,
    nudge: run,
    isRunning: () => running,
  };
}
