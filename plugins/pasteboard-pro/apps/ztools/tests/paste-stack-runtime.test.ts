import { afterEach, describe, expect, it, vi } from "vitest";

import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import type { PasteItem } from "@pasteboard-pro/core";

import type { CanonicalClipboardRecord } from "../preload/clipboard-store";
import {
  PasteStackRuntime,
  prepareStackItem,
  writePreparedStackItem,
} from "../preload/paste-stack-runtime";
import { ZToolsPasteStackStore } from "../preload/paste-stack-store";

function record(item: Partial<PasteItem>): CanonicalClipboardRecord {
  return {
    item: item as PasteItem,
    origin: { host: "sync", remoteAvailable: true },
  };
}

describe("paste stack runtime", () => {
  afterEach(() => vi.useRealTimers());
  it("prepares rich text before plain text and rejects unavailable remote blobs", () => {
    expect(prepareStackItem(record({
      kind: "rich_text",
      payload: { revision: "1", text: "Hello", html: "<b>Hello</b>" },
    }))).toEqual({ type: "html", text: "Hello", html: "<b>Hello</b>" });
    expect(prepareStackItem(record({ kind: "image", payload: { revision: "1" } }))).toBeNull();
  });

  it("writes text synchronously so the current system paste sees the queued item", () => {
    const writes: string[] = [];
    const clipboard = {
      write() { throw new Error("unexpected html write"); },
      writeText(text: string) { writes.push(text); },
      writeImage() { throw new Error("unexpected image write"); },
      writeBuffer() { throw new Error("unexpected file write"); },
    };
    const nativeImage = {
      createFromPath() { throw new Error("unexpected image load"); },
    };

    expect(writePreparedStackItem(
      { type: "text", text: "first queued value" },
      clipboard,
      nativeImage,
    )).toBe(true);
    expect(writes).toEqual(["first queued value"]);
  });

  it("writes native file clipboard formats on Windows and Linux", () => {
    const writes: Array<{ format: string; buffer: Uint8Array }> = [];
    const clipboard = {
      write() {},
      writeText() {},
      writeImage() {},
      writeBuffer(format: string, buffer: Uint8Array) {
        writes.push({ format, buffer });
      },
    };
    const nativeImage = { createFromPath() { throw new Error("unexpected image load"); } };
    const item = { type: "files" as const, filePaths: ["/tmp/a.txt", "/tmp/b.txt"] };

    expect(writePreparedStackItem(item, clipboard, nativeImage, "win32")).toBe(true);
    expect(writes[0]?.format).toBe("FileNameW");
    expect(Buffer.from(writes[0]!.buffer).toString("utf16le")).toContain("/tmp/a.txt");
    expect(writePreparedStackItem(item, clipboard, nativeImage, "linux")).toBe(true);
    expect(writes[1]?.format).toBe("text/uri-list");
    expect(Buffer.from(writes[1]!.buffer).toString("utf8")).toContain("file:///tmp/a.txt");
  });

  it("consumes one persisted item for every released Command-V press", async () => {
    let document: Record<string, unknown> | undefined;
    const stackStore = new ZToolsPasteStackStore({
      async get() {
        if (document === undefined) throw { status: 404 };
        return structuredClone(document);
      },
      async put(next) {
        document = { ...structuredClone(next), _rev: "1-test" };
        return { ok: true };
      },
    });
    await stackStore.put({
      direction: "forward",
      itemIds: ["text-old", "url-middle"],
    });
    const records = new Map<string, CanonicalClipboardRecord>(
      historyFixture
        .filter((item) => item.id === "text-old" || item.id === "url-middle")
        .map((item) => [
          item.id,
          {
            item: structuredClone(item) as PasteItem,
            origin: { host: "sync" as const, remoteAvailable: true },
          },
        ]),
    );
    const writes: string[] = [];
    let pasteHandler: (() => boolean) | undefined;
    const changes: string[][] = [];
    const runtime = new PasteStackRuntime(
      stackStore,
      {
        async findRecordByItemId(itemId) {
          return records.get(itemId);
        },
      },
      {
        write(data) { writes.push(data.html ?? data.text ?? ""); },
        writeText(text) { writes.push(text); },
        writeImage() { throw new Error("unexpected image write"); },
        writeBuffer() { throw new Error("unexpected file write"); },
      },
      {
        createFromPath() { throw new Error("unexpected image load"); },
      },
      {
        start(callback) { pasteHandler = callback; },
        stop() { pasteHandler = undefined; },
      },
      (state) => changes.push([...state.itemIds]),
    );

    await runtime.initialize();
    expect(pasteHandler?.()).toBe(true);
    expect(pasteHandler?.()).toBe(true);

    expect(writes).toEqual([
      "Invoice #1042 is due on July 31 for USD 480.00.",
      "<a href=\"https://billing.example.test/invoice/1042\">Open invoice 1042</a>",
    ]);
    expect(changes.at(-1)).toEqual([]);
  });

  it("leaves the final queued item available for ordinary paste", async () => {
    let document: Record<string, unknown> | undefined;
    const stackStore = new ZToolsPasteStackStore({
      async get() {
        if (document === undefined) throw { status: 404 };
        return structuredClone(document);
      },
      async put(next) {
        document = { ...structuredClone(next), _rev: "1-test" };
        return { ok: true };
      },
    });
    await stackStore.put({ direction: "forward", itemIds: ["text-old"] });
    const queuedRecord = historyFixture.find((item) => item.id === "text-old");
    if (queuedRecord === undefined) throw new Error("Missing text fixture");

    let clipboardText = "ordinary clipboard";
    let pasteHandler: (() => boolean) | undefined;
    const runtime = new PasteStackRuntime(
      stackStore,
      {
        async findRecordByItemId() {
          return {
            item: structuredClone(queuedRecord) as PasteItem,
            origin: { host: "sync", remoteAvailable: true },
          };
        },
      },
      {
        write() { throw new Error("unexpected html write"); },
        writeText(text) { clipboardText = text; },
        writeImage() { throw new Error("unexpected image write"); },
        writeBuffer() { throw new Error("unexpected buffer write"); },
      },
      {
        createFromPath() { throw new Error("unexpected image load"); },
      },
      {
        start(callback) { pasteHandler = callback; },
        stop() { pasteHandler = undefined; },
      },
    );

    await runtime.initialize();
    expect(pasteHandler?.()).toBe(true);
    expect(clipboardText).toBe("Invoice #1042 is due on July 31 for USD 480.00.");
  });

  it("arms from an external store update without restoring a consumed head", async () => {
    let revision = 1;
    let persistedState = { direction: "forward" as const, itemIds: [] as string[] };
    let blockNextWrite = false;
    let releaseWrite: (() => void) | undefined;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const stackStore = new ZToolsPasteStackStore({
      async get() {
        return {
          _id: "pasteboard-pro:paste-stack",
          _rev: `${revision}-test`,
          type: "pasteboard-pro-paste-stack",
          state: structuredClone(persistedState),
        };
      },
      async put(next) {
        if (blockNextWrite) {
          blockNextWrite = false;
          await writeGate;
        }
        revision += 1;
        persistedState = structuredClone(
          (next as { state: typeof persistedState }).state,
        );
        return { ok: true, rev: `${revision}-test` };
      },
    });
    const records = new Map<string, CanonicalClipboardRecord>(
      historyFixture
        .filter((item) => item.id === "text-old" || item.id === "url-middle")
        .map((item) => [
          item.id,
          {
            item: structuredClone(item) as PasteItem,
            origin: { host: "sync" as const, remoteAvailable: true },
          },
        ]),
    );
    const writes: string[] = [];
    let pasteHandler: (() => boolean) | undefined;
    const runtime = new PasteStackRuntime(
      stackStore,
      {
        async findRecordByItemId(itemId) {
          return records.get(itemId);
        },
      },
      {
        write(data) { writes.push(data.html ?? data.text ?? ""); },
        writeText(text) { writes.push(text); },
        writeImage() { throw new Error("unexpected image write"); },
        writeBuffer() { throw new Error("unexpected file write"); },
      },
      {
        createFromPath() { throw new Error("unexpected image load"); },
      },
      {
        start(callback) { pasteHandler = callback; },
        stop() { pasteHandler = undefined; },
      },
    );

    await runtime.initialize();
    await stackStore.put({
      direction: "forward",
      itemIds: ["text-old", "url-middle"],
    });
    await runtime.refreshFromStore();

    blockNextWrite = true;
    expect(pasteHandler?.()).toBe(true);
    const refresh = runtime.refreshFromStore();
    expect(pasteHandler?.()).toBe(true);
    releaseWrite?.();
    await refresh;

    expect(writes).toEqual([
      "Invoice #1042 is due on July 31 for USD 480.00.",
      "<a href=\"https://billing.example.test/invoice/1042\">Open invoice 1042</a>",
    ]);
    expect(persistedState.itemIds).toEqual([]);
  });

  it("restarts an unexpectedly exited global paste hook while the queue is active", async () => {
    vi.useFakeTimers();
    let pasteHandler: (() => boolean) | undefined;
    let stopped: ((reason: "accessibility-required" | "exit" | "error") => void) | undefined;
    let starts = 0;
    const queuedRecord = historyFixture.find((item) => item.id === "text-old");
    if (queuedRecord === undefined) throw new Error("Missing text fixture");
    const stackStore = new ZToolsPasteStackStore({
      async get() {
        return {
          _id: "pasteboard-pro:paste-stack",
          type: "pasteboard-pro-paste-stack",
          state: { direction: "forward", itemIds: ["text-old"] },
        };
      },
      async put() { return { ok: true }; },
    });
    const runtime = new PasteStackRuntime(
      stackStore,
      { async findRecordByItemId() {
        return {
          item: structuredClone(queuedRecord) as PasteItem,
          origin: { host: "sync", remoteAvailable: true },
        };
      } },
      {
        write() {}, writeText() {}, writeImage() {}, writeBuffer() {},
      },
      { createFromPath() { throw new Error("unexpected image load"); } },
      {
        start(callback, onStopped) {
          starts += 1;
          pasteHandler = callback;
          stopped = onStopped;
        },
        stop() { pasteHandler = undefined; },
      },
    );

    await runtime.initialize();
    expect(starts).toBe(1);
    stopped?.("exit");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(starts).toBe(2);
    expect(pasteHandler).toBeTypeOf("function");
    runtime.dispose();
  });

  it("waits for an explicit retry after accessibility permission is missing", async () => {
    vi.useFakeTimers();
    let stopped: ((reason: "accessibility-required" | "exit" | "error") => void) | undefined;
    let starts = 0;
    const queuedRecord = historyFixture.find((item) => item.id === "text-old");
    if (queuedRecord === undefined) throw new Error("Missing text fixture");
    const runtime = new PasteStackRuntime(
      new ZToolsPasteStackStore({
        async get() {
          return {
            _id: "pasteboard-pro:paste-stack",
            type: "pasteboard-pro-paste-stack",
            state: { direction: "forward", itemIds: ["text-old"] },
          };
        },
        async put() { return { ok: true }; },
      }),
      { async findRecordByItemId() {
        return {
          item: structuredClone(queuedRecord) as PasteItem,
          origin: { host: "sync", remoteAvailable: true },
        };
      } },
      { write() {}, writeText() {}, writeImage() {}, writeBuffer() {} },
      { createFromPath() { throw new Error("unexpected image load"); } },
      {
        start(_callback, onStopped) {
          starts += 1;
          stopped = onStopped;
        },
        stop() {},
      },
    );

    await runtime.initialize();
    stopped?.("accessibility-required");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toBe(1);
    runtime.retryGlobalHook();
    expect(starts).toBe(2);
    runtime.dispose();
  });

  it("retries a failed queue snapshot without polling the database", async () => {
    vi.useFakeTimers();
    let persistedState = { direction: "forward" as const, itemIds: ["text-old"] };
    let rejectNextWrite = true;
    const queuedRecord = historyFixture.find((item) => item.id === "text-old");
    if (queuedRecord === undefined) throw new Error("Missing text fixture");
    const stackStore = new ZToolsPasteStackStore({
      async get() {
        return {
          _id: "pasteboard-pro:paste-stack",
          type: "pasteboard-pro-paste-stack",
          state: structuredClone(persistedState),
        };
      },
      async put(next) {
        if (rejectNextWrite) {
          rejectNextWrite = false;
          throw new Error("database temporarily unavailable");
        }
        persistedState = structuredClone(
          (next as { state: typeof persistedState }).state,
        );
        return { ok: true };
      },
    });
    let pasteHandler: (() => boolean) | undefined;
    const runtime = new PasteStackRuntime(
      stackStore,
      { async findRecordByItemId() {
        return {
          item: structuredClone(queuedRecord) as PasteItem,
          origin: { host: "sync", remoteAvailable: true },
        };
      } },
      { write() {}, writeText() {}, writeImage() {}, writeBuffer() {} },
      { createFromPath() { throw new Error("unexpected image load"); } },
      {
        start(callback) { pasteHandler = callback; },
        stop() { pasteHandler = undefined; },
      },
    );

    await runtime.initialize();
    expect(pasteHandler?.()).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(persistedState.itemIds).toEqual([]);
    runtime.dispose();
  });

  it("prewarms image head items asynchronously and aborts write if request expires mid-preparation", async () => {
    const stackStore = new ZToolsPasteStackStore({
      async get() { throw { status: 404 }; },
      async put() { return { ok: true }; },
    });
    const imageBase = historyFixture.find((item) => item.kind === "image")!;
    const records = new Map<string, CanonicalClipboardRecord>([
      ["img-1", { item: { ...structuredClone(imageBase), id: "img-1" } as PasteItem, origin: { host: "sync", remoteAvailable: true, imagePath: "/tmp/img-1.png" } }],
      ["img-2", { item: { ...structuredClone(imageBase), id: "img-2" } as PasteItem, origin: { host: "sync", remoteAvailable: true, imagePath: "/tmp/img-2.png" } }],
    ]);
    const writtenImages: unknown[] = [];
    const fakeImg1 = { isEmpty: () => false, resize: vi.fn(), toJPEG: vi.fn() };
    const fakeImg2 = { isEmpty: () => false, resize: vi.fn(), toJPEG: vi.fn() };
    let expiredMidPrepare = false;
    const createFromPath = vi.fn((imagePath: string) => {
      if (imagePath === "/tmp/img-2.png") expiredMidPrepare = true;
      return imagePath === "/tmp/img-1.png" ? fakeImg1 : fakeImg2;
    });
    const createFromBuffer = vi.fn((bytes: Buffer) =>
      bytes.toString("utf8") === "IMG1" ? fakeImg1 : fakeImg2,
    );
    const readFileMock = vi.fn(async (filePath: string) =>
      Buffer.from(filePath.includes("img-1") ? "IMG1" : "IMG2"),
    );

    let pasteHandler: ((ctx?: { isExpired?: () => boolean }) => boolean) | undefined;
    const runtime = new PasteStackRuntime(
      stackStore,
      { findRecordByItemId: async (id) => records.get(id) },
      {
        write: vi.fn(),
        writeText: vi.fn(),
        writeImage: (img) => { writtenImages.push(img); },
        writeBuffer: vi.fn(),
      },
      { createFromPath, createFromBuffer } as never,
      {
        start(callback) { pasteHandler = callback; },
        stop() { pasteHandler = undefined; },
      },
      undefined,
      { readFile: readFileMock },
    );

    await runtime.replace({ direction: "forward", itemIds: ["img-1", "img-2"] });
    // Wait for async prewarm of head item img-1.
    await Promise.resolve();
    await Promise.resolve();
    expect(readFileMock).toHaveBeenCalledWith("/tmp/img-1.png");
    expect(createFromPath).not.toHaveBeenCalled();

    // Consuming img-1 uses the prewarmed buffer cache without invoking createFromPath.
    expect(pasteHandler?.({ isExpired: () => false })).toBe(true);
    expect(writtenImages).toEqual([fakeImg1]);
    expect(createFromPath).not.toHaveBeenCalled();

    // Immediately consuming img-2 before prewarm finishes while expiring mid-createFromPath must abort write & keep queue!
    expect(pasteHandler?.({ isExpired: () => expiredMidPrepare })).toBe(false);
    expect(writtenImages).toEqual([fakeImg1]);
    runtime.dispose();
  });
});
