import { describe, expect, it } from "vitest";

import { ZToolsListOrderStore } from "../preload/list-order-store";

describe("ZTools list order store", () => {
  it("returns empty orders when no preference document exists", async () => {
    const store = new ZToolsListOrderStore({
      async get() { throw { status: 404 }; },
      async put() { return { ok: true }; },
    });

    await expect(store.get()).resolves.toEqual({});
  });

  it("persists independent view orders and retries conflicts", async () => {
    let document: Record<string, unknown> | undefined;
    let conflict = true;
    const store = new ZToolsListOrderStore({
      async get() {
        if (document === undefined) throw { status: 404 };
        return structuredClone(document);
      },
      async put(next) {
        if (conflict) {
          conflict = false;
          throw { status: 409 };
        }
        document = { ...structuredClone(next), _rev: "2-test" };
        return { ok: true };
      },
    });

    await store.put("all", ["item-2", "item-1"]);
    await store.put("smart:image", ["image-2", "image-1"]);
    await expect(store.get()).resolves.toEqual({
      all: ["item-2", "item-1"],
      "smart:image": ["image-2", "image-1"],
    });
  });

  it("deduplicates ids and rejects invalid scopes", async () => {
    let saved: Record<string, unknown> | undefined;
    const store = new ZToolsListOrderStore({
      async get() {
        if (saved === undefined) throw { status: 404 };
        return saved;
      },
      async put(next) {
        saved = next;
        return { ok: true };
      },
    });

    await expect(store.put("pinboard:board-1", ["a", "a", "b"])).resolves.toEqual({
      "pinboard:board-1": ["a", "b"],
    });
    await expect(store.put("unknown", ["a"])).rejects.toThrow(/scope/i);
  });

  it("promotes an item in the all scope without touching pinboard orders", async () => {
    let saved: Record<string, unknown> | undefined;
    const store = new ZToolsListOrderStore({
      async get() {
        if (saved === undefined) throw { status: 404 };
        return structuredClone(saved);
      },
      async put(next) {
        saved = structuredClone(next);
        return { ok: true };
      },
    });

    await store.put("all", ["item-3", "item-2", "item-1"]);
    await store.put("pinboard:board-1", ["item-1", "item-2"]);
    await expect(store.promoteAllScope("item-1")).resolves.toEqual({
      all: ["item-1", "item-3", "item-2"],
      "pinboard:board-1": ["item-1", "item-2"],
    });
    await expect(store.promoteAllScope("item-1")).resolves.toBeUndefined();
    await expect(store.promoteAllScope("missing")).resolves.toBeUndefined();
  });

  it("removes a custom pinboard scope, retries conflicts, and preserves the all scope", async () => {
    let saved: Record<string, unknown> | undefined;
    let conflictOnRemove = true;
    let puts = 0;
    const store = new ZToolsListOrderStore({
      async get() {
        if (saved === undefined) throw { status: 404 };
        return structuredClone(saved);
      },
      async put(next) {
        puts += 1;
        if (
          conflictOnRemove &&
          typeof next.orders === "object" &&
          next.orders !== null &&
          !("pinboard:board-1" in (next.orders as Record<string, unknown>))
        ) {
          conflictOnRemove = false;
          throw { status: 409 };
        }
        saved = { ...structuredClone(next), _rev: `${puts}-test` };
        return { ok: true };
      },
    });

    await expect(store.removeScope("pinboard:missing")).resolves.toEqual({});

    await store.put("all", ["item-1", "item-2"]);
    await store.put("pinboard:board-1", ["item-1"]);
    await store.put("pinboard:board-2", ["item-2"]);
    const putsBeforeNoop = puts;

    await expect(store.removeScope("all")).resolves.toEqual({
      all: ["item-1", "item-2"],
      "pinboard:board-1": ["item-1"],
      "pinboard:board-2": ["item-2"],
    });
    expect(puts).toBe(putsBeforeNoop);

    await expect(store.removeScope("  pinboard:board-1  ")).resolves.toEqual({
      all: ["item-1", "item-2"],
      "pinboard:board-2": ["item-2"],
    });
    await expect(store.get()).resolves.toEqual({
      all: ["item-1", "item-2"],
      "pinboard:board-2": ["item-2"],
    });
    await expect(store.removeScope("invalid-scope")).rejects.toThrow(/scope/i);
  });

  it("prunes orphan pinboard scopes while keeping all and smart scopes and freeing scope quota", async () => {
    const initialOrders: Record<string, string[]> = {
      all: ["item-a"],
      "smart:text": ["item-a"],
      "smart:image": ["img-a"],
    };
    for (let index = 0; index < 255; index += 1) {
      initialOrders[`pinboard:board-${index}`] = [`item-${index}`];
    }
    let saved: Record<string, unknown> = {
      _id: "pasteboard-pro:settings:list-orders",
      _rev: "1-initial",
      type: "pasteboard-pro-list-orders",
      orders: initialOrders,
    };
    let puts = 0;
    const store = new ZToolsListOrderStore({
      async get() {
        return structuredClone(saved);
      },
      async put(next) {
        puts += 1;
        saved = { ...structuredClone(next), _rev: `${puts + 1}-test` };
        return { ok: true };
      },
    });

    await expect(store.put("pinboard:board-new", ["item-new"])).rejects.toThrow(/258/);

    const pruned = await store.pruneScopes(new Set(["board-0", "board-1"]));
    expect(pruned).toEqual({
      all: ["item-a"],
      "smart:text": ["item-a"],
      "smart:image": ["img-a"],
      "pinboard:board-0": ["item-0"],
      "pinboard:board-1": ["item-1"],
    });
    expect(puts).toBe(1);

    await store.pruneScopes(new Set(["board-0", "board-1"]));
    expect(puts).toBe(1);

    await expect(store.put("pinboard:board-new", ["item-new"])).resolves.toMatchObject({
      all: ["item-a"],
      "pinboard:board-0": ["item-0"],
      "pinboard:board-1": ["item-1"],
      "pinboard:board-new": ["item-new"],
    });
  });

  it("frees scope quota via removeScope when the store is at the 258-scope cap", async () => {
    const orders: Record<string, string[]> = { all: ["a"] };
    for (let index = 0; index < 257; index += 1) {
      orders[`pinboard:p-${index}`] = [`item-${index}`];
    }
    let saved: Record<string, unknown> = {
      _id: "pasteboard-pro:settings:list-orders",
      _rev: "1-cap",
      type: "pasteboard-pro-list-orders",
      orders,
    };
    const store = new ZToolsListOrderStore({
      async get() {
        return structuredClone(saved);
      },
      async put(next) {
        saved = { ...structuredClone(next), _rev: "2-cap" };
        return { ok: true };
      },
    });

    await expect(store.put("pinboard:fresh", ["x"])).rejects.toThrow(/258/);
    await store.removeScope("pinboard:p-0");
    await expect(store.put("pinboard:fresh", ["x"])).resolves.toMatchObject({
      all: ["a"],
      "pinboard:fresh": ["x"],
    });
  });
});
