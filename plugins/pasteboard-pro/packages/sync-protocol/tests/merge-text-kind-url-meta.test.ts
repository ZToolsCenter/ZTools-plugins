import { describe, expect, it } from "vitest";

import type { HybridClock, PasteItem } from "../../core/src/index";
import { canonicalJson, mergePasteItem } from "../src/index";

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

describe("mergePasteItem text-family kind reclassification and urlMeta", () => {
  it("merges text-to-url, url-to-text, text-to-color, and rich_text-to-url edits commutatively", () => {
    const cases: Array<Readonly<{
      olderKind: PasteItem["kind"];
      olderText: string;
      newerKind: PasteItem["kind"];
      newerText: string;
    }>> = [
      {
        olderKind: "text",
        olderText: "plain note",
        newerKind: "url",
        newerText: "https://example.com/docs",
      },
      {
        olderKind: "url",
        olderText: "https://example.com/docs",
        newerKind: "text",
        newerText: "converted back to text",
      },
      {
        olderKind: "text",
        olderText: "brand blue",
        newerKind: "color",
        newerText: "#3366FF",
      },
      {
        olderKind: "rich_text",
        olderText: "formatted",
        newerKind: "url",
        newerText: "https://pasteboard.pro",
      },
      {
        olderKind: "html",
        olderText: "<p>hi</p>",
        newerKind: "color",
        newerText: "rgb(12, 34, 56)",
      },
    ];

    for (const testCase of cases) {
      const older = pasteItem({
        kind: testCase.olderKind,
        payload: { revision: "rev-old", text: testCase.olderText },
        fieldClocks: { payload: clock(10, 0, "dev-a") },
      });
      const newer = pasteItem({
        kind: testCase.newerKind,
        payload: { revision: "rev-new", text: testCase.newerText },
        fieldClocks: { payload: clock(20, 0, "dev-b") },
      });

      const mergedAB = mergePasteItem(older, newer);
      const mergedBA = mergePasteItem(newer, older);

      expect(mergedAB.kind).toBe(testCase.newerKind);
      expect(mergedAB.payload.text).toBe(testCase.newerText);
      expect(mergedBA).toEqual(mergedAB);
    }
  });

  it("resolves equal-clock text refinement to the more specific text-family kind commutatively", () => {
    const legacyText = pasteItem({
      kind: "text",
      payload: { revision: "rev-1", text: "https://example.com" },
      fieldClocks: { payload: clock(10, 0, "dev-a") },
    });
    const refinedUrl = pasteItem({
      kind: "url",
      payload: { revision: "rev-1", text: "https://example.com" },
      fieldClocks: { payload: clock(10, 0, "dev-a") },
    });

    expect(mergePasteItem(legacyText, refinedUrl).kind).toBe("url");
    expect(mergePasteItem(refinedUrl, legacyText).kind).toBe("url");
  });

  it("rejects conflicting non-text kinds at an equal clock", () => {
    const asUrl = pasteItem({
      kind: "url",
      fieldClocks: { payload: clock(10, 0, "shared") },
    });
    const asColor = pasteItem({
      kind: "color",
      fieldClocks: { payload: clock(10, 0, "shared") },
    });

    expect(() => mergePasteItem(asUrl, asColor)).toThrow(RangeError);
    expect(() => mergePasteItem(asColor, asUrl)).toThrow(RangeError);
  });

  it("still rejects incompatible media-kind mismatches even with distinct payload clocks", () => {
    const pairs: Array<[PasteItem["kind"], PasteItem["kind"]]> = [
      ["image", "text"],
      ["image", "url"],
      ["pdf", "text"],
      ["files", "color"],
      ["image", "pdf"],
    ];

    for (const [leftKind, rightKind] of pairs) {
      const left = pasteItem({
        kind: leftKind,
        payload: { revision: "rev-1", text: "a" },
        fieldClocks: { payload: clock(10, 0, "dev-a") },
      });
      const right = pasteItem({
        kind: rightKind,
        payload: { revision: "rev-2", text: "b" },
        fieldClocks: { payload: clock(20, 0, "dev-b") },
      });

      expect(() => mergePasteItem(left, right)).toThrow(RangeError);
      expect(() => mergePasteItem(right, left)).toThrow(RangeError);
    }
  });

  it("preserves and deep-clones payload.urlMeta during merge", () => {
    const older = pasteItem({
      kind: "url",
      payload: { revision: "rev-1", text: "https://example.com" },
      fieldClocks: { payload: clock(10, 0, "dev-a") },
    });
    const newer = pasteItem({
      kind: "url",
      payload: {
        revision: "rev-2",
        text: "https://example.com",
        urlMeta: {
          title: "Example Domain",
          favicon: "data:image/png;base64,AA==",
          hostname: "example.com",
        },
      },
      fieldClocks: { payload: clock(20, 0, "dev-b") },
    });

    const merged = mergePasteItem(older, newer);
    expect(merged.payload.urlMeta).toEqual({
      title: "Example Domain",
      favicon: "data:image/png;base64,AA==",
      hostname: "example.com",
    });
    expect(mergePasteItem(newer, older)).toEqual(merged);
    expect(() => canonicalJson(merged)).not.toThrow();

    merged.payload.urlMeta!.title = "Mutated";
    expect(newer.payload.urlMeta?.title).toBe("Example Domain");
  });

  it("merges same-revision urlMeta enrichment when payload clock advances and rejects equal-clock conflicts", () => {
    const base = pasteItem({
      kind: "url",
      payload: { revision: "rev-same", text: "https://example.com" },
      fieldClocks: { payload: clock(10, 0, "dev-a") },
    });
    const enriched = pasteItem({
      kind: "url",
      payload: {
        revision: "rev-same",
        text: "https://example.com",
        urlMeta: { title: "Example", hostname: "example.com" },
      },
      fieldClocks: { payload: clock(20, 1, "dev-b") },
    });

    const merged = mergePasteItem(base, enriched);
    expect(merged.payload.urlMeta).toEqual({
      title: "Example",
      hostname: "example.com",
    });
    expect(mergePasteItem(enriched, base)).toEqual(merged);

    const conflicting = pasteItem({
      kind: "url",
      payload: {
        revision: "rev-same",
        text: "https://example.com",
        urlMeta: { title: "Different", hostname: "example.com" },
      },
      fieldClocks: { payload: clock(20, 1, "dev-b") },
    });
    expect(() => mergePasteItem(enriched, conflicting)).toThrow(RangeError);
    expect(() => mergePasteItem(conflicting, enriched)).toThrow(RangeError);
  });

  it("strips undefined optional urlMeta properties so merged items stay canonical-JSON safe", () => {
    const withUndefined = pasteItem({
      kind: "url",
      payload: {
        revision: "rev-1",
        text: "https://example.com",
        urlMeta: { title: "Example", favicon: undefined, hostname: undefined },
      },
      fieldClocks: { payload: clock(10, 0, "dev-a") },
    });
    const withoutUndefined = pasteItem({
      kind: "url",
      payload: {
        revision: "rev-1",
        text: "https://example.com",
        urlMeta: { title: "Example" },
      },
      fieldClocks: { payload: clock(10, 0, "dev-a") },
    });

    const merged = mergePasteItem(withUndefined, withoutUndefined);
    expect(merged.payload.urlMeta).toEqual({ title: "Example" });
    expect(Object.hasOwn(merged.payload.urlMeta!, "favicon")).toBe(false);
    expect(() => canonicalJson(merged)).not.toThrow();
  });
});
