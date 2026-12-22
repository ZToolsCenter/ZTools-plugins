import { defineComponent, h, nextTick, shallowRef, type Component } from "vue";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createDomEnvironment, createSfcLoader, type FakeElement } from "./shelf-reuse-sfc-harness";

let loader: Awaited<ReturnType<typeof createSfcLoader>>;
let PasteCard: Component;
let mounted: { unmount(): void } | undefined;

beforeAll(async () => {
  loader = await createSfcLoader();
  PasteCard = await loader.load("/src/components/PasteCard.vue");
});

afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await loader.close();
});

// Preload bridge response consumed by the real batched thumbnail loader.
type Thumbnail = {
  itemId: string;
  dataBase64: string;
  mediaType: string;
  originalWidth?: number;
  originalHeight?: number;
};

/**
 * Mount a single reusable card with a reactive image identity.
 * @example const { host } = mountCard("image", async () => []);
 */
function mountCard(id: string, getItemThumbnails: (ids: string[]) => Promise<Thumbnail[]>) {
  const prepareNativeFileDrag = vi.fn(async () => false);
  const env = createDomEnvironment({ getItemThumbnails, prepareNativeFileDrag });
  const item = shallowRef({ id, kind: "image", payload: { revision: "r1" } });

  const { app, host } = env.mount(defineComponent({
    setup: () => () => h(PasteCard, {
      item: item.value,
      pinboards: [],
      selected: false,
      index: 0,
      reorderActive: false,
      reorderHidden: false,
      reorderShift: 0,
    }),
  }));

  mounted = app;
  return { host, item, prepareNativeFileDrag };
}

/**
 * Deliver the browser's smaller thumbnail dimensions to the rendered image.
 * @example await fireImageLoad(host);
 */
async function fireImageLoad(host: FakeElement): Promise<void> {
  await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
  const image = host.querySelector("img")!;

  Object.assign(image, { naturalWidth: 640, naturalHeight: 480 });
  image.dispatchEvent(new Event("load"));
  await nextTick();
}

describe("PasteCard image dimensions", () => {
  it("keeps EXIF dimensions on load and resets their priority for the next revision", async () => {
    const thumbnail = { itemId: "exif", mediaType: "image/jpeg", dataBase64: "YQ==" };
    const get = vi.fn(async (): Promise<Thumbnail[]> => [thumbnail]).mockResolvedValueOnce([
      { ...thumbnail, originalWidth: 4000, originalHeight: 3000 },
    ]);
    const { host, item } = mountCard("exif", get);

    await fireImageLoad(host);
    expect(host.querySelector(".kind-meta")?.textContent).toContain("4000×3000");

    item.value = { ...item.value, payload: { revision: "r2" } };
    await nextTick();
    await fireImageLoad(host);
    expect(get).toHaveBeenCalledTimes(2);
    expect(host.querySelector(".kind-meta")?.textContent).toContain("640×480");
  });

  it.each([[0, 3000], [4000, -1]])("uses natural dimensions for invalid preload size %i×%i", async (width, height) => {
    const itemId = `invalid-${width}-${height}`;
    const { host } = mountCard(itemId, async () => [{
      itemId, mediaType: "image/jpeg", dataBase64: "Yg==", originalWidth: width, originalHeight: height,
    }]);

    await fireImageLoad(host);
    expect(host.querySelector(".kind-meta")?.textContent).toContain("640×480");
  });

  it.each(["id", "revision"])("ignores a late thumbnail after only the %s changes", async (change) => {
    const initialId = `initial-${change}`;
    const nextId = change === "id" ? "replacement" : initialId;
    const revision = change === "revision" ? "r2" : "r1";
    let finish!: (results: Thumbnail[]) => void;
    const first = new Promise<Thumbnail[]>((resolve) => { finish = resolve; });
    const current = { itemId: nextId, mediaType: "image/jpeg", dataBase64: "Yw==", originalWidth: 800, originalHeight: 600 };
    const get = vi.fn(async (): Promise<Thumbnail[]> => [current]).mockReturnValueOnce(first);
    const { host, item, prepareNativeFileDrag } = mountCard(initialId, get);

    await vi.waitFor(() => expect(get).toHaveBeenCalledWith([initialId]));
    item.value = { ...item.value, id: nextId, payload: { revision } };
    await vi.waitFor(() => expect(host.querySelector(".kind-meta")?.textContent).toContain("800×600"));

    finish([{ ...current, itemId: initialId, dataBase64: "ZA==", originalWidth: 4000, originalHeight: 3000 }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,Yw==");
    expect(host.querySelector(".kind-meta")?.textContent).toContain("800×600");
    expect(prepareNativeFileDrag).toHaveBeenCalledTimes(1);
    expect(prepareNativeFileDrag).toHaveBeenCalledWith(nextId);
  });
});
