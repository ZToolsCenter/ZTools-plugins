import type { HybridClock } from "@pasteboard-pro/core";

function higherClock(
  left: HybridClock | undefined,
  right: HybridClock | undefined,
): HybridClock | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  if (left.wallMs !== right.wallMs) {
    return left.wallMs > right.wallMs ? left : right;
  }
  if (left.counter !== right.counter) {
    return left.counter > right.counter ? left : right;
  }
  return left.deviceId >= right.deviceId ? left : right;
}

/**
 * Advances a field HLC monotonically above an existing clock value so local
 * edits always outrank a previously synced fast-clock peer.
 *
 * @example
 * const clock = nextFieldClock(item.fieldClocks.title, Date.now(), "device-a");
 */
export function nextFieldClock(
  existing: HybridClock | undefined,
  nowMs: number,
  deviceId: string,
): HybridClock {
  if (existing === undefined || nowMs > existing.wallMs) {
    return { wallMs: nowMs, counter: 0, deviceId };
  }
  return {
    wallMs: existing.wallMs,
    counter: existing.counter + 1,
    deviceId,
  };
}

/**
 * Advances a field HLC monotonically above every baseline clock in `baselines`.
 *
 * @example
 * const kindClock = nextFieldClockAbove(
 *   [item.fieldClocks.kind, item.fieldClocks.payload],
 *   Date.now(),
 *   "device-a",
 * );
 */
export function nextFieldClockAbove(
  baselines: readonly (HybridClock | undefined)[],
  nowMs: number,
  deviceId: string,
): HybridClock {
  let highest: HybridClock | undefined;
  for (const candidate of baselines) {
    highest = higherClock(highest, candidate);
  }
  return nextFieldClock(highest, nowMs, deviceId);
}

/**
 * Advances an ISO `updatedAt` timestamp monotonically without moving backward
 * when an existing record carries a future remote timestamp.
 *
 * @example
 * const updatedAt = nextUpdatedAt(item.updatedAt, Date.now(), payloadClock.wallMs);
 */
export function nextUpdatedAt(
  existingIso: string,
  nowMs: number,
  ...minimumWallMs: number[]
): string {
  const existingMs = Date.parse(existingIso);
  const floorMs = Number.isFinite(existingMs) ? Math.max(nowMs, existingMs) : nowMs;
  const effectiveMs = Math.max(floorMs, ...minimumWallMs);
  return new Date(effectiveMs).toISOString();
}
