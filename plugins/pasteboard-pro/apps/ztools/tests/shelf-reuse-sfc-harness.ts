import { fileURLToPath } from "node:url";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import vue from "@vitejs/plugin-vue";
import { createRenderer, type Component } from "vue";
import { vi } from "vitest";

export class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument | null = null;
  textContent = "";
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  contains(other: unknown): boolean {
    if (!(other instanceof FakeNode)) return false;
    let cur: FakeNode | null = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class FakeClassList {
  private readonly set = new Set<string>();
  add(...names: string[]) { for (const n of names) if (n) this.set.add(n); }
  remove(...names: string[]) { for (const n of names) this.set.delete(n); }
  contains(name: string) { return this.set.has(name); }
  setFromString(value: string) {
    this.set.clear();
    for (const part of value.split(/\s+/)) if (part) this.set.add(part);
  }
  [Symbol.iterator]() { return this.set.values(); }
}

export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly classList = new FakeClassList();
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: { setProperty(k: string, v: string): void; removeProperty(k: string): void; getPropertyValue(k: string): string };
  private readonly listeners = new Map<string, Set<EventListener>>();
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = 800;
  clientHeight = 300;
  offsetWidth = 180;
  offsetHeight = 140;
  value = "";
  focusedCount = 0;
  blurredCount = 0;

  constructor(tag: string, doc: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    const styleMap = new Map<string, string>();
    this.style = {
      setProperty: (k: string, v: string) => { styleMap.set(k, v); },
      removeProperty: (k: string) => { styleMap.delete(k); },
      getPropertyValue: (k: string) => styleMap.get(k) ?? "",
    };
  }
  setAttribute(name: string, val: string) {
    this.attributes.set(name, val);
    if (name === "class") this.classList.setFromString(val);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[key] = val;
    }
  }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  hasAttribute(name: string) { return this.attributes.has(name); }
  addEventListener(type: string, fn: EventListener) {
    const set = this.listeners.get(type) ?? new Set<EventListener>();
    set.add(fn);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, fn: EventListener) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(event: Event): boolean {
    Object.defineProperty(event, "target", { value: this, configurable: true });
    Object.defineProperty(event, "currentTarget", { value: this, configurable: true });
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return true;
  }
  focus() { this.focusedCount += 1; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { this.blurredCount += 1; if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  select() {}
  getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 }; }
  matches(selector: string): boolean {
    return selector.split(",").some((part) => {
      const s = part.trim();
      if (s.startsWith(".")) return this.classList.contains(s.slice(1));
      if (s.startsWith("[") && s.endsWith("]")) {
        const inner = s.slice(1, -1);
        const eq = inner.indexOf("=");
        if (eq < 0) return this.attributes.has(inner);
        const k = inner.slice(0, eq).trim();
        const v = inner.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
        return this.attributes.get(k) === v;
      }
      return this.tagName === s.toUpperCase();
    });
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = [];
    const visit = (node: FakeNode) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (child.matches(selector)) results.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return results;
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
}

export class FakeDocument extends EventTarget {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  activeElement: FakeElement | null = null;
  constructor() {
    super();
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.childNodes.push(this.body);
    this.body.parentNode = this.documentElement;
  }
  createElement(tag: string) { return new FakeElement(tag, this); }
  querySelector(selector: string) {
    if (selector === "body") return this.body;
    return this.documentElement.querySelector(selector);
  }
  querySelectorAll(selector: string) { return this.documentElement.querySelectorAll(selector); }
  hasFocus() { return true; }
}

