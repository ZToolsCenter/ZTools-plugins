/** Item metadata evaluated by retention expiry and blob-budget planning. */
export type RetentionItem = Readonly<{
  id: string;
  copiedAt: string;
  blobBytes: number;
  pinned: boolean;
  pinboardId?: string;
  blobId?: string;
  blobPath?: string;
}>;

/** Time and physical attachment-budget limits for retention pruning. */
export type RetentionPolicy = Readonly<{
  days: number;
  maxBlobBytes: number;
  now?: Date | string | number;
}>;

/** Result of planning age-based expiry and attachment-budget eviction. */
export type RetentionPrunePlan = Readonly<{
  deletedIds: string[];
  remainingBlobBytes: number;
  overBudget: boolean;
}>;

interface PhysicalBlobGroup {
  items: RetentionItem[];
  bytes: number;
  protected: boolean;
  latestTimestamp: number;
  earliestTimestamp: number;
}

function validatedPolicy(policy: RetentionPolicy): Readonly<{
  cutoff: number;
  maxBlobBytes: number;
}> {
  if (!Number.isFinite(policy.days) || policy.days < 0) {
    throw new RangeError("Retention days must be finite and non-negative");
  }
  if (!Number.isSafeInteger(policy.maxBlobBytes) || policy.maxBlobBytes < 0) {
    throw new RangeError("Blob budget must be a non-negative safe integer");
  }

  const now = policy.now === undefined ? Date.now() : new Date(policy.now).getTime();
  if (!Number.isFinite(now)) {
    throw new RangeError("Retention clock is invalid");
  }
  return {
    cutoff: now - policy.days * 24 * 60 * 60 * 1_000,
    maxBlobBytes: policy.maxBlobBytes,
  };
}

function isProtected(item: RetentionItem): boolean {
  return item.pinned || item.pinboardId !== undefined;
}

function assertValidBlobBytes(item: RetentionItem): void {
  if (!Number.isSafeInteger(item.blobBytes) || item.blobBytes < 0) {
    throw new RangeError(`Retention item ${item.id} has invalid blobBytes`);
  }
}

function itemTimestamp(item: RetentionItem): number {
  const timestamp = Date.parse(item.copiedAt);
  if (!Number.isFinite(timestamp)) {
    throw new RangeError(`Retention item ${item.id} has an invalid copiedAt`);
  }
  assertValidBlobBytes(item);
  return timestamp;
}

