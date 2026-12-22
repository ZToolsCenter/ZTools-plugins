import { randomUUID } from "node:crypto";
import { HIDE_SHELF_ACK_CHANNEL, HIDE_SHELF_CHANNEL, type HideShelfAckDetail } from "./window-channels";
import type { HideShelfWindowOptions } from "./window-dispatch";
import type { ZToolsHost } from "./ztools-preload-contracts";

/** Register before sending: even a synchronous rejection must settle this request.
 * @example const hidden = await requestShelfHide(ztools, { showSeq: 2 })
 */
export function requestShelfHide(ztools: ZToolsHost, options?: HideShelfWindowOptions): Promise<boolean> {
  const requestId = options?.requestId ?? randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), 250);
    function finish(hidden: boolean): void {
      clearTimeout(timer);
      window.removeEventListener(HIDE_SHELF_ACK_CHANNEL, onAck);
      resolve(hidden);
    }

    function onAck(event: Event): void {
      const detail = (event as CustomEvent<HideShelfAckDetail>).detail;
      if (detail?.requestId === requestId) {
        finish(detail.hidden === true);
      }
    }

    window.addEventListener(HIDE_SHELF_ACK_CHANNEL, onAck);
    try {
      ztools.sendToParent?.(HIDE_SHELF_CHANNEL, { ...options, requestId });
    } catch {
      finish(false);
    }
  });
}
