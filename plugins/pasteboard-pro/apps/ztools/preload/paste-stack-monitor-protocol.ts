import {
  isPasteStackChangedEnvelope,
  type PasteStackChangedEnvelope,
} from "./paste-stack-store";

/** Failure or stop reason reported by the macOS global Cmd+V key monitor. */
export type GlobalPasteHookStopReason =
  | "accessibility-required"
  | "python-missing"
  | "quartz-missing"
  | "startup-timeout"
  | "exit"
  | "error";

/** Parsed stdout protocol message emitted by `paste-stack-key-monitor.py`. */
export type MonitorStdoutMessage =
  | Readonly<{ type: "ready" }>
  | Readonly<{ type: "accessibility-required" }>
  | Readonly<{ type: "quartz-missing" }>
  | Readonly<{ type: "paste"; requestId: string; deadlineMs?: number }>
  | Readonly<{ type: "timeout"; requestId: string }>
  | Readonly<{
      type: "ack";
      requestId: string;
      outcome: "consumed" | "passed" | "expired";
    }>;

/** Readiness state exposed by `PasteStackRuntime` for diagnostics and tests. */
export type PasteStackMonitorStatus =
  | Readonly<{ state: "idle" | "starting" | "ready" }>
  | Readonly<{
      state: "unavailable";
      reason: GlobalPasteHookStopReason;
      message: string;
    }>;

/** Primary-to-child envelope carrying a monitor startup/readiness error for one write. */
export type PasteStackMonitorErrorEnvelope = PasteStackChangedEnvelope &
  Readonly<{
    monitorError: string;
    monitorReason?: GlobalPasteHookStopReason;
  }>;

export const DEFAULT_MONITOR_STARTUP_TIMEOUT_MS = 3_000;
export const DEFAULT_PASTE_DEADLINE_SAFETY_MARGIN_MS = 25;
export const DEFAULT_CHILD_ACK_TIMEOUT_MS = 4_000;

/** Typed error surfaced when the global PasteStack key monitor fails readiness. */
export class PasteStackMonitorError extends Error {
  readonly reason: GlobalPasteHookStopReason;

  constructor(reason: GlobalPasteHookStopReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PasteStackMonitorError";
    this.reason = reason;
  }
}

/** Parse one stdout line from `paste-stack-key-monitor.py`.
 * @example parseMonitorStdoutLine("paste:3:1700000000200")
 */
export function parseMonitorStdoutLine(line: string): MonitorStdoutMessage | undefined {
  const trimmed = line.trim();
  if (trimmed === "ready") return { type: "ready" };
  if (trimmed === "accessibility-required") return { type: "accessibility-required" };
  if (trimmed === "quartz-missing") return { type: "quartz-missing" };

  const pasteMatch = /^paste:(\d+)(?::(\d+))?$/u.exec(trimmed);
  if (pasteMatch !== null) {
    const requestId = pasteMatch[1]!;
    const rawDeadline = pasteMatch[2];
    if (rawDeadline === undefined) {
      return { type: "paste", requestId };
    }
    const deadlineMs = Number(rawDeadline);
    return Number.isSafeInteger(deadlineMs)
      ? { type: "paste", requestId, deadlineMs }
      : { type: "paste", requestId };
  }

  const timeoutMatch = /^timeout:(\d+)$/u.exec(trimmed);
  if (timeoutMatch !== null) {
    return { type: "timeout", requestId: timeoutMatch[1]! };
  }

  const ackMatch = /^ack:(\d+):(consumed|passed|expired)$/u.exec(trimmed);
  if (ackMatch !== null) {
    return {
      type: "ack",
      requestId: ackMatch[1]!,
      outcome: ackMatch[2] as "consumed" | "passed" | "expired",
    };
  }

  return undefined;
}

/** Return whether a paste request's deadline has elapsed or falls within the safety margin.
 * @example isPasteRequestExpired(Date.now() + 10, Date.now(), 25)
 */
export function isPasteRequestExpired(
  deadlineMs: number | undefined,
  nowMs: number = Date.now(),
  safetyMarginMs: number = DEFAULT_PASTE_DEADLINE_SAFETY_MARGIN_MS,
): boolean {
  if (deadlineMs === undefined) return false;
  return !Number.isFinite(deadlineMs) || nowMs >= deadlineMs - safetyMarginMs;
}

