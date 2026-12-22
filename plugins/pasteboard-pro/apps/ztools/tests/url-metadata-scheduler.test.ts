import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeHostClipboardItem } from "../preload/clipboard-store";
import { UrlMetadataScheduler } from "../preload/url-metadata-scheduler";
import * as urlService from "../preload/url-metadata-service";
import { defaultWindowPreferences } from "../preload/window-preferences";

describe("UrlMetadataScheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["reject", "throw"])("fails closed on preference %s and permits retry", async (failure) => {
    const get = vi.fn(async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: true }));
    const fetch = vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValue(undefined);
    const scheduler = new UrlMetadataScheduler({ store: {} as never, windowPreferencesStore: { get } as never });

    get.mockImplementationOnce(() => {
      if (failure === "throw") {
        throw new Error("preferences unavailable");
      }

      return Promise.reject(new Error("preferences unavailable"));
    });
    scheduler.enqueue("retry", "https://example.org/retry");
    await vi.waitFor(() => expect(scheduler["isProcessing"]).toBe(false));
    expect(fetch).not.toHaveBeenCalled();
    expect(scheduler["processedItemIds"].has("retry")).toBe(false);

    scheduler.enqueue("retry", "https://example.org/retry");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledTimes(2);
    scheduler.destroy();
  });

  it("does not remember plain text or blocked URLs on either enqueue path", () => {
    const get = vi.fn();
    const scheduler = new UrlMetadataScheduler({ store: {} as never, windowPreferencesStore: { get } as never });

    for (const text of ["just a sentence", "http://127.0.0.1/private", "file:///local"]) {
      const record = normalizeHostClipboardItem({ id: text, type: "text", content: text, timestamp: 1 }, "test")!;

      expect(record.item.payload.text).toBe(text);
      scheduler.enqueueRecord(record);
      scheduler.enqueue(text, text);
    }

    expect(scheduler["processedItemIds"].size).toBe(0);
    expect(get).not.toHaveBeenCalled();
    scheduler.destroy();
  });

  it("evicts the earliest processed URLs in FIFO order, including on queue overflow", async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValue(undefined);
    const scheduler = new UrlMetadataScheduler({
      store: {} as never,
      windowPreferencesStore: { get: async () => defaultWindowPreferences } as never,
      fetchDelayMs: 1,
    });
    const processed = scheduler["processedItemIds"];
    const record = normalizeHostClipboardItem({
      id: "url", type: "text", content: "https://example.org/", timestamp: 1,
    }, "test")!;

    for (let index = 0; index < 2050; index += 1) {
      const payload = { ...record.item.payload, text: `https://example.org/${index}` };

      scheduler.enqueueRecord({ ...record, item: { ...record.item, id: `id-${index}`, payload } });
      if ((index + 1) % 64 === 0) {
        await vi.runAllTimersAsync();
      }
    }

    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledTimes(2050);
    expect(processed.size).toBe(2048);
    expect([...processed].slice(0, 2)).toEqual(["id-2", "id-3"]);
    expect(processed.has("id-2049")).toBe(true);

    for (let index = 0; index < 66; index += 1) {
      scheduler.enqueue(`overflow-${index}`, `https://example.org/overflow/${index}`);
    }

    expect(processed.size).toBe(2048);
    expect(processed.values().next().value).toBe("id-3");
    scheduler.destroy();
  });

  it("enqueues and updates url metadata when enabled", async () => {
    const updatedCalls: any[] = [];
    const mockStore: any = {
      updateItemUrlMetadata: vi.fn(async (id, meta) => {
        updatedCalls.push({ id, meta });
        return { item: { id }, origin: { host: "sync" } };
      }),
    };
    const mockPrefsStore: any = {
      get: vi.fn(async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: true })),
    };

    const spyFetch = vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValueOnce({
      title: "Vue 3 Documentation",
      favicon: "https://vuejs.org/favicon.ico",
      hostname: "vuejs.org",
    });

    const scheduler = new UrlMetadataScheduler({
      store: mockStore,
      windowPreferencesStore: mockPrefsStore,
      fetchDelayMs: 10,
    });

    const onUpdated = vi.fn();
    scheduler.setOnItemUpdated(onUpdated);

    scheduler.enqueue("item-1", "https://vuejs.org/guide");

    // Wait for queue processing
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(spyFetch).toHaveBeenCalledWith("https://vuejs.org/guide");
    expect(mockStore.updateItemUrlMetadata).toHaveBeenCalledWith(
      "item-1",
      {
        title: "Vue 3 Documentation",
        favicon: "https://vuejs.org/favicon.ico",
        hostname: "vuejs.org",
      },
      expect.objectContaining({
        expectedUrl: "https://vuejs.org/guide",
        preserveCustomTitle: true,
      }),
    );
    expect(onUpdated).toHaveBeenCalled();

    scheduler.destroy();
    spyFetch.mockRestore();
  });

  it("skips fetching when disabled in preferences", async () => {
    const mockStore: any = {
      updateItemUrlMetadata: vi.fn(),
    };
    const mockPrefsStore: any = {
      get: vi.fn(async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: false })),
    };

    const spyFetch = vi.spyOn(urlService, "fetchUrlMetadata");

    const scheduler = new UrlMetadataScheduler({
      store: mockStore,
      windowPreferencesStore: mockPrefsStore,
      fetchDelayMs: 10,
    });

    scheduler.enqueue("item-2", "https://github.com/vuejs/core");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(spyFetch).not.toHaveBeenCalled();
    expect(mockStore.updateItemUrlMetadata).not.toHaveBeenCalled();

    scheduler.destroy();
    spyFetch.mockRestore();
  });

  it("runs historical scanning across stored records without metadata", async () => {
    const mockRecords = [
      {
        type: "pasteboard-pro-record",
        record: {
          item: {
            id: "url-1",
            kind: "url",
            sourceDeviceId: "dev-1",
            copiedAt: "2026-07-15T00:00:00.000Z",
            updatedAt: "2026-07-15T00:00:00.000Z",
            contentFingerprint: "fp-1",
            payload: { revision: "r1", text: "https://bilibili.com" },
            pinned: false,
            fieldClocks: {},
          },
          origin: { host: "sync", remoteAvailable: true },
        },
      },
      {
        type: "pasteboard-pro-record",
        record: {
          item: {
            id: "url-2-has-meta",
            kind: "url",
            title: "Already Has Title",
            sourceDeviceId: "dev-1",
            copiedAt: "2026-07-15T00:00:00.000Z",
            updatedAt: "2026-07-15T00:00:00.000Z",
            contentFingerprint: "fp-2",
            payload: {
              revision: "r2",
              text: "https://github.com",
              urlMeta: { title: "GitHub", favicon: "https://github.com/favicon.ico" },
            },
            pinned: false,
            fieldClocks: {},
          },
          origin: { host: "sync", remoteAvailable: true },
        },
      },
    ];

    const mockStore: any = {
      readHistoryDocuments: vi.fn(async () => mockRecords),
      updateItemUrlMetadata: vi.fn(),
    };
    const mockPrefsStore: any = {
      get: vi.fn(async () => defaultWindowPreferences),
    };

    const spyFetch = vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValueOnce({
      title: "Bilibili",
      favicon: "https://bilibili.com/favicon.ico",
      hostname: "bilibili.com",
    });

    const scheduler = new UrlMetadataScheduler({
      store: mockStore,
      windowPreferencesStore: mockPrefsStore,
      fetchDelayMs: 10,
    });

    const count = await scheduler.scanHistoricalItems();
    expect(count).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockStore.updateItemUrlMetadata).toHaveBeenCalledWith(
      "url-1",
      {
        title: "Bilibili",
        favicon: "https://bilibili.com/favicon.ico",
        hostname: "bilibili.com",
      },
      expect.objectContaining({
        expectedUrl: "https://bilibili.com",
        expectedPayloadRevision: "r1",
        expectedContentFingerprint: "fp-1",
        preserveCustomTitle: true,
      }),
    );

    scheduler.destroy();
    spyFetch.mockRestore();
  });

  it("preserves a pre-existing custom title during historical scan while populating urlMeta", async () => {
    const docs = new Map<string, Record<string, unknown>>();
    let rev = 0;
    const db = {
      async get(id: string) {
        const found = docs.get(id);
        if (found === undefined) throw { status: 404 };
        return structuredClone(found);
      },
      async put(doc: Record<string, unknown>) {
        const id = String(doc._id);
        rev += 1;
        docs.set(id, { ...structuredClone(doc), _rev: `${rev}-r` });
        return { ok: true, id, rev: `${rev}-r` };
      },
      async allDocs() {
        return { rows: [...docs.entries()].map(([id, doc]) => ({ id, doc: structuredClone(doc) })) };
      },
    };
    const { ZToolsCanonicalClipboardStore } = await import("../preload/clipboard-store");
    const store = new ZToolsCanonicalClipboardStore(db, { deviceId: "dev-hist", now: () => 50_000 });
    const record = normalizeHostClipboardItem({
      id: "hist-custom",
      type: "text",
      content: "https://example.org/docs",
      timestamp: 10_000,
    }, "dev-hist")!;
    await store.put(record);
    await store.updateItemTitle(record.item.id, "Saved Custom Title");

    const spyFetch = vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValueOnce({
      title: "Fetched Docs Title",
      favicon: "https://example.org/favicon.ico",
      hostname: "example.org",
    });
    const scheduler = new UrlMetadataScheduler({
      store,
      windowPreferencesStore: { get: async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: true }) } as never,
      fetchDelayMs: 5,
    });
    expect(await scheduler.scanHistoricalItems()).toBe(1);
    await vi.waitFor(async () => {
      const current = await store.findRecordByItemId(record.item.id);
      expect(current?.item.payload.urlMeta?.hostname).toBe("example.org");
    });

    const updated = (await store.findRecordByItemId(record.item.id))!;
    expect(updated.item.title).toBe("Saved Custom Title");
    expect(updated.item.payload.urlMeta).toEqual({
      title: "Fetched Docs Title",
      favicon: "https://example.org/favicon.ico",
      hostname: "example.org",
    });
    scheduler.destroy();
    spyFetch.mockRestore();
  });
});
