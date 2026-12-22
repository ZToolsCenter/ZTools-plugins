import { describe, expect, it, vi } from "vitest";
import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import type { PasteStackState } from "@pasteboard-pro/core";
import { withRichClipboard } from "../preload/paste-item";
import { PasteStackRuntime } from "../preload/paste-stack-runtime";
import { ZToolsPasteStackStore } from "../preload/paste-stack-store";
import { performDirectPaste } from "../preload/privacy";
import { createSupportedPreloadServices } from "../preload/ztools-preload-services";
import { PASTE_STACK_CHANGED_CHANNEL } from "../preload/window-channels";
import { registerPrimaryIpcListeners } from "../preload/ztools-coordinator-helpers";
import { createZToolsPreloadBridge } from "../preload/ztools-preload-bridge";

const full: PasteStackState = { direction: "forward", itemIds: ["a", "b"] };
const empty: PasteStackState = { direction: "forward", itemIds: [] };

/** Hold a preload effect across a simulated shelf reopen.
 * @example const gate = deferred(); gate.resolve(); await gate.promise
 */
function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("preload session ownership", () => {
  it.each(["pasteItem", "pasteContent"])("cancels HTML %s during the focus delay without retry or promotion", async (method) => {
    let showSeq = 1;
    const waiting = deferred();
    const resume = deferred();
    const content = { text: "hi", html: "<b>hi</b>" };
    const write = vi.fn();
    const simulatePaste = vi.fn();
    const promoteRecord = vi.fn();
    const promoteAllScope = vi.fn();
    const canonicalClipboardHost = withRichClipboard({ write: vi.fn(), writeContent: vi.fn() }, {
      write, leavePlugin: vi.fn(), simulatePaste,
      waitForTarget: () => { waiting.resolve(); return resume.promise; },
    });
    const bridge = createZToolsPreloadBridge({
      ztools: {}, coordinator: {},
      services: {
        getCurrentShelfShowSeq: () => showSeq,
        canonicalClipboardHost,
        store: { findRecordByItemId: async () => ({ item: { payload: content } }), promoteRecord },
        listOrderStore: { promoteAllScope },
      },
    } as never);

    const result = method === "pasteItem"
      ? bridge.pasteItem("a", false, 1)
      : bridge.pasteContent({ type: "html", content }, 1);
    await waiting.promise;
    showSeq = 2;
    resume.resolve();
    await expect(result).resolves.toEqual({ status: "cancelled" });
    expect(write).toHaveBeenCalledExactlyOnceWith(content);
    expect(simulatePaste).not.toHaveBeenCalled();
    expect(promoteRecord).not.toHaveBeenCalled();
    expect(promoteAllScope).not.toHaveBeenCalled();
  });

  it("treats explicit cancellation as terminal even if the session is still current", async () => {
    const writeContent = vi.fn(async () => "cancelled" as const);
    const result = await performDirectPaste(
      { type: "content", content: { type: "text", content: "a" } },
      { write: vi.fn(), writeContent }, () => true,
    );
    expect(result).toEqual({ status: "cancelled" });
    expect(writeContent).toHaveBeenCalledOnce();
  });

  it.each([true, false])("abandons the DB write when the shelf reopens during get (primary: %s)", async (isPrimaryWindow) => {
    let showSeq = 1;
    const reading = deferred();
    const resume = deferred();
    const put = vi.fn();
    const replace = vi.fn();
    const sendToParent = vi.fn();
    const pasteStackStore = new ZToolsPasteStackStore({
      get: () => { reading.resolve(); return resume.promise; }, put,
    } as never);
    const bridge = createZToolsPreloadBridge({
      ztools: { sendToParent }, coordinator: {},
      services: { isPrimaryWindow, getCurrentShelfShowSeq: () => showSeq, pasteStackStore, pasteStackRuntime: { replace } },
    } as never);
    const result = bridge.savePasteStack(full, 1);
    await reading.promise;
    showSeq = 2;
    resume.resolve();
    await expect(result).resolves.toBeUndefined();
    expect(put).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(sendToParent).not.toHaveBeenCalled();
  });

  it("supersedes a same-session DB read and drops stale IPC and direct DOM echoes", async () => {
    const events = new EventTarget();
    const on = vi.fn();
    const sendToParent = vi.fn();
    const reading = deferred();
    const resumeA = deferred();
    const resumeB = deferred();
    const get = vi.fn().mockImplementationOnce(async () => { reading.resolve(); await resumeA.promise; return null; })
      .mockImplementationOnce(async () => { await resumeB.promise; return null; });
    const put = vi.fn(async ({ _id }) => ({ ok: true, id: _id, rev: "1" }));
    const ztools = { getNativeId: () => "child", clipboard: {}, db: { promises: { get, put } }, sendToParent };
    const services = createSupportedPreloadServices({
      ztools, window: events, environment: { clipboard: {}, ipcRenderer: { on } }, role: "shelf", platform: "darwin",
    } as never);
    const bridge = createZToolsPreloadBridge({ ztools, services, coordinator: {} } as never);
    const receive = on.mock.calls.find(([channel]) => channel === PASTE_STACK_CHANGED_CHANNEL)![1];
    events.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    const dispatch = vi.spyOn(events, "dispatchEvent");
    const listener = vi.fn();
    events.addEventListener(PASTE_STACK_CHANGED_CHANNEL, listener);
    const first = bridge.savePasteStack(full, 1);
    await reading.promise;
    const second = bridge.savePasteStack(empty, 1);
    resumeA.resolve();
    await expect(first).resolves.toBeUndefined();
    expect(put).not.toHaveBeenCalled();
    expect(sendToParent).not.toHaveBeenCalled();

    const senderId = services.pasteStackSync.senderId;
    const stale = { state: full, senderId, writeSeq: 1 };
    receive({}, stale);
    expect(dispatch).not.toHaveBeenCalled();
    events.dispatchEvent(new CustomEvent(PASTE_STACK_CHANGED_CHANNEL, { detail: stale }));
    expect(listener).not.toHaveBeenCalled();
    receive({}, { ...stale, senderId: "other" });
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: full }));
    resumeB.resolve();
    await expect(second).resolves.toEqual(empty);
    expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ state: empty }));
    const current = { state: empty, senderId, writeSeq: 2 };
    expect(sendToParent).toHaveBeenCalledExactlyOnceWith(PASTE_STACK_CHANGED_CHANNEL, current);
    receive({}, current);
    expect(listener).toHaveBeenNthCalledWith(2, expect.objectContaining({ detail: empty }));
    events.dispatchEvent(new Event("beforeunload"));
  });

  it("abandons a pruned stack write-back when a newer clear wins during the revision read", async () => {
    const reading = deferred();
    const resume = deferred();
    const get = vi.fn(async () => null).mockImplementationOnce(async () => {
      reading.resolve();
      await resume.promise;
      return null;
    });
    const put = vi.fn(async () => ({ ok: true }));
    const onChange = vi.fn();
    const item = historyFixture.find((candidate) => candidate.kind === "text")!;
    const runtime = new PasteStackRuntime(
      new ZToolsPasteStackStore({ get, put }),
      { findRecordByItemId: async (id) => id === item.id
        ? { item, origin: { host: "sync", remoteAvailable: true } }
        : undefined },
      { write: vi.fn(), writeText: vi.fn(), writeBuffer: vi.fn(), writeImage: vi.fn() },
      { createFromPath: vi.fn() }, undefined, onChange,
    );

    const cleanup = runtime.replace({ direction: "forward", itemIds: [item.id, "missing"] }, false);

    await reading.promise;
    await expect(runtime.replace(empty)).resolves.toEqual(empty);
    resume.resolve();
    await expect(cleanup).resolves.toEqual(empty);
    expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ state: empty }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(empty, undefined);
  });

  it("serializes a clear after a slow write and never publishes the old queue", async () => {
    let showSeq = 1;
    const resume = deferred();
    const sendToParent = vi.fn();
    const put = vi.fn(async (state: PasteStackState) => state)
      .mockImplementationOnce(async (state) => { await resume.promise; return state; });
    const bridge = createZToolsPreloadBridge({
      ztools: { sendToParent }, coordinator: {},
      services: { getCurrentShelfShowSeq: () => showSeq, pasteStackStore: { put } },
    } as never);

    const first = bridge.savePasteStack(full, 1);
    await Promise.resolve();
    const options = { shouldContinue: expect.any(Function) };
    expect(put).toHaveBeenCalledExactlyOnceWith(full, options);
    showSeq = 2;
    const clear = bridge.savePasteStack(empty, 2);
    await Promise.resolve();
    expect(put).toHaveBeenCalledOnce();
    resume.resolve();
    await expect(first).resolves.toBeUndefined();
    await expect(clear).resolves.toEqual(empty);
    expect(put).toHaveBeenNthCalledWith(2, empty, options);
    expect(sendToParent).toHaveBeenCalledExactlyOnceWith(PASTE_STACK_CHANGED_CHANNEL, {
      state: empty, writeSeq: 2, senderId: expect.any(String),
    });
  });

  it("skips superseded and stale writes, and recovers from a rejected put on primary", async () => {
    let showSeq = 2;
    const replace = vi.fn();
    const put = vi.fn(async (state: PasteStackState) => state).mockRejectedValueOnce(new Error("offline"));
    const bridge = createZToolsPreloadBridge({
      ztools: {}, coordinator: {},
      services: {
        isPrimaryWindow: true, getCurrentShelfShowSeq: () => showSeq,
        pasteStackRuntime: { replace }, pasteStackStore: { put },
      },
    } as never);

    const obsolete = bridge.savePasteStack(full, 2);
    const stale = bridge.savePasteStack(full, 1);
    await expect(obsolete).resolves.toBeUndefined();
    await expect(stale).resolves.toBeUndefined();
    expect(put).not.toHaveBeenCalled();
    await expect(bridge.savePasteStack(full, 2)).rejects.toThrow("offline");
    const interrupted = bridge.savePasteStack(full, 2);
    await Promise.resolve();
    expect(put).toHaveBeenCalledTimes(2);
    showSeq = 3;
    await expect(interrupted).resolves.toBeUndefined();
    await expect(bridge.savePasteStack(empty, 3)).resolves.toEqual(empty);
    expect(replace).toHaveBeenCalledExactlyOnceWith(empty, false);
  });

  it("rejects duplicate and older IPC per sender but still accepts raw stack snapshots", () => {
    const replace = vi.fn(async () => {});
    const on = vi.fn();
    registerPrimaryIpcListeners({ ipcRenderer: { on }, services: { pasteStackRuntime: { replace } } } as never);
    const receive = on.mock.calls.find(([channel]) => channel === PASTE_STACK_CHANGED_CHANNEL)![1];

    receive({}, { senderId: "a", writeSeq: 2, state: empty });
    receive({}, { senderId: "a", writeSeq: 1, state: full });
    receive({}, { senderId: "a", writeSeq: 2, state: full });
    expect(replace).toHaveBeenCalledExactlyOnceWith(empty, false, { senderId: "a", writeSeq: 2 });
    receive({}, { senderId: "b", writeSeq: 1, state: full });
    receive({ senderId: 9 }, { writeSeq: 3, state: empty });
    receive({ senderId: 9 }, { writeSeq: 1, state: full });
    receive({}, full);
    expect(replace.mock.calls).toEqual([
      [empty, false, { senderId: "a", writeSeq: 2 }],
      [full, false, { senderId: "b", writeSeq: 1 }],
      [empty, false, { senderId: "9", writeSeq: 3 }],
      [full, false, undefined],
    ]);
  });
});
