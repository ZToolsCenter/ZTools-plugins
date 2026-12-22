import type {
  PasteStackDirection,
  PasteStackState,
} from "@pasteboard-pro/core";

import type { ZToolsDocumentDatabase } from "./clipboard-store";

/** Identifies a write within a single preload window. */
export type PasteStackChangeOrigin = Readonly<{ senderId: string; writeSeq: number }>;
/** Stack snapshot echoed by the primary with its original write identity. */
export type PasteStackChangedEnvelope = PasteStackChangeOrigin & Readonly<{ state: PasteStackState }>;
/** Runtime-only changes and older hosts publish unwrapped snapshots. */
export type PasteStackChangedPayload = PasteStackState | PasteStackChangedEnvelope;

export const defaultPasteStackState: PasteStackState = {
  direction: "forward",
  itemIds: [],
};

const PASTE_STACK_DOCUMENT_ID = "pasteboard-pro:paste-stack";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDatabaseStatus(error: unknown, status: number): boolean {
  return isRecord(error) && (error.status === status || error.statusCode === status);
}

function isDirection(value: unknown): value is PasteStackDirection {
  return value === "forward" || value === "reverse";
}

/** Distinguish a sequenced echo from an unwrapped stack event.
 * @example if (isPasteStackChangedEnvelope(detail)) return detail.state
 */
export function isPasteStackChangedEnvelope(value: unknown): value is PasteStackChangedEnvelope {
  return isRecord(value) && typeof value.senderId === "string" && value.senderId.length > 0 &&
    typeof value.writeSeq === "number" && Number.isSafeInteger(value.writeSeq) && value.writeSeq > 0 &&
    isRecord(value.state) && isDirection(value.state.direction) && Array.isArray(value.state.itemIds) &&
    value.state.itemIds.every((id) => typeof id === "string");
}

export function normalizePasteStackState(value: unknown): PasteStackState {
  if (!isRecord(value) || !isDirection(value.direction) || !Array.isArray(value.itemIds)) {
    return structuredClone(defaultPasteStackState);
  }
  return {
    direction: value.direction,
    itemIds: [...new Set(value.itemIds.filter(
      (itemId): itemId is string => typeof itemId === "string" && itemId.length > 0,
    ))],
  };
}

function parseDocument(value: unknown): PasteStackState | undefined {
  if (
    !isRecord(value) ||
    value.type !== "pasteboard-pro-paste-stack" ||
    !isRecord(value.state)
  ) return undefined;
  return normalizePasteStackState(value.state);
}

export class ZToolsPasteStackStore {
  constructor(private readonly database: ZToolsDocumentDatabase) {}

  async get(): Promise<PasteStackState> {
    try {
      return (
        parseDocument(await this.database.get(PASTE_STACK_DOCUMENT_ID)) ??
        structuredClone(defaultPasteStackState)
      );
    } catch (error) {
      if (isDatabaseStatus(error, 404)) {
        return structuredClone(defaultPasteStackState);
      }
      throw error;
    }
  }

  /** Recheck ownership after every revision read, including conflict retries.
   * @example await store.put(snapshot, { shouldContinue: isCurrent })
   */
  put(state: PasteStackState): Promise<PasteStackState>;
  put(state: PasteStackState, options: Readonly<{ shouldContinue?: () => boolean }>): Promise<PasteStackState | undefined>;
  async put(state: PasteStackState, options?: Readonly<{ shouldContinue?: () => boolean }>): Promise<PasteStackState | undefined> {
    const normalized = normalizePasteStackState(state);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let current: unknown;
      try {
        current = await this.database.get(PASTE_STACK_DOCUMENT_ID);
      } catch (error) {
        if (!isDatabaseStatus(error, 404)) throw error;
      }
      if (options?.shouldContinue !== undefined && !options.shouldContinue()) return undefined;
      const revision =
        isRecord(current) && typeof current._rev === "string"
          ? current._rev
          : undefined;
      try {
        if (options?.shouldContinue !== undefined && !options.shouldContinue()) return undefined;
        await this.database.put({
          _id: PASTE_STACK_DOCUMENT_ID,
          ...(revision === undefined ? {} : { _rev: revision }),
          type: "pasteboard-pro-paste-stack",
          state: structuredClone(normalized),
        });
        return normalized;
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    return normalized;
  }
}
