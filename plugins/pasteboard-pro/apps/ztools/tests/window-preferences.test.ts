import { describe, expect, it } from "vitest";

import {
  defaultWindowPreferences,
  ZToolsWindowPreferencesStore,
} from "../preload/window-preferences";

describe("ZTools window preferences", () => {
  it("defaults to the bottom edge when no local setting exists", async () => {
    const store = new ZToolsWindowPreferencesStore({
      async get() { throw { status: 404 }; },
      async put() { return { ok: true }; },
    });

    await expect(store.get()).resolves.toEqual(defaultWindowPreferences);
  });

  it("persists a four-edge dock preference and retries conflicts", async () => {
    let document: Record<string, unknown> | undefined;
    let conflict = true;
    const store = new ZToolsWindowPreferencesStore({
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

    await store.put({
      dockEdge: "left",
      uiVersion: "classic",
      multiPasteMode: "queue",
      theme: defaultWindowPreferences.theme,
    });
    await expect(store.get()).resolves.toEqual({
      dockEdge: "left",
      uiVersion: "classic",
      multiPasteMode: "queue",
      theme: defaultWindowPreferences.theme,
    });
  });

  it("migrates an existing dock-only preference to batch multi-paste", async () => {
    const store = new ZToolsWindowPreferencesStore({
      async get() {
        return { settings: { dockEdge: "top" } };
      },
      async put() { return { ok: true }; },
    });

    await expect(store.get()).resolves.toEqual({
      dockEdge: "top",
      uiVersion: "modern",
      multiPasteMode: "batch",
      theme: defaultWindowPreferences.theme,
    });
  });

  it("defaults invalid saved UI versions to the modern interface", async () => {
    const store = new ZToolsWindowPreferencesStore({
      async get() {
        return { settings: { ...defaultWindowPreferences, uiVersion: "unknown" } };
      },
      async put() { return { ok: true }; },
    });

    await expect(store.get()).resolves.toEqual(defaultWindowPreferences);
  });

  it("persists fetchUrlMetadata preference when set", async () => {
    let document: Record<string, unknown> | undefined;
    const store = new ZToolsWindowPreferencesStore({
      async get() {
        if (document === undefined) throw { status: 404 };
        return structuredClone(document);
      },
      async put(next) {
        document = { ...structuredClone(next), _rev: "1-test" };
        return { ok: true };
      },
    });

    await store.put({
      ...defaultWindowPreferences,
      fetchUrlMetadata: false,
    });
    await expect(store.get()).resolves.toEqual({
      ...defaultWindowPreferences,
      fetchUrlMetadata: false,
    });
  });

  it("persists floating dock preference alongside the four docked edges", async () => {
    let document: Record<string, unknown> | undefined;
    const store = new ZToolsWindowPreferencesStore({
      async get() {
        if (document === undefined) throw { status: 404 };
        return structuredClone(document);
      },
      async put(next) {
        document = { ...structuredClone(next), _rev: "1-test" };
        return { ok: true };
      },
    });

    await store.put({
      ...defaultWindowPreferences,
      dockEdge: "floating",
    });
    await expect(store.get()).resolves.toEqual({
      ...defaultWindowPreferences,
      dockEdge: "floating",
    });
  });

  it("rejects invalid persisted and requested edges safely", async () => {
    const store = new ZToolsWindowPreferencesStore({
      async get() {
        return { settings: { dockEdge: "center" } };
      },
      async put() { return { ok: true }; },
    });

    await expect(store.get()).resolves.toEqual(defaultWindowPreferences);
    await expect(
      store.put({ dockEdge: "center" } as never),
    ).rejects.toThrow(/top, bottom, left, right, or floating/i);
    await expect(
      store.put({ ...defaultWindowPreferences, uiVersion: "next" } as never),
    ).rejects.toThrow(/modern or classic/i);
  });
});