function normalizedIdentity(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function mergeBlobGroups(
  target: PhysicalBlobGroup,
  source: PhysicalBlobGroup,
  groups: Set<PhysicalBlobGroup>,
  byBlobId: Map<string, PhysicalBlobGroup>,
  byBlobPath: Map<string, PhysicalBlobGroup>,
): void {
  if (target === source) return;
  target.items.push(...source.items);
  target.bytes = Math.max(target.bytes, source.bytes);
  target.protected = target.protected || source.protected;
  target.latestTimestamp = Math.max(target.latestTimestamp, source.latestTimestamp);
  target.earliestTimestamp = Math.min(target.earliestTimestamp, source.earliestTimestamp);
  groups.delete(source);
  for (const [key, value] of byBlobId) {
    if (value === source) byBlobId.set(key, target);
  }
  for (const [key, value] of byBlobPath) {
    if (value === source) byBlobPath.set(key, target);
  }
}

function collectPhysicalBlobGroups(
  items: readonly RetentionItem[],
  timestamps: ReadonlyMap<string, number>,
): PhysicalBlobGroup[] {
  const groups = new Set<PhysicalBlobGroup>();
  const byBlobId = new Map<string, PhysicalBlobGroup>();
  const byBlobPath = new Map<string, PhysicalBlobGroup>();

  for (const item of items) {
    assertValidBlobBytes(item);
    const blobId = normalizedIdentity(item.blobId);
    const blobPath = normalizedIdentity(item.blobPath);
    if (item.blobBytes === 0 && blobId === undefined && blobPath === undefined) {
      continue;
    }

    const timestamp = timestamps.get(item.id) ?? 0;
    const existingById = blobId === undefined ? undefined : byBlobId.get(blobId);
    const existingByPath = blobPath === undefined ? undefined : byBlobPath.get(blobPath);
    let group = existingById ?? existingByPath;

    if (group === undefined) {
      group = {
        items: [],
        bytes: item.blobBytes,
        protected: isProtected(item),
        latestTimestamp: timestamp,
        earliestTimestamp: timestamp,
      };
      groups.add(group);
    } else if (
      existingById !== undefined &&
      existingByPath !== undefined &&
      existingById !== existingByPath
    ) {
      mergeBlobGroups(existingById, existingByPath, groups, byBlobId, byBlobPath);
      group = existingById;
    }

    group.items.push(item);
    group.bytes = Math.max(group.bytes, item.blobBytes);
    group.protected = group.protected || isProtected(item);
    group.latestTimestamp = Math.max(group.latestTimestamp, timestamp);
    group.earliestTimestamp = Math.min(group.earliestTimestamp, timestamp);
    if (blobId !== undefined) byBlobId.set(blobId, group);
    if (blobPath !== undefined) byBlobPath.set(blobPath, group);
  }

  return [...groups];
}

/** Compute deduplicated physical attachment bytes across the supplied items.
 * @example calculateRetentionBlobBytes([{ id: "a", copiedAt: "2026-07-16T00:00:00Z", blobBytes: 40, pinned: false, blobId: "b1" }])
 */
export function calculateRetentionBlobBytes(items: readonly RetentionItem[]): number {
  const groups = collectPhysicalBlobGroups(items, new Map());
  let total = 0;
  for (const group of groups) {
    total += group.bytes;
  }
  return total;
}

/** Plan age-based expiry and deduplicated attachment-budget evictions without touching plain text for blob budget.
 * @example planRetentionPrune(items, { days: 90, maxBlobBytes: 1024, now: "2026-07-16T00:00:00Z" })
 */
export function planRetentionPrune(
  items: readonly RetentionItem[],
  policy: RetentionPolicy,
): RetentionPrunePlan {
  const { cutoff, maxBlobBytes } = validatedPolicy(policy);
  const timestamps = new Map(
    items.map((item) => [item.id, itemTimestamp(item)] as const),
  );
  const deleted = new Set<string>();
  const deletedIds: string[] = [];
  const remove = (id: string): void => {
    if (!deleted.has(id)) {
      deleted.add(id);
      deletedIds.push(id);
    }
  };

  for (const item of [...items].sort(
    (left, right) => timestamps.get(left.id)! - timestamps.get(right.id)!,
  )) {
    if (!isProtected(item) && timestamps.get(item.id)! < cutoff) {
      remove(item.id);
    }
  }

  const survivingItems = items.filter((item) => !deleted.has(item.id));
  const blobGroups = collectPhysicalBlobGroups(survivingItems, timestamps);
  let remainingBlobBytes = 0;
  for (const group of blobGroups) {
    remainingBlobBytes += group.bytes;
  }

  const budgetCandidates = blobGroups
    .filter((group) => !group.protected && group.bytes > 0)
    .sort(
      (left, right) =>
        left.latestTimestamp - right.latestTimestamp ||
        left.earliestTimestamp - right.earliestTimestamp,
    );

  for (const group of budgetCandidates) {
    if (remainingBlobBytes <= maxBlobBytes) {
      break;
    }
    const orderedItems = [...group.items].sort(
      (left, right) => timestamps.get(left.id)! - timestamps.get(right.id)!,
    );
    for (const item of orderedItems) {
      remove(item.id);
    }
    remainingBlobBytes -= group.bytes;
  }

  return {
    deletedIds,
    remainingBlobBytes,
    overBudget: remainingBlobBytes > maxBlobBytes,
  };
}
