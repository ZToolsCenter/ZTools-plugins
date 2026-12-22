import { describe, expect, it, vi } from "vitest";

import type { PasteStackState } from "@pasteboard-pro/core";

import { createPasteboardState } from "../src/state";
import { createPasteStackController } from "../src/paste-stack-controller";

const selectedIds = Array.from({ length: 100 }, (_, index) =>
  `mixed-${String(index).padStart(3, "0")}`,
);

function createHarness(options: {
  readonly supportsGlobalQueue?: boolean;
  readonly saved?: (snapshot: PasteStackState) => PasteStackState | undefined | Promise<PasteStackState | undefined>;
  readonly initialStack?: PasteStackState;
  readonly showSeq?: number;
} = {}) {
  const state = createPasteboardState({
    items: [],
    selection: { selected: selectedIds },
    ...(options.initialStack === undefined ? {} : { pasteStack: options.initialStack }),
  });
  const statuses: string[] = [];
  const closeShelf = vi.fn();
  const saveStack = vi.fn(async (snapshot: PasteStackState) =>
    options.saved === undefined
      ? structuredClone(snapshot)
      : options.saved(snapshot),
  );
  const controller = createPasteStackController({
    state: {
      get pasteStack() {
        return state.pasteStack;
      },
      selectionPasteQueue: () => state.selectionPasteQueue(),
      dispatchPasteStack: action => state.dispatchPasteStack(action),
      setPasteStack: pasteStack => state.setPasteStack(pasteStack),
      clearSelection: () => state.clearSelection(),
    },
    saveStack,
    captureSession: () => ({ showSeq: options.showSeq, isCurrent: () => true }),
    reportStatus: message => statuses.push(message),
    closeShelf,
    supportsGlobalQueue: options.supportsGlobalQueue ?? true,
  });
  return { state, statuses, closeShelf, saveStack, controller };
}

