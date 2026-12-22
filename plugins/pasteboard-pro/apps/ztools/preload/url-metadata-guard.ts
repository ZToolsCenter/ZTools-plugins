import { compareClock } from "@pasteboard-pro/sync-protocol";

import { textTitle } from "./clipboard-record-codec";
import type {
  CanonicalClipboardRecord,
  UrlMetadataUpdateGuard,
} from "./clipboard-store-types";

/**
 * Check whether an asynchronous URL metadata fetch result is stale relative to
 * the current canonical record (e.g. text, revision, or fingerprint changed).
 *
 * @example
 * if (isStaleUrlMetadataTarget(record, guard)) return undefined;
 */
export function isStaleUrlMetadataTarget(
  record: CanonicalClipboardRecord,
  guard: UrlMetadataUpdateGuard | undefined,
): boolean {
  if (guard === undefined) return false;
  const currentText = record.item.payload.text?.trim();
  if (guard.expectedUrl !== undefined && currentText !== guard.expectedUrl.trim()) {
    return true;
  }
  if (
    guard.expectedPayloadRevision !== undefined &&
    record.item.payload.revision !== guard.expectedPayloadRevision
  ) {
    return true;
  }
  if (
    guard.expectedContentFingerprint !== undefined &&
    record.item.contentFingerprint !== guard.expectedContentFingerprint
  ) {
    return true;
  }
  return false;
}

/**
 * Determine whether `record`'s existing title must be preserved instead of
 * replaced by fetched URL page metadata.
 *
 * @example
 * const shouldApplyTitle = Boolean(title) && !shouldPreserveExistingTitle(record, guard);
 */
export function shouldPreserveExistingTitle(
  record: CanonicalClipboardRecord,
  guard: UrlMetadataUpdateGuard | undefined,
): boolean {
  if (guard === undefined) return false;
  const currentTitleClock = record.item.fieldClocks.title;
  if (guard.expectedTitleClock !== undefined) {
    if (
      currentTitleClock !== undefined &&
      compareClock(currentTitleClock, guard.expectedTitleClock) > 0
    ) {
      return true;
    }
  } else if (Object.hasOwn(guard, "expectedTitleClock") && currentTitleClock !== undefined) {
    return true;
  }
  if (Object.hasOwn(guard, "expectedTitle") && record.item.title !== guard.expectedTitle) {
    return true;
  }
  if (guard.preserveCustomTitle === true && record.item.title !== undefined) {
    const defaultTitle = textTitle(record.item.payload.text ?? "");
    if (record.item.title !== defaultTitle) {
      return true;
    }
  }
  return false;
}
