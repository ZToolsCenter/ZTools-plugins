import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { nextTick } from "vue";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeHostClipboardItem } from "../preload/clipboard-host-normalization";
import {
  createTextItem,
  updateTextItem,
} from "../preload/clipboard-record-commands";
import { MAX_CLIPBOARD_TEXT_BYTES } from "../preload/clipboard-record-codec";
import type {
  CanonicalClipboardRecord,
  ClipboardCommandPort,
} from "../preload/clipboard-store-types";
import { localizeMirroredImage } from "../preload/mirrored-image";
import { validateOcrRequest } from "../preload/ocr";
import {
  deleteManagedSyncBlobFile,
  writeVerifiedSyncBlobFile,
} from "../preload/sync-blob-files";
import {
  backgroundImageFingerprint,
  clearRawBackgroundImage,
  getRawBackgroundImage,
  saveRawBackgroundImage,
} from "../src/raw-image-cache";
import {
  createDomEnvironment,
  createSfcLoader,
  type FakeElement,
} from "./shelf-reuse-sfc-harness";

function makeCommandPort(): Readonly<{
  port: ClipboardCommandPort;
  records: Map<string, CanonicalClipboardRecord>;
}> {
  const records = new Map<string, CanonicalClipboardRecord>();
  let now = 1_790_000_000_000;
  const port: ClipboardCommandPort = {
    deviceId: "device-test",
    validTimestamp: () => {
      now += 1_000;
      return now;
    },
    async findRecordByItemId(itemId) {
      return records.get(itemId);
    },
    async listRecords() {
      return [...records.values()];
    },
    async put(record) {
      records.set(record.item.id, structuredClone(record));
    },
  };
  return { port, records };
}

function createFakeIndexedDb() {
  const stores = new Map<string, Map<string, unknown>>();
  const ensureStore = (name: string) => {
    let map = stores.get(name);
    if (map === undefined) {
      map = new Map<string, unknown>();
      stores.set(name, map);
    }
    return map;
  };
  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        (req.onsuccess as (() => void) | null)?.();
      } catch (error) {
        req.error = error;
        (req.onerror as (() => void) | null)?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const fakeIdb = {
    open(_name: string) {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      const db = {
        objectStoreNames: {
          contains: (name: string) => stores.has(name),
        },
        createObjectStore(name: string) {
          ensureStore(name);
        },
        close() {},
        transaction(storeName: string) {
          const map = ensureStore(storeName);
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore() {
              return {
                get: (key: string) => makeRequest(() => structuredClone(map.get(key))),
                put: (value: unknown, key: string) =>
                  makeRequest(() => {
                    map.set(key, structuredClone(value));
                    return key;
                  }),
                delete: (key: string) =>
                  makeRequest(() => {
                    map.delete(key);
                    return undefined;
                  }),
                clear: () =>
                  makeRequest(() => {
                    map.clear();
                    return undefined;
                  }),
                getAllKeys: () => makeRequest(() => [...map.keys()]),
              };
            },
          };
          setTimeout(() => {
            (tx.oncomplete as (() => void) | null)?.();
          }, 0);
          return tx;
        },
      };
      req.result = db;
      queueMicrotask(() => {
        (req.onupgradeneeded as (() => void) | null)?.();
        (req.onsuccess as (() => void) | null)?.();
      });
      return req;
    },
  };
  return { fakeIdb, stores };
}

describe("P2 #22 — preserve meaningful leading/trailing whitespace on create and edit", () => {
  it("preserves Python indentation, template padding, and trailing newlines in createTextItem and updateTextItem", async () => {
    const { port } = makeCommandPort();
    const pythonSnippet = "    def greet(name):\n        return f'Hi {name}'\n\n";
    const created = await createTextItem(port, pythonSnippet);
    expect(created.item.payload.text).toBe(pythonSnippet);
    expect(created.item.title).toBe("def greet(name):");

    const updatedTemplate = "\n  # Header\n    indented: true\n";
    const edited = await updateTextItem(port, created.item.id, updatedTemplate);
    expect(edited.item.payload.text).toBe(updatedTemplate);
    expect(edited.item.payload.revision).not.toBe(created.item.payload.revision);

    // Changing only leading/trailing whitespace updates payload revision and text
    const whitespaceOnlyChange = ` ${updatedTemplate} `;
    const editedAgain = await updateTextItem(port, created.item.id, whitespaceOnlyChange);
    expect(editedAgain.item.payload.text).toBe(whitespaceOnlyChange);
    expect(editedAgain.item.payload.revision).not.toBe(edited.item.payload.revision);

    // Whitespace-only strings are still rejected as empty
    await expect(createTextItem(port, "   \n\t  ")).rejects.toThrow(/empty/i);
    await expect(updateTextItem(port, created.item.id, "  \r\n  ")).rejects.toThrow(/1 byte to 10 MiB/);

    // Byte limits are measured on the untrimmed original text
    const overLimitViaWhitespace = " ".repeat(16) + "a".repeat(MAX_CLIPBOARD_TEXT_BYTES - 8);
    await expect(createTextItem(port, overLimitViaWhitespace)).rejects.toThrow("10 MiB");
    await expect(updateTextItem(port, created.item.id, overLimitViaWhitespace)).rejects.toThrow("10 MiB");
  });
});