describe("paste stack controller", () => {
  it("passes the captured show sequence to selection, rollback and clear writes", async () => {
    const previous = { direction: "forward" as const, itemIds: ["previous"] };
    const { controller, saveStack } = createHarness({ initialStack: previous, showSeq: 7 });
    saveStack.mockRejectedValueOnce(new Error("write failed"));

    await expect(controller.startSelection()).resolves.toBe(false);
    await controller.clearSelection();
    expect(saveStack).toHaveBeenNthCalledWith(1, { ...previous, itemIds: selectedIds }, 7);
    expect(saveStack).toHaveBeenNthCalledWith(2, previous, 7);
    expect(saveStack).toHaveBeenNthCalledWith(3, { ...previous, itemIds: [] }, 7);
  });
  it("only closes after all 100 mixed selected IDs are persisted", async () => {
    const harness = createHarness({
      initialStack: { direction: "reverse", itemIds: ["previous"] },
    });

    await expect(harness.controller.startSelection()).resolves.toBe(true);

    expect(harness.saveStack).toHaveBeenCalledTimes(1);
    expect(harness.saveStack.mock.calls[0]?.[0]).toEqual({
      direction: "reverse",
      itemIds: selectedIds,
    });
    expect(harness.state.pasteStack).toEqual({
      direction: "reverse",
      itemIds: selectedIds,
    });
    expect(harness.statuses).toEqual(["已按选择顺序生成 100 项粘贴队列"]);
    expect(harness.closeShelf).toHaveBeenCalledOnce();
  });

  it.each([
    ["no response", async () => undefined],
    ["dropped entries", async (snapshot: PasteStackState) => ({
      ...snapshot,
      itemIds: snapshot.itemIds.slice(0, 1),
    })],
    ["changed order", async (snapshot: PasteStackState) => ({
      ...snapshot,
      itemIds: [...snapshot.itemIds].reverse(),
    })],
    ["persistence rejection", async () => { throw new Error("database unavailable"); }],
  ] as const)("keeps the shelf open and restores the old queue after %s", async (_label, saved) => {
    const initialStack = { direction: "forward" as const, itemIds: ["previous"] };
    const harness = createHarness({
      initialStack,
      saved: vi.fn()
        .mockImplementationOnce(saved)
        .mockResolvedValueOnce(initialStack),
    });

    await expect(harness.controller.startSelection()).resolves.toBe(false);

    expect(harness.closeShelf).not.toHaveBeenCalled();
    expect(harness.saveStack).toHaveBeenCalledTimes(2);
    expect(harness.saveStack.mock.calls[1]?.[0]).toEqual(initialStack);
    expect(harness.state.pasteStack).toEqual(initialStack);
    expect(harness.statuses.at(-1)).toMatch(/队列|数据库|保存/);
  });

  it.each(["reject", "resolve", "external", "same session"])('ignores obsolete saves: %s', async (scenario) => {
    const harness = createHarness({ initialStack: { direction: "forward", itemIds: ["previous"] } });
    const { controller, state, saveStack, statuses, closeShelf } = harness;
    const apply = vi.spyOn(state, "setPasteStack");
    let resolve!: (value: PasteStackState) => void;
    let reject!: (error: Error) => void;
    saveStack.mockReturnValueOnce(new Promise((done, fail) => { resolve = done; reject = fail; }));
    const first = controller.startSelection();
    await Promise.resolve();
    expect(saveStack).toHaveBeenCalledOnce();
    if (scenario !== "same session") controller.invalidatePending();
    const clear = scenario === "reject" || scenario === "same session" ? controller.clearSelection() : undefined;
    if (scenario === "same session") {
      expect(saveStack).toHaveBeenNthCalledWith(2, { direction: "forward", itemIds: [] });
    }
    if (scenario === "external") state.setPasteStack({ direction: "reverse", itemIds: ["external"] });
    apply.mockClear();
    if (scenario === "reject") reject(new Error("obsolete failure"));
    else resolve(saveStack.mock.calls[0]![0]);
    await expect(first).resolves.toBe(false);
    await clear;
    expect(statuses).toEqual([]);
    expect(closeShelf).not.toHaveBeenCalled();
    expect(saveStack).toHaveBeenCalledTimes(clear ? 2 : 1);
    expect(apply).toHaveBeenCalledTimes(clear ? 1 : 0);
    if (clear) {
      expect(saveStack.mock.calls[1]![0].itemIds).toEqual([]);
      expect(state.pasteStack.itemIds).toEqual([]);
    }
    if (scenario === "external") expect(state.pasteStack.itemIds).toEqual(["external"]);
  });

  it("does not simulate a rapid per-item paste on platforms without global queue", async () => {
    const harness = createHarness({ supportsGlobalQueue: false });

    await expect(harness.controller.startSelection()).resolves.toBe(false);

    expect(harness.saveStack).not.toHaveBeenCalled();
    expect(harness.closeShelf).not.toHaveBeenCalled();
    expect(harness.statuses).toContain("当前平台暂不支持逐项粘贴队列，请分次选择粘贴");
  });

  it("keeps the shelf open and rolls back when monitor readiness verification fails", async () => {
    const state = createPasteboardState({
      items: [],
      selection: { selected: selectedIds.slice(0, 2) },
    });
    const statuses: string[] = [];
    const closeShelf = vi.fn();
    const saveStack = vi.fn(async (snapshot: PasteStackState) => structuredClone(snapshot));
    const verifyMonitorReady = vi.fn(async () => ({
      ready: false as const,
      reason: "quartz-missing",
      message: "缺少 macOS Quartz (PyObjC) 运行时，无法启动全局粘贴队列监听",
    }));
    const controller = createPasteStackController({
      state: {
        get pasteStack() { return state.pasteStack; },
        selectionPasteQueue: () => state.selectionPasteQueue(),
        dispatchPasteStack: (action) => state.dispatchPasteStack(action),
        setPasteStack: (pasteStack) => state.setPasteStack(pasteStack),
        clearSelection: () => state.clearSelection(),
      },
      saveStack,
      verifyMonitorReady,
      reportStatus: (message) => statuses.push(message),
      closeShelf,
      supportsGlobalQueue: true,
    });

    await expect(controller.startSelection()).resolves.toBe(false);
    expect(closeShelf).not.toHaveBeenCalled();
    expect(verifyMonitorReady).toHaveBeenCalledOnce();
    expect(saveStack).toHaveBeenCalledTimes(2);
    expect(saveStack.mock.calls[1]?.[0].itemIds).toEqual([]);
    expect(state.pasteStack.itemIds).toEqual([]);
    expect(statuses.at(-1)).toContain("Quartz");
  });
});
