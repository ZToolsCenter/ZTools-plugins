import { describe, expect, it, vi } from "vitest";
import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import type { PasteItem } from "@pasteboard-pro/core";
import { HistorySearchIndex } from "../preload/history-search-index";
import type { HistoryPage, HistoryRequest } from "../preload/history-page";
import { HistoryPager } from "../src/history-pager";

function makeItem(index: number): PasteItem {
  return {
    ...historyFixture[0]!,
    id: `item-${index}`,
    contentFingerprint: `fp-${index}`,
    kind: "text",
    title: `Record ${index}`,
    pinned: false,
    copiedAt: new Date(1_800_000_000_000 - index).toISOString(),
    payload: { revision: `r-${index}`, text: `Clipboard ${index}` },
  };
}

function makeDoc(value: PasteItem) {
  return {
    _id: `pasteboard-pro:record:${value.contentFingerprint}`,
    type: "pasteboard-pro-record",
    record: { item: value, origin: { host: "sync", remoteAvailable: true } },
  };
}

describe("HistoryPager reset recovery (P2 #24)", () => {
  it("restores at least 500 previously loaded items when an append cursor expires with reset:true", async () => {
    const index = new HistorySearchIndex();
    index.replace(Array.from({ length: 650 }, (_, i) => makeDoc(makeItem(i))));
    const applied: HistoryPage[] = [];
    const pager = new HistoryPager(
      async (request) => index.page(request),
      (page) => applied.push(page),
    );

    await pager.refresh({});
    for (let page = 1; page < 10; page += 1) {
      await pager.loadMore();
    }
    expect(applied.at(-1)?.items).toHaveLength(500);

    // Mutating the index invalidates existing snapshot cursors
    index.update([makeDoc(makeItem(-1))], []);

    await pager.loadMore();
    const recovered = applied.at(-1)!;
    expect(recovered.items.length).toBeGreaterThanOrEqual(500);
    expect(recovered.items).toHaveLength(550);
    expect(recovered.items[0]?.id).toBe("item--1");
    expect(recovered.items[1]?.id).toBe("item-0");
    expect(recovered.nextCursor).toBeDefined();
  });

  it("retries full-refresh recovery when another reset happens mid-recovery", async () => {
    const index = new HistorySearchIndex();
    index.replace(Array.from({ length: 300 }, (_, i) => makeDoc(makeItem(i))));
    const applied: HistoryPage[] = [];
    let midRecoveryInvalidated = false;
    const pager = new HistoryPager(
      async (request) => {
        const page = index.page(request);
        if (!midRecoveryInvalidated && request.cursor !== undefined && page.reset !== true && applied.length >= 4) {
          midRecoveryInvalidated = true;
          index.update([makeDoc(makeItem(-2))], []);
        }
        return page;
      },
      (page) => applied.push(page),
    );

    await pager.refresh({});
    await pager.loadMore();
    await pager.loadMore();
    await pager.loadMore();
    expect(applied.at(-1)?.items).toHaveLength(200);

    index.update([makeDoc(makeItem(-1))], []);
    await pager.loadMore();

    const recovered = applied.at(-1)!;
    expect(midRecoveryInvalidated).toBe(true);
    expect(recovered.items.length).toBeGreaterThanOrEqual(200);
    expect(recovered.items[0]?.id).toBe("item--2");
    expect(recovered.items[1]?.id).toBe("item--1");
  });

  it("terminates cleanly when total records shrink below previousCount after reset", async () => {
    const index = new HistorySearchIndex();
    index.replace(Array.from({ length: 220 }, (_, i) => makeDoc(makeItem(i))));
    const applied: HistoryPage[] = [];
    const pager = new HistoryPager(
      async (request) => index.page(request),
      (page) => applied.push(page),
    );

    await pager.refresh({});
    await pager.loadMore();
    await pager.loadMore();
    await pager.loadMore();
    expect(applied.at(-1)?.items).toHaveLength(200);

    // Replace with only 75 records so recovery hits end of snapshot cleanly
    index.replace(Array.from({ length: 75 }, (_, i) => makeDoc(makeItem(1000 + i))));
    await pager.loadMore();

    const recovered = applied.at(-1)!;
    expect(recovered.items).toHaveLength(75);
    expect(recovered.nextCursor).toBeUndefined();
  });

  it("cancels in-flight reset recovery when a newer refresh supersedes it", async () => {
    let releasePage2!: (page: HistoryPage) => void;
    const read = vi.fn(async (request: HistoryRequest): Promise<HistoryPage> => {
      if (request.query === "fresh") {
        return { items: [makeItem(999)], total: 1 };
      }
      if (request.cursor === "old-cursor") {
        return {
          items: Array.from({ length: 50 }, (_, i) => makeItem(i)),
          total: 200,
          nextCursor: "v2:50",
          reset: true,
        };
      }
      if (request.cursor === "v2:50") {
        return await new Promise<HistoryPage>((resolve) => {
          releasePage2 = resolve;
        });
      }
      return {
        items: Array.from({ length: 100 }, (_, i) => makeItem(i)),
        total: 200,
        nextCursor: "old-cursor",
      };
    });
    const applied: HistoryPage[] = [];
    const pager = new HistoryPager(read, (page) => applied.push(page));

    await pager.refresh({});
    expect(applied.at(-1)?.items).toHaveLength(100);

    const loadMorePromise = pager.loadMore();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const refreshPromise = pager.refresh({ query: "fresh" }, false);
    releasePage2({
      items: Array.from({ length: 50 }, (_, i) => makeItem(50 + i)),
      total: 200,
      nextCursor: "v2:100",
    });
    await Promise.all([loadMorePromise, refreshPromise]);

    expect(applied.at(-1)?.items.map((entry) => entry.id)).toEqual(["item-999"]);
  });

  it("stops safely if a recovery page returns zero items with a cursor", async () => {
    let calls = 0;
    const read = vi.fn(async (request: HistoryRequest): Promise<HistoryPage> => {
      calls += 1;
      if (calls === 1) {
        return {
          items: Array.from({ length: 100 }, (_, i) => makeItem(i)),
          total: 200,
          nextCursor: "c1",
        };
      }
      if (request.cursor === "c1") {
        return {
          items: Array.from({ length: 50 }, (_, i) => makeItem(i)),
          total: 200,
          nextCursor: "stuck-cursor",
          reset: true,
        };
      }
      return { items: [], total: 200, nextCursor: "stuck-cursor" };
    });
    const applied: HistoryPage[] = [];
    const pager = new HistoryPager(read, (page) => applied.push(page));

    await pager.refresh({});
    await pager.loadMore();

    expect(calls).toBe(3);
    expect(applied.at(-1)?.items).toHaveLength(50);
  });

  it("caps consecutive reset:true retries per revision, applies the latest valid snapshot, and exits pending", async () => {
    let version = 0;
    let calls = 0;
    const read = vi.fn(async (request: HistoryRequest): Promise<HistoryPage> => {
      calls += 1;
      if (calls === 1) {
        return {
          items: Array.from({ length: 100 }, (_, i) => makeItem(i)),
          total: 200,
          nextCursor: "v0:100",
        };
      }
      if (request.cursor !== undefined) {
        version += 1;
        return {
          items: Array.from({ length: 50 }, (_, i) => makeItem(version * 1_000 + i)),
          total: 200,
          nextCursor: `v${version}:50`,
          reset: true,
        };
      }
      return {
        items: Array.from({ length: 50 }, (_, i) => makeItem(version * 1_000 + i)),
        total: 200,
        nextCursor: `v${version}:50`,
      };
    });
    const applied: HistoryPage[] = [];
    const pager = new HistoryPager(read, (page) => applied.push(page));

    await pager.refresh({});
    expect(applied).toHaveLength(1);
    expect(applied[0]?.items).toHaveLength(100);

    // Refresh preserving 100 items while cursor reads persistently return reset:true.
    // Expected: 1 initial pass + 3 retries = 4 iterations (8 reads), then apply latest valid snapshot.
    calls = 1;
    await pager.refresh({}, true);
    await pager.whenIdle();

    expect(read).toHaveBeenCalledTimes(9); // 1 initial refresh + 4 * 2 reads
    expect(applied).toHaveLength(2);
    const finalPage = applied.at(-1)!;
    expect(finalPage.items).toHaveLength(50);
    expect(finalPage.items[0]?.id).toBe(`item-${version * 1_000}`);
    expect(finalPage.nextCursor).toBe(`v${version}:50`);
    expect(finalPage.reset).toBeUndefined();
  });

  it("still recovers completely when resets stop on the final allowed retry and resets budget per revision", async () => {
    let cursorResetsRemaining = 0;
    let seed = 0;
    const read = vi.fn(async (request: HistoryRequest): Promise<HistoryPage> => {
      if (request.cursor === undefined) {
        return {
          items: Array.from({ length: 50 }, (_, i) => makeItem(seed + i)),
          total: 150,
          nextCursor: `snap-${seed}:50`,
        };
      }
      if (cursorResetsRemaining > 0) {
        cursorResetsRemaining -= 1;
        seed += 100;
        return {
          items: Array.from({ length: 50 }, (_, i) => makeItem(seed + i)),
          total: 150,
          nextCursor: `snap-${seed}:50`,
          reset: true,
        };
      }
      return {
        items: Array.from({ length: 50 }, (_, i) => makeItem(seed + 50 + i)),
        total: 150,
      };
    });
    const applied: HistoryPage[] = [];
    const pager = new HistoryPager(read, (page) => applied.push(page));

    await pager.refresh({});
    await pager.loadMore();
    expect(applied.at(-1)?.items).toHaveLength(100);

    // Exhaust exactly 3 resets and succeed on the 3rd retry.
    seed = 100;
    cursorResetsRemaining = 3;
    await pager.refresh({}, true);
    expect(cursorResetsRemaining).toBe(0);
    expect(applied.at(-1)?.items).toHaveLength(100);
    expect(applied.at(-1)?.items[0]?.id).toBe(`item-${seed}`);
    expect(applied.at(-1)?.items[99]?.id).toBe(`item-${seed + 99}`);

    // A new revision starts with a fresh retry budget of 3.
    cursorResetsRemaining = 3;
    await pager.refresh({ query: "rev-2" }, true);
    expect(cursorResetsRemaining).toBe(0);
    expect(applied.at(-1)?.items).toHaveLength(100);
    expect(applied.at(-1)?.items[0]?.id).toBe(`item-${seed}`);
    expect(applied.at(-1)?.items[99]?.id).toBe(`item-${seed + 99}`);
  });
});
