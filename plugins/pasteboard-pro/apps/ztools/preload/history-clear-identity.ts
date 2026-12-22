import { createHash } from "node:crypto";
import type { HostCursor } from "./clipboard-store-types";

export const MAX_HISTORY_CLEAR_IDENTITIES = 100_000;

/** Exact source identity, never a time-range exclusion or a content fingerprint. */
export function historyClearIdentity(cursor: HostCursor): string {
  // JSON preserves unpaired UTF-16 surrogates as escapes, avoiding the collisions
  // that encoding a raw ID as UTF-8 replacement characters would introduce.
  return createHash("sha256")
    .update(JSON.stringify([cursor.id, cursor.timestamp]), "utf8")
    .digest("hex");
}

/** Membership over the validated, sorted snapshot without a second large Set. */
export function hasHistoryClearIdentity(
  identities: readonly string[],
  cursor: HostCursor,
): boolean {
  const identity = historyClearIdentity(cursor);
  let low = 0;
  let high = identities.length - 1;
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const value = identities[middle];
    if (value === undefined) return false;
    if (value === identity) return true;
    if (value < identity) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

/**
 * Merge two sorted, unique clear-identity snapshots in linear time.
 *
 * @example
 * mergeHistoryClearIdentities(["00.."], ["ff.."])
 */
export function mergeHistoryClearIdentities(
  left: readonly string[],
  right: readonly string[],
): string[] {
  const result: string[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length || rightIndex < right.length) {
    const leftValue = left[leftIndex];
    const rightValue = right[rightIndex];
    if (leftValue === undefined) {
      result.push(rightValue!);
      rightIndex += 1;
    } else if (rightValue === undefined) {
      result.push(leftValue);
      leftIndex += 1;
    } else if (leftValue < rightValue) {
      result.push(leftValue);
      leftIndex += 1;
    } else if (rightValue < leftValue) {
      result.push(rightValue);
      rightIndex += 1;
    } else {
      result.push(leftValue);
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  return result;
}

/**
 * Merge multiple sorted, unique clear-identity slices into one sorted unique array.
 *
 * @example
 * mergeHistoryClearIdentityLists([shardA, shardB, primary])
 */
export function mergeHistoryClearIdentityLists(
  lists: readonly (readonly string[])[],
): string[] {
  if (lists.length === 0) return [];
  if (lists.length === 1) return [...lists[0]!];
  let current: readonly string[][] = lists.map((list) => [...list]);
  while (current.length > 1) {
    const next: string[][] = [];
    for (let index = 0; index < current.length; index += 2) {
      const left = current[index]!;
      const right = current[index + 1];
      next.push(right === undefined ? [...left] : mergeHistoryClearIdentities(left, right));
    }
    current = next;
  }
  return [...current[0]!];
}
