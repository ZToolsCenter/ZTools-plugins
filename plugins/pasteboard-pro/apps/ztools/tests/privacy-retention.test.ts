import { describe, expect, it } from "vitest";

import {
  calculateRetentionBlobBytes,
  planRetentionPrune,
  type RetentionItem,
} from "../preload/privacy-retention";

const NOW = "2026-07-16T00:00:00Z";
const RECENT_1 = "2026-07-10T00:00:00Z";
const RECENT_2 = "2026-07-12T00:00:00Z";
const RECENT_3 = "2026-07-14T00:00:00Z";
const RECENT_4 = "2026-07-15T00:00:00Z";
const EXPIRED = "2026-01-01T00:00:00Z";

describe("privacy-retention physical blob budget", () => {
  it("never deletes plain-text items when protected attachments exceed the blob budget", () => {
    const items: RetentionItem[] = [
      {
        id: "protected-img",
        copiedAt: RECENT_1,
        blobBytes: 150,
        pinned: true,
        blobId: "blob-protected",
      },
      {
        id: "text-oldest",
        copiedAt: RECENT_2,
        blobBytes: 0,
        pinned: false,
      },
      {
        id: "link-newest",
        copiedAt: RECENT_4,
        blobBytes: 0,
        pinned: false,
      },
    ];

    const plan = planRetentionPrune(items, {
      days: 90,
      maxBlobBytes: 100,
      now: NOW,
    });

    expect(plan).toEqual({
      deletedIds: [],
      remainingBlobBytes: 150,
      overBudget: true,
    });
  });

  it("evicts unprotected attachments while leaving plain-text items untouched under protected overage", () => {
    const items: RetentionItem[] = [
      {
        id: "pinboard-img",
        copiedAt: RECENT_1,
        blobBytes: 120,
        pinned: false,
        pinboardId: "board-design",
        blobId: "blob-board",
      },
      {
        id: "plain-text",
        copiedAt: RECENT_2,
        blobBytes: 0,
        pinned: false,
      },
      {
        id: "unprotected-img",
        copiedAt: RECENT_3,
        blobBytes: 60,
        pinned: false,
        blobId: "blob-temp",
      },
      {
        id: "expired-text",
        copiedAt: EXPIRED,
        blobBytes: 0,
        pinned: false,
      },
    ];

    const plan = planRetentionPrune(items, {
      days: 90,
      maxBlobBytes: 100,
      now: NOW,
    });

    expect(plan.deletedIds).toEqual(["expired-text", "unprotected-img"]);
    expect(plan.deletedIds).not.toContain("plain-text");
    expect(plan.remainingBlobBytes).toBe(120);
    expect(plan.overBudget).toBe(true);
  });

  it("deduplicates shared blob bytes and does not evict an alias whose blob is pinned", () => {
    const items: RetentionItem[] = [
      {
        id: "unprotected-alias",
        copiedAt: RECENT_1,
        blobBytes: 80,
        pinned: false,
        blobId: "blob-shared",
        blobPath: "/blobs/blob-shared.png",
      },
      {
        id: "unprotected-own",
        copiedAt: RECENT_2,
        blobBytes: 50,
        pinned: false,
        blobId: "blob-own",
        blobPath: "/blobs/blob-own.png",
      },
      {
        id: "pinned-alias",
        copiedAt: RECENT_4,
        blobBytes: 80,
        pinned: true,
        blobId: "blob-shared",
        blobPath: "/blobs/blob-shared.png",
      },
    ];

    expect(calculateRetentionBlobBytes(items)).toBe(130);

    const plan = planRetentionPrune(items, {
      days: 90,
      maxBlobBytes: 100,
      now: NOW,
    });

    expect(plan).toEqual({
      deletedIds: ["unprotected-own"],
      remainingBlobBytes: 80,
      overBudget: false,
    });
  });

  it("deduplicates shared physical blobs by blobPath and mixed blobId/blobPath", () => {
    const items: RetentionItem[] = [
      {
        id: "alias-by-path",
        copiedAt: RECENT_1,
        blobBytes: 90,
        pinned: false,
        blobPath: "/blobs/same.png",
      },
      {
        id: "protected-by-both",
        copiedAt: RECENT_4,
        blobBytes: 90,
        pinned: false,
        pinboardId: "board-1",
        blobId: "blob-same",
        blobPath: "/blobs/same.png",
      },
      {
        id: "alias-by-id",
        copiedAt: RECENT_2,
        blobBytes: 90,
        pinned: false,
        blobId: "blob-same",
      },
    ];

    expect(calculateRetentionBlobBytes(items)).toBe(90);

    const plan = planRetentionPrune(items, {
      days: 90,
      maxBlobBytes: 50,
      now: NOW,
    });

    expect(plan).toEqual({
      deletedIds: [],
      remainingBlobBytes: 90,
      overBudget: true,
    });
  });

  it("avoids pointless partial eviction of an unprotected shared blob and evicts all aliases together when required", () => {
    const items: RetentionItem[] = [
      {
        id: "shared-old",
        copiedAt: RECENT_1,
        blobBytes: 80,
        pinned: false,
        blobId: "blob-unprotected-shared",
      },
      {
        id: "single-mid",
        copiedAt: RECENT_2,
        blobBytes: 40,
        pinned: false,
        blobId: "blob-single",
      },
      {
        id: "shared-new",
        copiedAt: RECENT_4,
        blobBytes: 80,
        pinned: false,
        blobId: "blob-unprotected-shared",
      },
    ];

    const keepSharedPlan = planRetentionPrune(items, {
      days: 90,
      maxBlobBytes: 80,
      now: NOW,
    });
    expect(keepSharedPlan).toEqual({
      deletedIds: ["single-mid"],
      remainingBlobBytes: 80,
      overBudget: false,
    });

    const evictAllPlan = planRetentionPrune(items, {
      days: 90,
      maxBlobBytes: 50,
      now: NOW,
    });
    expect(evictAllPlan).toEqual({
      deletedIds: ["single-mid", "shared-old", "shared-new"],
      remainingBlobBytes: 0,
      overBudget: false,
    });
  });

  it("never evicts zero-byte blob placeholders during budget pruning", () => {
    const plan = planRetentionPrune(
      [
        {
          id: "protected-large",
          copiedAt: RECENT_1,
          blobBytes: 120,
          pinned: true,
          blobId: "blob-large",
        },
        {
          id: "zero-byte-placeholder",
          copiedAt: RECENT_2,
          blobBytes: 0,
          pinned: false,
          blobId: "blob-empty",
        },
      ],
      {
        days: 90,
        maxBlobBytes: 100,
        now: NOW,
      },
    );

    expect(plan).toEqual({
      deletedIds: [],
      remainingBlobBytes: 120,
      overBudget: true,
    });
  });
});
