// A toggle has no request ID; a child dismissal echoes its IPC correlation ID.
export type ShelfHiddenDetail = Readonly<{ showSeq?: number; requestId?: string }>;

// Reply to one child hide request, including stale session rejections.
export type HideShelfAckDetail = Readonly<{ requestId: string; hidden: boolean }>;

export const HIDE_SHELF_ACK_CHANNEL = "pasteboard-pro:hide-shelf-ack";
export const HIDE_SHELF_CHANNEL = "pasteboard-pro:hide-shelf";
export const SHELF_SHOWN_CHANNEL = "pasteboard-pro:shelf-shown";
export const SHELF_HIDDEN_CHANNEL = "pasteboard-pro:shelf-hidden";
export const SHELF_EDGE_CHANNEL = "pasteboard-pro:shelf-edge";
export const EXPAND_SHELF_CHANNEL = "pasteboard-pro:expand-shelf";
export const OPEN_PANEL_CHANNEL = "pasteboard-pro:open-panel";
export const HISTORY_CHANGED_CHANNEL = "pasteboard-pro:history-changed";
export const HISTORY_MIRRORED_CHANNEL = "pasteboard-pro:history-mirrored";
export const HISTORY_CLEAR_CHANNEL = "pasteboard-pro:history-clear";
export const HISTORY_CLEAR_RESULT_CHANNEL = "pasteboard-pro:history-clear-result";
export const WINDOW_PREFERENCES_CHANGED_CHANNEL = "pasteboard-pro:window-preferences-changed";
export const PRIVACY_SETTINGS_CHANGED_CHANNEL = "pasteboard-pro:privacy-settings-changed";
export const SYNC_SETTINGS_CHANGED_CHANNEL = "pasteboard-pro:sync-settings-changed";
export const PASTE_STACK_CHANGED_CHANNEL = "pasteboard-pro:paste-stack-changed";
export const PINBOARDS_CHANGED_CHANNEL = "pasteboard-pro:pinboards-changed";
export const SCREEN_PROTECTION_CHANNEL = "pasteboard-pro:set-screen-protection";
export const REQUEST_HISTORY_MIRROR_CHANNEL = "pasteboard-pro:request-history-mirror";