export function createDomEnvironment(bridge: Record<string, unknown> = {}) {
  const doc = new FakeDocument();
  const winTarget = new EventTarget();
  const win = {
    location: { search: "?shelf=1&dock=bottom" },
    innerWidth: 1440,
    innerHeight: 360,
    pasteboardPro: {
      getPlatformCapabilities: () => ({
        platform: "darwin", supportsGlobalPasteQueue: true, supportsQuickLook: true,
        supportsSystemOcr: true, supportsImageRotation: true, supportsNativeFileDrag: true,
        supportsScreenCapture: true,
      }),
      prepareNativeFileDrag: async () => false,
      getItemThumbnails: async () => [],
      ...bridge,
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: FrameRequestCallback) => globalThis.setTimeout(() => cb(performance.now()), 0) as unknown as number,
    cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
    getComputedStyle: () => ({
      getPropertyValue: () => "", paddingLeft: "0", paddingRight: "0", paddingTop: "0", paddingBottom: "0",
    }),
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
  };

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLInputElement", FakeElement);
  vi.stubGlobal("getComputedStyle", win.getComputedStyle);
  vi.stubGlobal("requestAnimationFrame", win.requestAnimationFrame);
  vi.stubGlobal("cancelAnimationFrame", win.cancelAnimationFrame);

  const renderer = createRenderer<FakeNode, FakeElement>({
    createElement: (tag) => doc.createElement(tag),
    createText: (text) => { const n = new FakeNode(); n.ownerDocument = doc; n.textContent = text; return n; },
    createComment: (text) => { const n = new FakeNode(); n.ownerDocument = doc; n.textContent = text; return n; },
    setText: (node, text) => { node.textContent = text; },
    setElementText: (el, text) => { el.textContent = text; el.childNodes = []; },
    insert: (child, parent, anchor) => {
      if (child.parentNode) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = parent;
      const idx = anchor ? parent.childNodes.indexOf(anchor) : -1;
      if (idx >= 0) parent.childNodes.splice(idx, 0, child);
      else parent.childNodes.push(child);
    },
    remove: (child) => {
      if (!child.parentNode) return;
      const idx = child.parentNode.childNodes.indexOf(child);
      if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
      child.parentNode = null;
    },
    parentNode: (node) => node.parentNode as FakeElement | null,
    nextSibling: (node) => {
      if (!node.parentNode) return null;
      const idx = node.parentNode.childNodes.indexOf(node);
      return idx >= 0 ? node.parentNode.childNodes[idx + 1] ?? null : null;
    },
    querySelector: (selector) => doc.querySelector(selector),
    patchProp: (el, key, prevValue, nextValue) => {
      if (key.startsWith("on") && key.length > 2) {
        const type = key.slice(2).toLowerCase();
        if (typeof prevValue === "function") el.removeEventListener(type, prevValue as EventListener);
        if (typeof nextValue === "function") el.addEventListener(type, nextValue as EventListener);
        return;
      }
      if (key === "class") {
        el.classList.setFromString(typeof nextValue === "string" ? nextValue : "");
        return;
      }
      if (key === "value") { el.value = String(nextValue ?? ""); return; }
      if (key === "style") return;
      if (nextValue === null || nextValue === undefined || nextValue === false) {
        el.removeAttribute(key);
      } else {
        el.setAttribute(key, nextValue === true ? "" : String(nextValue));
      }
    },
  });

  function mount(component: Component, props?: Record<string, unknown>) {
    const host = doc.createElement("div");
    doc.body.childNodes.push(host);
    host.parentNode = doc.body;
    const app = renderer.createApp(component, props);
    const vm = app.mount(host);
    return { app, vm, host };
  }

  return { doc, win, mount };
}

export async function createSfcLoader() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const rawVuePlugin = vue({ isProduction: true });
  const rawTransform = rawVuePlugin.transform;
  const clientVuePlugin: Plugin = {
    ...rawVuePlugin,
    transform(code, id, options) {
      const fn = typeof rawTransform === "function" ? rawTransform : rawTransform?.handler;
      return fn?.call(this, code, id, { ...(options ?? {}), ssr: false });
    },
  };
  const server: ViteDevServer = await createServer({
    configFile: false,
    root,
    plugins: [clientVuePlugin],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
    logLevel: "silent",
  });
  return {
    async load(path: string): Promise<Component> {
      const mod = await server.ssrLoadModule(path);
      return mod.default as Component;
    },
    close: () => server.close(),
  };
}