describe("P2 #26 — GIF / HEIC / HEIF / TIFF / BMP media normalization, blob persistence, and OCR", () => {
  it.each([
    ["photo.gif", "image/gif", ".gif"],
    ["photo.heic", "image/heic", ".heic"],
    ["photo.heif", "image/heif", ".heif"],
    ["scan.tif", "image/tiff", ".tiff"],
    ["scan.tiff", "image/tiff", ".tiff"],
    ["bitmap.bmp", "image/bmp", ".bmp"],
  ])("normalizes %s as %s, stores with %s extension, passes OCR validation, and deletes cleanly", async (fileName, mediaType, expectedExt) => {
    const tempDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "pasteboard-p26-")));
    try {
      const sourcePath = path.join(tempDir, fileName);
      const record = normalizeHostClipboardItem(
        { id: `img-${fileName}`, type: "image", timestamp: 1_790_000_000_000, imagePath: sourcePath },
        "device-media",
      );
      expect(record).not.toBeNull();
      expect(record!.item.payload.mediaType).toBe(mediaType);

      const blobRoot = path.join(tempDir, "blobs");
      const bytes = new Uint8Array([1, 2, 3, 4, fileName.length]);
      const localized = await localizeMirroredImage(record!, {
        readFile: async (filePath) => (filePath === sourcePath ? bytes : new Uint8Array(await readFile(filePath))),
        storeLocalBlob: async (data, type) => {
          const written = await writeVerifiedSyncBlobFile(blobRoot, data, type);
          return { id: `blob-${written.digest}`, imagePath: written.filePath, blobBytes: written.byteLength };
        },
      });

      expect(localized.origin.imagePath?.endsWith(expectedExt)).toBe(true);
      expect(validateOcrRequest({ requestId: "ocr-1", imagePath: localized.origin.imagePath! })).toEqual({
        requestId: "ocr-1",
        imagePath: localized.origin.imagePath,
      });

      await deleteManagedSyncBlobFile(
        { blobId: localized.origin.pluginBlobId!, filePath: localized.origin.imagePath! },
        [blobRoot],
        async () => false,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("P2 #27 & #22 UI — raw-image-cache, BackgroundImageControl, and TextEditor", () => {
  let loader: Awaited<ReturnType<typeof createSfcLoader>>;

  beforeAll(async () => {
    loader = await createSfcLoader();
  }, 30_000);

  afterAll(async () => {
    await loader.close();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("binds cached raw background images to saved background fingerprints and evicts oldest beyond cap", async () => {
    const { fakeIdb, stores } = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeIdb);

    const savedA = "data:image/png;base64,SAVED_A";
    const savedB = "data:image/png;base64,SAVED_B";
    const savedC = "data:image/png;base64,SAVED_C";
    const savedD = "data:image/png;base64,SAVED_D";
    const syncedRemote = "data:image/png;base64,SYNCED_FROM_OTHER_DEVICE";

    // Pre-seed legacy unbound entry to verify it is never returned for a fingerprinted lookup
    stores.set("theme-assets", new Map([["raw-background-image", "data:image/png;base64,LEGACY"]]));
    await expect(getRawBackgroundImage(savedA)).resolves.toBeUndefined();

    await saveRawBackgroundImage("data:image/png;base64,RAW_A", { rotation: 90, ratioOption: "1:1", crop: { x: 0, y: 0, width: 1, height: 1 }, outputWidth: 640 }, savedA);
    const cachedA = await getRawBackgroundImage(savedA);
    expect(cachedA?.rawImageDataUrl).toBe("data:image/png;base64,RAW_A");
    expect(cachedA?.backgroundFingerprint).toBe(backgroundImageFingerprint(savedA));
    expect(cachedA?.editState?.rotation).toBe(90);

    // Synced image with different fingerprint never opens A's raw image
    await expect(getRawBackgroundImage(syncedRemote)).resolves.toBeUndefined();

    // Storing B preserves A (distinct fingerprint keys)
    await saveRawBackgroundImage("data:image/png;base64,RAW_B", undefined, savedB);
    expect((await getRawBackgroundImage(savedA))?.rawImageDataUrl).toBe("data:image/png;base64,RAW_A");
    expect((await getRawBackgroundImage(savedB))?.rawImageDataUrl).toBe("data:image/png;base64,RAW_B");

    // LRU cap of 3 prunes oldest entry
    await new Promise((r) => setTimeout(r, 5));
    await saveRawBackgroundImage("data:image/png;base64,RAW_C", undefined, savedC);
    await new Promise((r) => setTimeout(r, 5));
    await saveRawBackgroundImage("data:image/png;base64,RAW_D", undefined, savedD);
    expect(stores.get("theme-assets")?.size).toBe(3);

    await clearRawBackgroundImage(savedD);
    await expect(getRawBackgroundImage(savedD)).resolves.toBeUndefined();
  });

  it("keeps newly selected raw image as draft on cancel and resets cache on external modelValue sync", async () => {
    const { fakeIdb } = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeIdb);

    const savedA = "data:image/png;base64,CROPPED_A";
    const rawA = "data:image/png;base64,RAW_A";
    const rawB = "data:image/png;base64,RAW_B";
    const syncedC = "data:image/png;base64,SYNCED_C";
    const editStateA = {
      rotation: 90 as const,
      ratioOption: "16:9",
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      outputWidth: 1280,
    };
    await saveRawBackgroundImage(rawA, editStateA, savedA);

    class FakeFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      readAsDataURL(file: { _dataUrl: string }) {
        queueMicrotask(() => {
          this.result = file._dataUrl;
          this.onload?.();
        });
      }
      abort() {}
    }
    vi.stubGlobal("FileReader", FakeFileReader);

    const { mount } = createDomEnvironment();
    const BackgroundImageControl = await loader.load("/src/components/BackgroundImageControl.vue");
    const updates: string[] = [];
    const { vm, host } = mount(BackgroundImageControl, {
      modelValue: savedA,
      "onUpdate:modelValue": (value: string) => updates.push(value),
    });

    // 1. User selects a new file B -> editor opens with rawB -> user cancels
    const fileInput = host.querySelector("input") as FakeElement & { files?: unknown[] };
    fileInput.files = [{ size: 128, type: "image/png", _dataUrl: rawB }];
    fileInput.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();

    const setupState = (vm as unknown as { $: { setupState: Record<string, unknown> } }).$.setupState;
    expect(setupState.editingImage).toBe(rawB);

    // Cancel crop editor
    await (setupState.closeEditor as () => Promise<void>)();
    await nextTick();
    expect(setupState.editingImage).toBeUndefined();
    expect(updates).toEqual([]);

    // IndexedDB cache for savedA is completely untouched, and editExisting still opens rawA!
    expect((await getRawBackgroundImage(savedA))?.rawImageDataUrl).toBe(rawA);
    await (setupState.editExisting as () => Promise<void>)();
    await nextTick();
    expect(setupState.editingImage).toBe(rawA);
    expect(setupState.editingState).toEqual(editStateA);

    // 2. Confirming applyImage for B binds rawB to croppedB while preserving savedA's cache
    const croppedB = "data:image/png;base64,CROPPED_B";
    const editStateB = {
      rotation: 180 as const,
      ratioOption: "1:1",
      crop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
      outputWidth: 800,
    };
    fileInput.files = [{ size: 128, type: "image/png", _dataUrl: rawB }];
    fileInput.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    (setupState.applyImage as (dataUrl: string, state: typeof editStateB) => void)(croppedB, editStateB);
    await new Promise((r) => setTimeout(r, 10));
    await nextTick();
    expect(updates).toEqual([croppedB]);
    expect((await getRawBackgroundImage(croppedB))?.rawImageDataUrl).toBe(rawB);
    expect((await getRawBackgroundImage(croppedB))?.editState).toEqual(editStateB);
    expect((await getRawBackgroundImage(savedA))?.rawImageDataUrl).toBe(rawA);

    // 3. When another device syncs a brand new background C, editing C falls back to syncedC (not rawA/rawB)
    const { vm: vmSynced } = mount(BackgroundImageControl, { modelValue: syncedC });
    const syncedSetup = (vmSynced as unknown as { $: { setupState: Record<string, unknown> } }).$.setupState;
    await (syncedSetup.editExisting as () => Promise<void>)();
    await nextTick();
    expect(syncedSetup.editingImage).toBe(syncedC);
    expect(syncedSetup.editingState).toBeUndefined();
  });

  it("TextEditor blocks whitespace-only submit and emits raw untrimmed text on valid submit", async () => {
    const { mount } = createDomEnvironment();
    const TextEditor = await loader.load("/src/components/TextEditor.vue");
    const savedPayloads: Array<{ title: string; text: string }> = [];
    const { host } = mount(TextEditor, {
      mode: "create",
      title: "",
      text: "   \n  ",
      saving: false,
      onSave: (payload: { title: string; text: string }) => savedPayloads.push(payload),
    });

    const form = host.querySelector("form")!;
    form.dispatchEvent(new Event("submit"));
    expect(savedPayloads).toEqual([]);

    const indented = "    if True:\n        pass\n";
    const { host: hostValid } = mount(TextEditor, {
      mode: "edit",
      title: "Python",
      text: indented,
      saving: false,
      onSave: (payload: { title: string; text: string }) => savedPayloads.push(payload),
    });
    hostValid.querySelector("form")!.dispatchEvent(new Event("submit"));
    expect(savedPayloads).toEqual([{ title: "Python", text: indented }]);
  });
});
