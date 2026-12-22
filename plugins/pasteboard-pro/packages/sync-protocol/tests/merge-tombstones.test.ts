import { describe, expect, it } from "vitest";

import type { HybridClock, PasteItem, Pinboard } from "../../core/src/index";
import { mergeEntity, type Tombstone } from "../src/index";

function clock(
  wallMs: number,
  counter = 0,
  deviceId = "device-a",
): HybridClock {
  return { wallMs, counter, deviceId };
}

function pasteItem(overrides: Partial<PasteItem> = {}): PasteItem {
  return {
    id: "item-1",
    kind: "text",
    sourceApp: { bundleId: "com.example.source", name: "Source" },
    sourceDeviceId: "capture-device",
    copiedAt: "2026-07-15T00:00:00.000Z",
    updatedAt: "2026-07-15T00:00:00.000Z",
    contentFingerprint: "fingerprint-1",
    payload: { revision: "rev-1", text: "original" },
    pinned: false,
    fieldClocks: {},
    ...overrides,
  };
}

function pinboard(overrides: Partial<Pinboard> = {}): Pinboard {
  return {
    id: "pinboard-1",
    name: "Work",
    color: "#3366FF",
    orderKey: "a0",
    createdAt: "2026-07-15T00:00:00.000Z",
    updatedAt: "2026-07-15T00:00:00.000Z",
    fieldClocks: {},
    ...overrides,
  };
}

function tombstone(overrides: Partial<Tombstone> = {}): Tombstone {
  return {
    id: "item-1",
    entityType: "paste_item",
    deleted: true,
    deletedAt: "2026-07-15T01:00:00.000Z",
    sourceDeviceId: "device-a",
    clock: clock(10),
    ...overrides,
  };
}

function expectBothOrdersToThrow<T>(
  merge: (left: T, right: T) => unknown,
  left: T,
  right: T,
): void {
  expect(() => merge(left, right)).toThrow(RangeError);
  expect(() => merge(right, left)).toThrow(RangeError);
}

