import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import readline from "node:readline";

import {
  DEFAULT_MONITOR_STARTUP_TIMEOUT_MS,
  DEFAULT_PASTE_DEADLINE_SAFETY_MARGIN_MS,
  PasteStackMonitorError,
  classifyMonitorFailure,
  createPasteStackMonitorError,
  isPasteRequestExpired,
  isPermanentMonitorFailure,
  parseMonitorStdoutLine,
  toPasteStackError,
  type GlobalPasteHookStopReason,
} from "./paste-stack-monitor-protocol";

/** Per-trigger timing metadata passed from the key monitor hook into PasteStackRuntime. */
export type GlobalPasteRequestContext = Readonly<{
  requestId?: string;
  deadlineMs?: number;
  isExpired?: () => boolean;
}>;

/** Optional hook callbacks used to pre-check queue availability and report paste errors. */
export type GlobalPasteHookStartOptions = Readonly<{
  canConsume?: () => boolean;
  onPasteError?: (error: Error, requestId?: string) => void;
}>;

/** Platform abstraction for intercepting global Cmd+V triggers while a queue is active. */
export type GlobalPasteHook = Readonly<{
  start(
    callback: (context?: GlobalPasteRequestContext) => boolean,
    onStopped: (reason: GlobalPasteHookStopReason, detail?: string) => void,
    options?: GlobalPasteHookStartOptions,
  ): void | Promise<void>;
  stop(): void;
  isReady?(): boolean;
  hasPendingSimulatedPastes?(): boolean;
}>;

/** Configuration options for the macOS Python/Quartz global paste hook. */
export type CreateZToolsGlobalPasteHookOptions = Readonly<{
  simulatePaste(): unknown;
  pythonPath?: string;
  scriptPath?: string;
  platform?: NodeJS.Platform;
  startupTimeoutMs?: number;
  deadlineSafetyMarginMs?: number;
  simulatePasteDelayMs?: number;
  now?: () => number;
  spawnProcess?: typeof spawn;
}>;

const MAX_TIMED_OUT_IDS = 128;
const MAX_STDERR_CHARS = 2_048;
const DISCONNECTED_PASTE_MESSAGE = "全局粘贴队列监听连接已断开，已恢复队列项";
const SIMULATE_PASTE_FAILED_MESSAGE = "系统模拟粘贴失败，请检查辅助功能权限后重试";

function isFailedPasteResult(result: unknown): boolean {
  return (
    result === false ||
    (typeof result === "object" &&
      result !== null &&
      "success" in result &&
      (result as { success?: unknown }).success === false)
  );
}