/** Return whether a failure reason requires user/environment remediation rather than auto-retry.
 * @example isPermanentMonitorFailure("accessibility-required")
 */
export function isPermanentMonitorFailure(reason: GlobalPasteHookStopReason): boolean {
  return (
    reason === "accessibility-required" ||
    reason === "python-missing" ||
    reason === "quartz-missing"
  );
}

/** Classify monitor spawn/exit signals into a specific actionable failure reason.
 * @example classifyMonitorFailure({ spawnErrorCode: "ENOENT" })
 */
export function classifyMonitorFailure(input: Readonly<{
  stopReason?: GlobalPasteHookStopReason | undefined;
  spawnErrorCode?: string | undefined;
  stderr?: string | undefined;
  exitCode?: number | null | undefined;
}>): GlobalPasteHookStopReason {
  const { stopReason, spawnErrorCode, stderr, exitCode } = input;
  if (
    stopReason === "accessibility-required" ||
    stopReason === "python-missing" ||
    stopReason === "quartz-missing" ||
    stopReason === "startup-timeout"
  ) {
    return stopReason;
  }
  if (spawnErrorCode === "ENOENT" || spawnErrorCode === "EACCES") {
    return "python-missing";
  }
  if (
    stderr !== undefined &&
    (/No module named ['"]?(?:Quartz|objc|CoreFoundation|PyObjC)/iu.test(stderr) ||
      /PyObjC/iu.test(stderr))
  ) {
    return "quartz-missing";
  }
  if (exitCode === 3) {
    return "quartz-missing";
  }
  if (spawnErrorCode !== undefined) {
    return "error";
  }
  return stopReason ?? "exit";
}

/** Format a user-facing Chinese diagnostic message for a monitor failure reason.
 * @example formatMonitorFailureMessage("accessibility-required")
 */
export function formatMonitorFailureMessage(
  reason: GlobalPasteHookStopReason,
  detail?: string,
): string {
  switch (reason) {
    case "accessibility-required":
      return "需要授予辅助功能权限才能启用全局粘贴队列（请前往系统设置 → 隐私与安全性 → 辅助功能允许 ZTools）";
    case "python-missing":
      return "未找到可用的 Python 3 运行时，无法启动全局粘贴队列监听";
    case "quartz-missing":
      return "缺少 macOS Quartz (PyObjC) 运行时，无法启动全局粘贴队列监听";
    case "startup-timeout":
      return "全局粘贴队列监听启动超时，请检查系统辅助功能权限后重试";
    case "exit":
    case "error": {
      const suffix = detail?.trim();
      return suffix ? `全局粘贴队列监听启动失败：${suffix}` : "全局粘贴队列监听启动失败，请稍后重试";
    }
  }
}

/** Build a `PasteStackMonitorError` with standardized messaging for a reason.
 * @example createPasteStackMonitorError("quartz-missing")
 */
export function createPasteStackMonitorError(
  reason: GlobalPasteHookStopReason,
  detail?: string,
  options?: ErrorOptions,
): PasteStackMonitorError {
  return new PasteStackMonitorError(
    reason,
    formatMonitorFailureMessage(reason, detail),
    options,
  );
}

/** Convert an unknown thrown value into an `Error` with a fallback message.
 * @example toPasteStackError(caught, "全局粘贴队列操作失败")
 */
export function toPasteStackError(
  error: unknown,
  fallback = "全局粘贴队列操作失败",
): Error {
  if (error instanceof Error) return error;
  const text = typeof error === "string" && error.trim().length > 0 ? error.trim() : fallback;
  return new Error(text);
}

/** Normalize an unknown monitor error into a typed `PasteStackMonitorError`.
 * @example normalizeMonitorError(error)
 */
export function normalizeMonitorError(error: unknown): PasteStackMonitorError {
  return error instanceof PasteStackMonitorError
    ? error
    : createPasteStackMonitorError("error", toPasteStackError(error).message, { cause: error });
}

/** Identify a primary-to-child stack envelope reporting monitor startup failure.
 * @example if (isPasteStackMonitorErrorEnvelope(detail)) reject(detail.monitorError)
 */
export function isPasteStackMonitorErrorEnvelope(
  value: unknown,
): value is PasteStackMonitorErrorEnvelope {
  return (
    isPasteStackChangedEnvelope(value) &&
    typeof (value as Record<string, unknown>).monitorError === "string" &&
    ((value as Record<string, unknown>).monitorError as string).length > 0
  );
}