describe("mergeEntity tombstones", () => {
  it("keeps a newer tombstone over an older live edit", () => {
    const live = pasteItem({ fieldClocks: { title: clock(10) } });
    const deleted = tombstone({ clock: clock(20) });

    expect(mergeEntity(live, deleted)).toEqual(deleted);
  });

  it("keeps a newer explicit live revision over an older tombstone", () => {
    const live = pasteItem({ fieldClocks: { title: clock(20) } });
    const deleted = tombstone({ clock: clock(10) });

    expect(mergeEntity(deleted, live)).toEqual(live);
  });

  it("lets a tombstone win a tie to prevent silent resurrection", () => {
    const live = pasteItem({ fieldClocks: { title: clock(20) } });
    const deleted = tombstone({ clock: clock(20) });

    expect(mergeEntity(live, deleted)).toEqual(deleted);
    expect(mergeEntity(deleted, live)).toEqual(deleted);
  });

  it("picks the newer tombstone and accepts equal semantic tombstones", () => {
    const older = tombstone({
      deletedAt: "2026-07-15T01:00:00.000Z",
      clock: clock(10),
    });
    const newer = tombstone({
      deletedAt: "2026-07-15T02:00:00.000Z",
      clock: clock(20),
    });
    const equalLeft = tombstone({ clock: clock(30) });
    const equalRight = structuredClone(equalLeft);

    expect(mergeEntity(older, newer)).toEqual(newer);
    expect(mergeEntity(newer, older)).toEqual(newer);
    expect(mergeEntity(equalLeft, equalRight)).toEqual(equalLeft);
  });

  it("rejects conflicting tombstone metadata at an equal clock in both orders", () => {
    const base = tombstone({ clock: clock(30, 0, "shared") });
    const conflicts: Tombstone[] = [
      tombstone({
        deletedAt: "2026-07-15T04:00:00.000Z",
        clock: { ...base.clock },
      }),
      tombstone({
        sourceDeviceId: "other-device",
        clock: { ...base.clock },
      }),
      tombstone({
        entityType: "pinboard",
        clock: { ...base.clock },
      }),
    ];

    for (const conflict of conflicts) {
      expectBothOrdersToThrow(mergeEntity, base, conflict);
    }
  });

  it("compares a tombstone against the maximum known or future live clock", () => {
    const live = pasteItem({
      fieldClocks: {
        title: clock(10),
        futureField: clock(30, 0, "future"),
      },
    });
    const deleted = tombstone({ clock: clock(20) });

    expect(mergeEntity(live, deleted)).toEqual(live);
  });

  it("does not let the missing-clock sentinel hide a valid lower live clock", () => {
    const wallMs = Number.MIN_SAFE_INTEGER - 1;
    const live = pasteItem({
      fieldClocks: { title: clock(wallMs, 0, "a") },
    });
    const deleted = tombstone({ clock: clock(wallMs, 0, "z") });

    expect(mergeEntity(live, deleted)).toHaveProperty("deleted", true);
  });

  it("rejects id and entity-type mismatches", () => {
    expect(() =>
      mergeEntity(pasteItem(), tombstone({ id: "item-2" })),
    ).toThrow(RangeError);
    expect(() =>
      mergeEntity(
        pasteItem(),
        tombstone({ entityType: "pinboard" }),
      ),
    ).toThrow(RangeError);
    expect(() =>
      mergeEntity(
        tombstone(),
        tombstone({ entityType: "pinboard" }),
      ),
    ).toThrow(RangeError);
    expect(() =>
      mergeEntity(pasteItem(), pinboard({ id: "item-1" })),
    ).toThrow(RangeError);
  });

  it("does not mutate live entities or tombstones", () => {
    const live = pasteItem({ fieldClocks: { title: clock(10) } });
    const deleted = tombstone({ clock: clock(20) });
    const liveBefore = structuredClone(live);
    const deletedBefore = structuredClone(deleted);

    mergeEntity(live, deleted);

    expect(live).toEqual(liveBefore);
    expect(deleted).toEqual(deletedBefore);
  });

  it("deep-clones a winning tombstone before returning it", () => {
    const live = pasteItem({ fieldClocks: { title: clock(10) } });
    const deleted = tombstone({ clock: clock(20) });
    const merged = mergeEntity(live, deleted) as Tombstone;

    expect(merged).not.toBe(live);
    expect(merged).not.toBe(deleted);
    merged.clock.wallMs = 99;

    expect(deleted.clock.wallMs).toBe(20);
  });

  it("deep-clones a winning live entity before returning it", () => {
    const live = pasteItem({
      sourceApp: { bundleId: "com.example.source", name: "Source" },
      payload: { revision: "rev-1", filePaths: ["/tmp/original"] },
      fieldClocks: { payload: clock(20) },
    });
    const deleted = tombstone({ clock: clock(10) });
    const merged = mergeEntity(deleted, live) as PasteItem;

    expect(merged).not.toBe(live);
    expect(merged).not.toBe(deleted);
    merged.payload.filePaths?.push("/tmp/mutated");
    merged.fieldClocks.payload!.wallMs = 99;
    if (merged.sourceApp) {
      merged.sourceApp.bundleId = "com.example.mutated";
    }

    expect(live.payload.filePaths).toEqual(["/tmp/original"]);
    expect(live.fieldClocks.payload!.wallMs).toBe(20);
    expect(live.sourceApp?.bundleId).toBe("com.example.source");
  });

  it("never returns an input directly for tombstone-only merges", () => {
    const older = tombstone({ clock: clock(10) });
    const newer = tombstone({ clock: clock(20) });
    const merged = mergeEntity(older, newer);

    expect(merged).not.toBe(older);
    expect(merged).not.toBe(newer);
    expect(merged).toEqual(newer);
  });
});