function rememberTimedOutId(set: Set<string>, requestId: string): void {
  set.add(requestId);
  if (set.size > MAX_TIMED_OUT_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

function createMonitorExitPasteError(
  reason: GlobalPasteHookStopReason,
  detail?: string,
  cause?: unknown,
): Error {
  const errorOptions = cause === undefined ? undefined : { cause };
  if (isPermanentMonitorFailure(reason)) {
    return createPasteStackMonitorError(reason, detail, errorOptions);
  }
  const suffix = detail?.trim();
  const message = suffix
    ? `全局粘贴队列监听意外退出，已恢复队列项：${suffix}`
    : "全局粘贴队列监听意外退出，已恢复队列项";
  return new Error(message, errorOptions);
}

type StartupSettler = Readonly<{
  resolve(): void;
  reject(error: PasteStackMonitorError): void;
}>;

type PendingSimulatedPaste = Readonly<{
  requestId: string;
  timer: ReturnType<typeof globalThis.setTimeout>;
  onPasteError?: (error: Error, requestId?: string) => void;
}>;

type MonitorInstance = {
  readonly process: ChildProcessWithoutNullStreams;
  ready: boolean;
  settled: boolean;
  intentionallyStopped: boolean;
  stopNotified: boolean;
  readonly readyPromise: Promise<void>;
  readonly settleStartup: StartupSettler;
  startupTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  readonly pendingSimulatedPastes: Set<PendingSimulatedPaste>;
  clearStartupTimer(): void;
  clearSimulateTimers(): void;
  drainPendingSimulatedPastes(): PendingSimulatedPaste[];
};

/** Create the macOS Python/Quartz global Cmd+V hook with ready handshake and deadline ACK protocol.
 * @example const hook = createZToolsGlobalPasteHook({ simulatePaste: () => ztools.simulateKeyboardTap?.("v", "meta") })
 */
export function createZToolsGlobalPasteHook(
  options: CreateZToolsGlobalPasteHookOptions,
): GlobalPasteHook | undefined {
  if ((options.platform ?? process.platform) !== "darwin") return undefined;

  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_MONITOR_STARTUP_TIMEOUT_MS;
  const deadlineSafetyMarginMs =
    options.deadlineSafetyMarginMs ?? DEFAULT_PASTE_DEADLINE_SAFETY_MARGIN_MS;
  const simulatePasteDelayMs = options.simulatePasteDelayMs ?? 20;
  const now = options.now ?? Date.now;
  const spawnProcess = options.spawnProcess ?? spawn;

  let current: MonitorInstance | undefined;

  function createMonitorInstance(monitor: ChildProcessWithoutNullStreams): MonitorInstance {
    let resolveStartup!: () => void;
    let rejectStartup!: (error: PasteStackMonitorError) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveStartup = resolve;
      rejectStartup = reject;
    });

    const instance: MonitorInstance = {
      process: monitor,
      ready: false,
      settled: false,
      intentionallyStopped: false,
      stopNotified: false,
      readyPromise,
      startupTimer: undefined,
      pendingSimulatedPastes: new Set(),
      clearStartupTimer() {
        if (instance.startupTimer !== undefined) {
          globalThis.clearTimeout(instance.startupTimer);
          instance.startupTimer = undefined;
        }
      },
      clearSimulateTimers() {
        instance.drainPendingSimulatedPastes();
      },
      drainPendingSimulatedPastes() {
        const dropped = [...instance.pendingSimulatedPastes];
        for (const pending of dropped) globalThis.clearTimeout(pending.timer);
        instance.pendingSimulatedPastes.clear();
        return dropped;
      },
      settleStartup: {
        resolve() {
          if (instance.settled) return;
          instance.settled = true;
          instance.clearStartupTimer();
          resolveStartup();
        },
        reject(error) {
          if (instance.settled) return;
          instance.settled = true;
          instance.clearStartupTimer();
          rejectStartup(error);
        },
      },
    };
    return instance;
  }

  return {
    isReady: () => current?.ready === true,
    hasPendingSimulatedPastes: () => (current?.pendingSimulatedPastes.size ?? 0) > 0,
    start(callback, onStopped, startOptions) {
      if (current !== undefined) {
        if (current.ready) return Promise.resolve();
        return current.readyPromise;
      }

      const monitor = spawnProcess(
        options.pythonPath ?? "/usr/bin/python3",
        [options.scriptPath ?? path.join(__dirname, "paste-stack-key-monitor.py")],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      const instance = createMonitorInstance(monitor);
      current = instance;

      let stopReason: GlobalPasteHookStopReason | undefined;
      let spawnErrorCode: string | undefined;
      let spawnErrorMessage: string | undefined;
      let stderrText = "";
      const timedOutIds = new Set<string>();
      const pendingConsume = new Map<string, Readonly<{ deadlineMs?: number }>>();

      instance.startupTimer = globalThis.setTimeout(() => {
        if (instance.settled) return;
        stopReason = "startup-timeout";
        instance.intentionallyStopped = true;
        instance.ready = false;
        instance.clearSimulateTimers();
        if (current === instance) current = undefined;
        monitor.kill();
        instance.settleStartup.reject(createPasteStackMonitorError("startup-timeout"));
      }, startupTimeoutMs);
      (instance.startupTimer as unknown as { unref?: () => void }).unref?.();

      function writeMonitorCommand(command: string): boolean {
        if (monitor.stdin.destroyed || monitor.stdin.writableEnded) return false;
        try {
          monitor.stdin.write(command);
          return true;
        } catch {
          return false;
        }
      }

      function failPendingSimulatedPastes(
        reason: GlobalPasteHookStopReason,
        detail?: string,
        cause?: unknown,
      ): void {
        const dropped = instance.drainPendingSimulatedPastes();
        if (dropped.length === 0) return;
        const pasteError = createMonitorExitPasteError(reason, detail, cause);
        for (const pending of dropped) {
          pending.onPasteError?.(pasteError, pending.requestId);
        }
      }

      const lines = readline.createInterface({ input: monitor.stdout });

      function rejectStartupFailure(
        reason: GlobalPasteHookStopReason,
        detail?: string,
        cause?: unknown,
      ): void {
        instance.clearSimulateTimers();
        instance.ready = false;
        if (current === instance) current = undefined;
        instance.settleStartup.reject(
          createPasteStackMonitorError(reason, detail, cause === undefined ? undefined : { cause }),
        );
      }

      function handleUnexpectedDisconnect(
        reason: GlobalPasteHookStopReason,
        detail?: string,
        cause?: unknown,
      ): void {
        const wasCurrent = current === instance;
        if (wasCurrent) current = undefined;
        instance.ready = false;
        lines.close();
        pendingConsume.clear();
        if (!wasCurrent || instance.intentionallyStopped || instance.stopNotified) {
          instance.clearSimulateTimers();
          return;
        }
        instance.stopNotified = true;
        try {
          failPendingSimulatedPastes(reason, detail, cause);
        } finally {
          onStopped(reason, detail);
        }
      }

      monitor.stderr.on("data", (chunk: Buffer | string) => {
        if (stderrText.length >= MAX_STDERR_CHARS) return;
        stderrText += String(chunk).slice(0, MAX_STDERR_CHARS - stderrText.length);
      });
      monitor.stdin.on("error", (error: NodeJS.ErrnoException) => {
        if (
          instance.settled &&
          current === instance &&
          !instance.intentionallyStopped &&
          instance.pendingSimulatedPastes.size > 0
        ) {
          failPendingSimulatedPastes("error", error.message, error);
        }
      });
      monitor.on("error", (error: NodeJS.ErrnoException) => {
        spawnErrorCode = error.code;
        spawnErrorMessage = error.message;
        const reason = classifyMonitorFailure({ stopReason, spawnErrorCode, stderr: stderrText });
        stopReason = reason;
        if (!instance.settled) {
          rejectStartupFailure(reason, spawnErrorMessage, error);
          return;
        }
        const shouldKill =
          current === instance && !instance.intentionallyStopped && !instance.stopNotified;
        handleUnexpectedDisconnect(reason, spawnErrorMessage, error);
        if (shouldKill) {
          try {
            monitor.kill();
          } catch {
            // Process may already have exited before cleanup.
          }
        }
      });

      function scheduleSimulatedPaste(requestId: string): void {
        const timer = globalThis.setTimeout(() => {
          instance.pendingSimulatedPastes.delete(pending);
          Promise.resolve()
            .then(() => options.simulatePaste())
            .then((result) => {
              if (isFailedPasteResult(result)) throw new Error(SIMULATE_PASTE_FAILED_MESSAGE);
            })
            .catch((error: unknown) => {
              writeMonitorCommand("cancel-allow-next\n");
              startOptions?.onPasteError?.(
                toPasteStackError(error, SIMULATE_PASTE_FAILED_MESSAGE),
                requestId,
              );
            });
        }, simulatePasteDelayMs);
        const pending: PendingSimulatedPaste = {
          requestId,
          timer,
          ...(startOptions?.onPasteError === undefined
            ? {}
            : { onPasteError: startOptions.onPasteError }),
        };
        instance.pendingSimulatedPastes.add(pending);
      }

      function allowNextAndSchedule(requestId: string): void {
        if (!writeMonitorCommand("allow-next\n")) {
          startOptions?.onPasteError?.(new Error(DISCONNECTED_PASTE_MESSAGE), requestId);
          return;
        }
        scheduleSimulatedPaste(requestId);
      }

      function commitConsumedPaste(requestId: string, deadlineMs: number | undefined): void {
        if (timedOutIds.has(requestId)) return;
        let consumed = false;
        try {
          consumed = callback({
            requestId,
            ...(deadlineMs === undefined ? {} : { deadlineMs }),
            isExpired: () => timedOutIds.has(requestId),
          });
        } catch (error) {
          startOptions?.onPasteError?.(toPasteStackError(error, "准备粘贴队列内容失败"), requestId);
          return;
        }
        if (!consumed) {
          if (!timedOutIds.has(requestId)) {
            startOptions?.onPasteError?.(
              new Error("粘贴队列内容未能写入剪贴板，已取消本次队列粘贴"),
              requestId,
            );
          }
          return;
        }
        allowNextAndSchedule(requestId);
      }

      lines.on("line", (line) => {
        if (current !== instance) return;
        const message = parseMonitorStdoutLine(line);
        if (message === undefined) return;

        if (message.type === "ready") {
          instance.ready = true;
          instance.settleStartup.resolve();
          return;
        }
        if (message.type === "accessibility-required" || message.type === "quartz-missing") {
          stopReason = message.type;
          if (!instance.settled) {
            instance.intentionallyStopped = true;
            instance.ready = false;
            if (current === instance) current = undefined;
            instance.settleStartup.reject(createPasteStackMonitorError(message.type));
          }
          return;
        }
        if (message.type === "timeout") {
          pendingConsume.delete(message.requestId);
          rememberTimedOutId(timedOutIds, message.requestId);
          return;
        }
        if (message.type === "ack") {
          const pending = pendingConsume.get(message.requestId);
          pendingConsume.delete(message.requestId);
          if (message.outcome !== "consumed" || pending === undefined) return;
          commitConsumedPaste(message.requestId, pending.deadlineMs);
          return;
        }

        const { requestId, deadlineMs } = message;
        const isExpired = () =>
          timedOutIds.has(requestId) ||
          isPasteRequestExpired(deadlineMs, now(), deadlineSafetyMarginMs);
        if (isExpired()) {
          writeMonitorCommand(`pass:${requestId}\n`);
          return;
        }
        if (deadlineMs !== undefined) {
          let consumable = true;
          if (startOptions?.canConsume !== undefined) {
            try {
              consumable = startOptions.canConsume();
            } catch (error) {
              consumable = false;
              startOptions.onPasteError?.(
                toPasteStackError(error, "检查粘贴队列状态失败"),
                requestId,
              );
            }
          }
          if (!consumable) {
            writeMonitorCommand(`pass:${requestId}\n`);
            return;
          }
          pendingConsume.set(requestId, { deadlineMs });
          writeMonitorCommand(`consume:${requestId}\n`);
          return;
        }

        let consumed = false;
        try {
          consumed = callback({ requestId, isExpired });
        } catch (error) {
          consumed = false;
          startOptions?.onPasteError?.(toPasteStackError(error, "准备粘贴队列内容失败"), requestId);
        }
        if (!writeMonitorCommand(`${consumed ? "consume" : "pass"}:${requestId}\n`)) {
          if (consumed) {
            startOptions?.onPasteError?.(new Error(DISCONNECTED_PASTE_MESSAGE), requestId);
          }
          return;
        }
        if (consumed) allowNextAndSchedule(requestId);
      });

      monitor.once("close", (exitCode) => {
        instance.clearStartupTimer();
        lines.close();
        pendingConsume.clear();
        const reason = classifyMonitorFailure({ stopReason, spawnErrorCode, stderr: stderrText, exitCode });
        const detail = spawnErrorMessage ?? (stderrText.trim() || undefined);
        if (!instance.settled) {
          rejectStartupFailure(reason, detail);
          return;
        }
        handleUnexpectedDisconnect(reason, detail);
      });

      return instance.readyPromise;
    },
    stop() {
      const instance = current;
      if (instance === undefined) return;
      current = undefined;
      instance.intentionallyStopped = true;
      instance.ready = false;
      instance.clearStartupTimer();
      instance.clearSimulateTimers();
      instance.settleStartup.reject(createPasteStackMonitorError("exit", "监听已停止"));
      instance.process.kill();
    },
  };
}
