import type { PasteStackState } from "@pasteboard-pro/core";

import { isPasteStackChangedEnvelope } from "./paste-stack-store";
import {
  DEFAULT_CHILD_ACK_TIMEOUT_MS,
  createPasteStackMonitorError,
  isPasteStackMonitorErrorEnvelope,
  type GlobalPasteHookStopReason,
} from "./paste-stack-monitor-protocol";

/** Outcome returned when a child shelf awaits primary readiness ACK for a stack write. */
export type PasteStackPrimaryAck =
  | Readonly<{ status: "ready"; state: PasteStackState }>
  | Readonly<{ status: "error"; reason: GlobalPasteHookStopReason; message: string }>
  | Readonly<{ status: "cancelled" }>;

/** Per-window PasteStack write sequencer and child-to-primary readiness ACK tracker. */
export type PasteStackWindowSync = Readonly<{
  senderId: string;
  nextWriteSeq(): number;
  getLatestWriteSeq(): number;
  waitForPrimaryAck(
    writeSeq: number,
    options?: Readonly<{ timeoutMs?: number; shouldContinue?: () => boolean }>,
  ): Promise<PasteStackPrimaryAck>;
  consumePrimaryEnvelope(detail: unknown): boolean;
  cancelPendingAcks(): void;
}>;

type PendingAckWaiter = Readonly<{
  settle(result: PasteStackPrimaryAck): void;
  timer: ReturnType<typeof globalThis.setTimeout>;
}>;

/** Share a window's write counter and primary ACK waiters between bridge and IPC listeners.
 * @example const sync = createPasteStackSync(); const seq = sync.nextWriteSeq()
 */
export function createPasteStackSync(): PasteStackWindowSync {
  const senderId = crypto.randomUUID();
  let latestWriteSeq = 0;
  const pendingAcks = new Map<number, PendingAckWaiter>();

  function cancelPendingAcks(): void {
    for (const [writeSeq, waiter] of pendingAcks) {
      pendingAcks.delete(writeSeq);
      globalThis.clearTimeout(waiter.timer);
      waiter.settle({ status: "cancelled" });
    }
  }

  return {
    senderId,
    nextWriteSeq() {
      cancelPendingAcks();
      latestWriteSeq += 1;
      return latestWriteSeq;
    },
    getLatestWriteSeq: () => latestWriteSeq,
    waitForPrimaryAck(writeSeq, options) {
      if (options?.shouldContinue?.() === false || writeSeq !== latestWriteSeq) {
        return Promise.resolve({ status: "cancelled" });
      }
      const timeoutMs = options?.timeoutMs ?? DEFAULT_CHILD_ACK_TIMEOUT_MS;
      return new Promise<PasteStackPrimaryAck>((resolve) => {
        let settled = false;
        function settle(result: PasteStackPrimaryAck): void {
          if (settled) return;
          settled = true;
          pendingAcks.delete(writeSeq);
          globalThis.clearTimeout(timer);
          resolve(result);
        }

        const timer = globalThis.setTimeout(() => {
          settle(
            options?.shouldContinue?.() === false
              ? { status: "cancelled" }
              : {
                  status: "error",
                  reason: "startup-timeout",
                  message: createPasteStackMonitorError("startup-timeout").message,
                },
          );
        }, timeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        pendingAcks.set(writeSeq, { settle, timer });
      });
    },
    consumePrimaryEnvelope(detail) {
      if (!isPasteStackChangedEnvelope(detail)) return false;
      if (detail.senderId !== senderId) return false;

      const waiter = pendingAcks.get(detail.writeSeq);
      if (isPasteStackMonitorErrorEnvelope(detail)) {
        if (waiter !== undefined) {
          waiter.settle({
            status: "error",
            reason: detail.monitorReason ?? "error",
            message: detail.monitorError,
          });
        }
        // Never forward a monitor-error envelope as a normal state update to the renderer.
        return true;
      }

      if (waiter === undefined) return false;
      waiter.settle({ status: "ready", state: detail.state });
      return true;
    },
    cancelPendingAcks,
  };
}
