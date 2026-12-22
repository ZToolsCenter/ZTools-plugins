import type { CanonicalClipboardRecord } from "./clipboard-store";
import {
  clipboardWriteSucceeded,
  performDirectPaste,
  type ClipboardPasteHost,
  type DirectPasteResult,
  type DirectPasteTarget,
} from "./privacy";

export type RichClipboardDependencies = Readonly<{
  write(data: Readonly<{ text: string; html: string }>): void;
  leavePlugin(): void;
  simulatePaste(): unknown;
  waitForTarget?: () => Promise<void>;
}>;

export function withRichClipboard(
  host: ClipboardPasteHost,
  dependencies: RichClipboardDependencies,
): ClipboardPasteHost {
  return {
    write: (id, shouldPaste) => host.write(id, shouldPaste),
    /** Recheck ownership after focus returns to the paste target.
     * @example await richHost.writeContent(input, true, { shouldContinue: isCurrent })
     */
    async writeContent(input, shouldPaste, options) {
      if (input.type !== "html") {
        return host.writeContent(input, shouldPaste);
      }
      if (options?.shouldContinue !== undefined && !options.shouldContinue()) return "cancelled";
      dependencies.write(input.content);
      if (!shouldPaste) return true;
      dependencies.leavePlugin();
      await (dependencies.waitForTarget?.() ?? Promise.resolve());
      if (options?.shouldContinue !== undefined && !options.shouldContinue()) return "cancelled";
      dependencies.simulatePaste();
      return true;
    },
  };
}

export function directPasteTarget(
  record: CanonicalClipboardRecord,
  plainText = false,
): DirectPasteTarget {
  const target = canonicalContentTarget(record, plainText);
  if (target !== undefined) return target;
  throw new RangeError("该同步记录只有远端附件，当前设备尚未下载内容");
}

function canonicalContentTarget(
  record: CanonicalClipboardRecord,
  plainText = false,
): DirectPasteTarget | undefined {
  const filePaths = record.item.payload.filePaths?.filter(
    (filePath) => filePath.length > 0,
  );
  if (!plainText && filePaths !== undefined && filePaths.length > 0) {
    return {
      type: "content",
      content: { type: "file", content: filePaths },
    };
  }
  if (
    !plainText &&
    record.item.kind === "image" &&
    record.origin.imagePath !== undefined
  ) {
    return {
      type: "content",
      content: { type: "image", content: record.origin.imagePath },
    };
  }
  const text = record.item.payload.text ?? record.item.ocrText;
  if (!plainText && record.item.payload.html !== undefined) {
    return {
      type: "content",
      content: {
        type: "html",
        content: {
          text: text ?? "",
          html: record.item.payload.html,
        },
      },
    };
  }
  if (text !== undefined) {
    return {
      type: "content",
      content: { type: "text", content: text },
    };
  }
  return undefined;
}

/** Carry shelf ownership through the clipboard-only retry.
 * @example await pasteCanonicalRecord(record, host, false, () => session.isCurrent())
 */
export function pasteCanonicalRecord(
  record: CanonicalClipboardRecord,
  host: ClipboardPasteHost,
  plainText = false,
  isCurrent?: () => boolean,
): Promise<DirectPasteResult> {
  return performDirectPaste(directPasteTarget(record, plainText), host, isCurrent);
}

export async function copyCanonicalRecord(
  record: CanonicalClipboardRecord,
  host: ClipboardPasteHost,
  plainText = false,
): Promise<void> {
  const target = directPasteTarget(record, plainText);
  const result =
    target.type === "host"
      ? await host.write(target.hostItemId, false)
      : await host.writeContent(target.content, false);
  if (clipboardWriteSucceeded(result)) return;
  throw new Error("ZTools 未能复制所选剪贴板内容");
}
