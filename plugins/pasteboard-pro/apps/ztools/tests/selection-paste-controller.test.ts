import { describe, expect, it, vi } from "vitest";
import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import { createSelectionPasteController, type SelectionPasteDependencies } from "../src/selection-paste-controller";

function setup(overrides: Partial<SelectionPasteDependencies> = {}) {
  const dependencies: SelectionPasteDependencies = {
    captureSession: () => ({ generation: 0, showSeq: 1, isCurrent: () => true }),
    resolveItem: async id => historyFixture.find(item => item.id === id),
    pasteSingle: vi.fn(async () => undefined),
    pasteContent: vi.fn(async () => ({ status: "pasted" })),
    reportStatus: vi.fn(), showNotice: vi.fn(), closeShelf: vi.fn(),
    ...overrides,
  };
  return { dependencies, controller: createSelectionPasteController(dependencies) };
}
const text = historyFixture.find(item => item.kind === "text")!;
const image = historyFixture.find(item => item.kind === "image")!;

describe("selection paste orchestration", () => {
  it("requires a queue for mixed records before any clipboard write", async () => {
    const { dependencies: d, controller } = setup();
    await controller.paste([text.id, image.id]);
    expect(d.showNotice).toHaveBeenCalledWith({ kind: "mixed", itemIds: [text.id, image.id] });
    expect(d.pasteSingle).not.toHaveBeenCalled();
    expect(d.pasteContent).not.toHaveBeenCalled();
    expect(d.closeShelf).not.toHaveBeenCalled();
  });

  it("retains an unavailable selection instead of partially pasting remaining records", async () => {
    const { dependencies: d, controller } = setup();
    await controller.paste([text.id, "expired-record"]);
    expect(d.showNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: "error", message: expect.stringContaining("1 项") }));
    expect(d.pasteSingle).not.toHaveBeenCalled();
    expect(d.pasteContent).not.toHaveBeenCalled();
    expect(d.closeShelf).not.toHaveBeenCalled();
  });

  it("rejects a lookup result for a different record", async () => {
    const { dependencies: d, controller } = setup({ resolveItem: async () => image });
    await controller.paste([text.id]);
    expect(d.showNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
    expect(d.pasteSingle).not.toHaveBeenCalled();
  });

  it("coalesces repeated Enter while resolving a selection", async () => {
    let resolve!: (value: unknown) => void;
    const { dependencies: d, controller } = setup({ resolveItem: () => new Promise(done => { resolve = done; }) });
    const first = controller.paste([text.id]);
    await controller.paste([text.id]);
    resolve(text);
    await first;
    expect(d.pasteSingle).toHaveBeenCalledExactlyOnceWith(text.id, false);
  });

  it("keeps the shelf open and exposes an error if combined paste is unavailable", async () => {
    const other = { ...text, id: "second-text" };
    const { dependencies: d, controller } = setup({
      resolveItem: async id => id === text.id ? text : other,
      pasteContent: vi.fn(async () => undefined),
    });
    await controller.paste([text.id, other.id]);
    expect(d.showNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
    expect(d.closeShelf).not.toHaveBeenCalled();
  });

  it.each(["lookup", "ack", "rejection"])("does not paste on a stale or rejected %s", async (stage) => {
    const other = { ...text, id: "other" };
    let active = true;
    const hide = vi.fn(async () => {
      if (stage === "ack") active = false;
      return stage !== "rejection";
    });
    const { controller, dependencies } = setup({
      captureSession: () => ({ generation: 1, showSeq: 1, isCurrent: () => active }),
      resolveItem: async (id) => {
        if (stage === "lookup") active = false;
        return id === text.id ? text : other;
      },
      hideBeforePasteContent: hide,
    });
    await controller.paste([text.id, other.id]);
    expect(hide).toHaveBeenCalledTimes(stage === "lookup" ? 0 : 1);
    expect(dependencies.pasteContent).not.toHaveBeenCalled();
    expect(dependencies.closeShelf).not.toHaveBeenCalled();
  });

  it("keeps plain-text mode from looping over binary mixed selections", async () => {
    const { dependencies: d, controller } = setup();
    await controller.paste([text.id, image.id], true);
    expect(d.showNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: "mixed" }));
    expect(d.pasteSingle).not.toHaveBeenCalled();
  });

  it("hides warm shelf before combined pasteContent and avoids showing post-hide error notices", async () => {
    const other = { ...text, id: "second-text" };
    const order: string[] = [];
    const { dependencies: d, controller } = setup({
      resolveItem: async id => id === text.id ? text : other,
      hideBeforePasteContent: vi.fn(async () => {
        order.push("hide");
        return true;
      }),
      pasteContent: vi.fn(async () => {
        order.push("pasteContent");
        return { status: "pasted" };
      }),
    });
    await controller.paste([text.id, other.id]);
    expect(order).toEqual(["hide", "pasteContent"]);
    expect(d.closeShelf).not.toHaveBeenCalled();

    const failing = setup({
      resolveItem: async id => id === text.id ? text : other,
      hideBeforePasteContent: vi.fn(async () => true),
      pasteContent: vi.fn(async () => undefined),
    });
    await failing.controller.paste([text.id, other.id]);
    expect(failing.dependencies.showNotice).not.toHaveBeenCalled();
    expect(failing.dependencies.reportStatus).toHaveBeenCalledWith("粘贴服务暂不可用，请重试。");
  });
});
