const ICON_OBSERVER_ROOT_MARGIN = "120px";
const SCROLL_ROOT_SELECTOR =
  ".blocked-app-select__chips, .blocked-app-select__options, .timeline__track";

type ObserverPoolEntry = Readonly<{
  ctor: typeof IntersectionObserver;
  observer: IntersectionObserver;
  callbacks: Map<Element, () => void>;
}>;

const observerPool = new WeakMap<Element | Document, ObserverPoolEntry>();

function resolvePoolKey(
  target: Element,
  scrollRoot: Element | null,
): Element | Document | undefined {
  if (scrollRoot !== null) return scrollRoot;
  return target.ownerDocument ?? (typeof document === "undefined" ? undefined : document);
}

function getPoolEntry(
  key: Element | Document,
  scrollRoot: Element | null,
): ObserverPoolEntry {
  const existing = observerPool.get(key);
  if (existing !== undefined && existing.ctor === IntersectionObserver) {
    return existing;
  }
  const callbacks = new Map<Element, () => void>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const callback = callbacks.get(entry.target);
        if (callback === undefined) continue;
        callbacks.delete(entry.target);
        observer.unobserve(entry.target);
        callback();
      }
    },
    { root: scrollRoot, rootMargin: ICON_OBSERVER_ROOT_MARGIN, threshold: 0 },
  );
  const created: ObserverPoolEntry = {
    ctor: IntersectionObserver,
    observer,
    callbacks,
  };
  observerPool.set(key, created);
  return created;
}

export function observeSourceAppIconVisibility(
  target: Element,
  onVisible: () => void,
): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onVisible();
    return () => {};
  }
  const scrollRoot =
    typeof target.closest === "function"
      ? target.closest(SCROLL_ROOT_SELECTOR)
      : null;
  const key = resolvePoolKey(target, scrollRoot);
  if (key === undefined) {
    onVisible();
    return () => {};
  }
  const entry = getPoolEntry(key, scrollRoot);
  entry.callbacks.set(target, onVisible);
  entry.observer.observe(target);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (entry.callbacks.get(target) === onVisible) {
      entry.callbacks.delete(target);
      entry.observer.unobserve(target);
    }
  };
}
