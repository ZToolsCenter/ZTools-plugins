import {
  needsOrderKeyRebalance,
  ORDER_KEY_REBALANCE_THRESHOLD,
  orderKeyBetween,
  PinboardSchema,
  rebalanceStableOrder,
  type Pinboard,
} from "@pasteboard-pro/core";

import { nextFieldClock, nextUpdatedAt } from "./field-clock-advance";

/** Pair of pre-rebalance and post-rebalance pinboard states for one board. */
export type PinboardRebalanceUpdate = Readonly<{
  previous: Pinboard;
  next: Pinboard;
}>;

/** Planned order key and optional sibling rebalances for creating a pinboard. */
export type PinboardCreatePlan = Readonly<{
  orderKey: string;
  rebalanceUpdates: readonly PinboardRebalanceUpdate[];
}>;

/** Planned order key and optional sibling rebalances for moving a pinboard. */
export type PinboardMovePlan = Readonly<{
  moving: Pinboard;
  nextOrderKey: string;
  rebalanceUpdates: readonly PinboardRebalanceUpdate[];
}>;

/**
 * Validate and normalize a pinboard display name.
 *
 * @example
 * normalizedPinboardName("  Work  ");
 */
export function normalizedPinboardName(value: string): string {
  const name = value.trim();
  if (name.length === 0 || name.length > 80) {
    throw new RangeError("Pinboard name must contain 1 to 80 characters");
  }
  return name;
}

/**
 * Validate and normalize a six-digit hex pinboard color.
 *
 * @example
 * normalizedPinboardColor("#6f61ea");
 */
export function normalizedPinboardColor(value: string): string {
  const color = value.trim();
  if (!/^#[0-9a-f]{6}$/iu.test(color)) {
    throw new TypeError("Pinboard color must be a six-digit hex color");
  }
  return color.toUpperCase();
}

function tryOrderKeyBetween(before?: string, after?: string): string | undefined {
  try {
    const key = orderKeyBetween(before, after);
    return key.length < ORDER_KEY_REBALANCE_THRESHOLD ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Apply a new `orderKey` onto `board` while preserving all unrelated fields
 * and advancing `fieldClocks.orderKey` monotonically.
 *
 * @example
 * applyPinboardOrderKey(board, "a0", Date.now(), "dev-a");
 */
export function applyPinboardOrderKey(
  board: Pinboard,
  orderKey: string,
  timestamp: number,
  deviceId: string,
): Pinboard {
  const orderKeyClock = nextFieldClock(board.fieldClocks.orderKey, timestamp, deviceId);
  return PinboardSchema.parse({
    ...board,
    orderKey,
    updatedAt: nextUpdatedAt(board.updatedAt, timestamp, orderKeyClock.wallMs),
    fieldClocks: {
      ...board.fieldClocks,
      orderKey: orderKeyClock,
    },
  });
}

/**
 * Plan deterministic rebalanced order keys for `boards`.
 *
 * @example
 * planPinboardRebalance(boards, Date.now(), "dev-a");
 */
export function planPinboardRebalance(
  boards: readonly Pinboard[],
  timestamp: number,
  deviceId: string,
): Readonly<{ boards: Pinboard[]; updates: readonly PinboardRebalanceUpdate[] }> {
  const byId = new Map(boards.map((board) => [board.id, board] as const));
  const rebalancedEntries = rebalanceStableOrder(boards);
  const nextBoards: Pinboard[] = [];
  const updates: PinboardRebalanceUpdate[] = [];

  for (const entry of rebalancedEntries) {
    const board = byId.get(entry.id);
    if (board === undefined) continue;
    if (board.orderKey === entry.orderKey) {
      nextBoards.push(board);
      continue;
    }
    const updated = applyPinboardOrderKey(board, entry.orderKey, timestamp, deviceId);
    nextBoards.push(updated);
    updates.push({ previous: board, next: updated });
  }

  return { boards: nextBoards, updates };
}

/**
 * Plan the tail order key (and any needed rebalance) for creating a pinboard.
 *
 * @example
 * planPinboardCreate(boards, Date.now(), "dev-a");
 */
export function planPinboardCreate(
  boards: readonly Pinboard[],
  timestamp: number,
  deviceId: string,
): PinboardCreatePlan {
  const directKey = needsOrderKeyRebalance(boards)
    ? undefined
    : tryOrderKeyBetween(boards.at(-1)?.orderKey, undefined);
  if (directKey !== undefined) {
    return { orderKey: directKey, rebalanceUpdates: [] };
  }
  const plan = planPinboardRebalance(boards, timestamp, deviceId);
  return {
    orderKey: orderKeyBetween(plan.boards.at(-1)?.orderKey, undefined),
    rebalanceUpdates: plan.updates,
  };
}

/**
 * Plan the new order key (and any needed rebalance) for moving `id` between anchors.
 *
 * @example
 * planPinboardMove(boards, "b3", "b1", "b2", Date.now(), "dev-a");
 */
export function planPinboardMove(
  boards: readonly Pinboard[],
  id: string,
  beforeId: string | undefined,
  afterId: string | undefined,
  timestamp: number,
  deviceId: string,
): PinboardMovePlan {
  const moving = boards.find((board) => board.id === id);
  if (moving === undefined) {
    throw new RangeError("Pinboard does not exist");
  }
  const remaining = boards.filter((board) => board.id !== id);
  const before =
    beforeId === undefined ? undefined : remaining.find((board) => board.id === beforeId);
  const after =
    afterId === undefined ? undefined : remaining.find((board) => board.id === afterId);
  if (
    (beforeId !== undefined && before === undefined) ||
    (afterId !== undefined && after === undefined)
  ) {
    throw new RangeError("Pinboard reorder anchor does not exist");
  }
  if (
    before !== undefined &&
    after !== undefined &&
    remaining.indexOf(before) > remaining.indexOf(after)
  ) {
    throw new RangeError("The lower order key must sort before the upper key");
  }

  const lowerKey =
    beforeId === undefined && afterId === undefined
      ? remaining.at(-1)?.orderKey
      : before?.orderKey;
  const upperKey = after?.orderKey;
  let nextOrderKey = needsOrderKeyRebalance(boards)
    ? undefined
    : tryOrderKeyBetween(lowerKey, upperKey);
  let rebalanceUpdates: readonly PinboardRebalanceUpdate[] = [];

  if (nextOrderKey === undefined) {
    const plan = planPinboardRebalance(remaining, timestamp, deviceId);
    rebalanceUpdates = plan.updates;
    const rebalanced = plan.boards;
    const rebalancedBefore =
      beforeId === undefined ? undefined : rebalanced.find((board) => board.id === beforeId);
    const rebalancedAfter =
      afterId === undefined ? undefined : rebalanced.find((board) => board.id === afterId);
    const rebalancedLower =
      beforeId === undefined && afterId === undefined
        ? rebalanced.at(-1)?.orderKey
        : rebalancedBefore?.orderKey;
    const rebalancedUpper = rebalancedAfter?.orderKey;
    nextOrderKey = orderKeyBetween(rebalancedLower, rebalancedUpper);
    if (
      rebalancedBefore !== undefined &&
      rebalanced.some((board) => board.orderKey === nextOrderKey)
    ) {
      const nextNeighbor = rebalanced[rebalanced.indexOf(rebalancedBefore) + 1];
      nextOrderKey = orderKeyBetween(rebalancedBefore.orderKey, nextNeighbor?.orderKey);
    }
  }

  return { moving, nextOrderKey, rebalanceUpdates };
}
