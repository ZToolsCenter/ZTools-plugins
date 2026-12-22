const READY_EVENT = "pasteboard-pro:window-ready";

// Initial renderer outcome, independent of native focus and visibility.
export type WindowReadyStatus = "ok" | "error";

// The listener may be installed before or after Vue commits its initial UI.
export const waitForWindowReadyScript = `new Promise((resolve) => {
  const ready = () => resolve(document.documentElement.dataset.pasteboardReady === 'error' ? 'error' : 'ok');
  if (document.documentElement.dataset.pasteboardReady !== undefined) ready();
  else window.addEventListener('${READY_EVENT}', ready, { once: true });
})`;

/** Signal that the content or error card can be displayed.
 * @example markWindowReady("error")
 */
export function markWindowReady(status: WindowReadyStatus = "ok"): void {
  document.documentElement.dataset.pasteboardReady = status;
  window.dispatchEvent(new Event(READY_EVENT));
}
