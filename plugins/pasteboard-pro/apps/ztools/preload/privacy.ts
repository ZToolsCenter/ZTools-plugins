import { RE2JS } from "re2js";

import type { ZToolsDocumentDatabase } from "./clipboard-store";

export { planRetentionPrune } from "./privacy-retention";
export type { RetentionItem, RetentionPolicy, RetentionPrunePlan } from "./privacy-retention";

export type ClipboardContentRule = Readonly<{
  type: "literal" | "wildcard" | "regex";
  value: string;
  flags?: string;
}>;

export type ClipboardPrivacyRules = Readonly<{
  ignoredBundleIds: readonly string[];
  blockLikelySecrets: boolean;
  contentRules: readonly ClipboardContentRule[];
}>;

export type ClipboardPrivacyInput = Readonly<{
  sourceBundleId?: string;
  text?: string;
  transient?: boolean;
  confidential?: boolean;
}>;

export type CapturePauseState = Readonly<{
  paused: boolean;
  resumeAt?: string;
}>;

export type PrivacySettings = Readonly<{
  pause: CapturePauseState;
  rules: ClipboardPrivacyRules;
  retention: Readonly<{
    days: number;
    maxBlobBytes: number;
  }>;
  screenShareProtection: boolean;
}>;

export type ClipboardWriteContent =
  | Readonly<{ type: "text"; content: string }>
  | Readonly<{
      type: "html";
      content: Readonly<{ text: string; html: string }>;
    }>
  | Readonly<{ type: "image"; content: string }>
  | Readonly<{ type: "file"; content: string | readonly string[] }>;

/** Cancellation is terminal, unlike a failed write that can be retried. */
export type ClipboardWriteResult =
  | boolean
  | Readonly<{ success: boolean }>
  | "cancelled";

export function clipboardWriteSucceeded(result: ClipboardWriteResult): boolean {
  return (
    result === true ||
    (typeof result === "object" && result.success === true)
  );
}

export type DirectPasteTarget =
  | Readonly<{ type: "host"; hostItemId: string }>
  | Readonly<{ type: "content"; content: ClipboardWriteContent }>;

/** Content adapters may check shelf ownership before delayed paste effects. */
export interface ClipboardPasteHost {
  write(id: string, shouldPaste: boolean): Promise<ClipboardWriteResult>;
  writeContent(
    input: ClipboardWriteContent,
    shouldPaste: boolean,
    options?: Readonly<{ shouldContinue?: () => boolean }>,
  ): Promise<ClipboardWriteResult>;
}

// Cancellation leaves the new shelf session in control of the clipboard.
export type DirectPasteResult =
  | Readonly<{ status: "cancelled" }>
  | Readonly<{ status: "pasted" }>
  | Readonly<{
      status: "accessibility_required";
      directPasteError: string;
    }>;

const MAX_RULE_LENGTH = 256;
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/iu,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\bgh[opsu]_[A-Za-z0-9]{30,}\b/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/u,
];
const PRIVACY_DOCUMENT_ID = "pasteboard-pro:settings:privacy";

export const defaultPrivacySettings: PrivacySettings = {
  pause: { paused: false },
  rules: {
    ignoredBundleIds: [
      "com.1password.1password",
      "com.bitwarden.desktop",
      "org.keepassxc.keepassxc",
    ],
    blockLikelySecrets: true,
    contentRules: [],
  },
  retention: {
    days: 90,
    maxBlobBytes: 1_073_741_824,
  },
  screenShareProtection: false,
};

function normalizedBundleId(value: string): string {
  return value.trim().toLowerCase();
}

function assertRuleLength(value: string): void {
  if (value.length === 0) {
    throw new RangeError("Privacy rules cannot be empty");
  }
  if (value.length > MAX_RULE_LENGTH) {
    throw new RangeError("Privacy rules cannot exceed 256 characters");
  }
}

function wildcardMatches(pattern: string, input: string): boolean {
  const patternCharacters = [...pattern.toLowerCase()];
  const inputCharacters = [...input.toLowerCase()];
  let patternIndex = 0;
  let inputIndex = 0;
  let starIndex = -1;
  let starInputIndex = 0;

  while (inputIndex < inputCharacters.length) {
    const character = patternCharacters[patternIndex];
    if (character === "*") {
      starIndex = patternIndex;
      starInputIndex = inputIndex;
      patternIndex += 1;
      continue;
    }
    if (
      character === "?" ||
      (character !== undefined && character === inputCharacters[inputIndex])
    ) {
      patternIndex += 1;
      inputIndex += 1;
      continue;
    }
    if (starIndex >= 0) {
      patternIndex = starIndex + 1;
      starInputIndex += 1;
      inputIndex = starInputIndex;
      continue;
    }
    return false;
  }

  while (patternCharacters[patternIndex] === "*") patternIndex += 1;
  return patternIndex === patternCharacters.length;
}

function compileRule(rule: ClipboardContentRule): Readonly<{ test(value: string): boolean }> {
  assertRuleLength(rule.value);

  if (rule.type === "literal") {
    const literal = rule.value.toLowerCase();
    return { test: (value) => value.toLowerCase().includes(literal) };
  }

  if (rule.type === "wildcard") {
    const pattern = rule.value.replace(/\*+/gu, "*");
    return { test: (value) => wildcardMatches(pattern, value) };
  }

  const flags = rule.flags ?? "";
  if (/[^imsu]/u.test(flags)) {
    throw new TypeError("Privacy regex flags may only contain i, m, s, or u");
  }
  let re2Flags = 0;
  if (flags.includes("i")) re2Flags |= RE2JS.CASE_INSENSITIVE;
  if (flags.includes("m")) re2Flags |= RE2JS.MULTILINE;
  if (flags.includes("s")) re2Flags |= RE2JS.DOTALL;
  try {
    return RE2JS.compile(rule.value, re2Flags);
  } catch (error) {
    throw new RangeError("Potentially unsafe or unsupported regular expression", {
      cause: error,
    });
  }
}

/** Check whether text matches secret detection or configured content exclusion rules.
 * @example matchesExcludedContent("Bearer secret-token-value-1234567890", settings)
 */
export function matchesExcludedContent(
  text: string,
  rulesOrSettings: ClipboardPrivacyRules | PrivacySettings,
): boolean {
  const rules = "rules" in rulesOrSettings ? rulesOrSettings.rules : rulesOrSettings;
  if (
    rules.blockLikelySecrets &&
    SECRET_PATTERNS.some((pattern) => pattern.test(text))
  ) {
    return true;
  }

  return rules.contentRules.some((rule) => compileRule(rule).test(text));
}

export function shouldPersistClipboard(
  input: ClipboardPrivacyInput,
  rules: ClipboardPrivacyRules,
): boolean {
  if (input.transient === true || input.confidential === true) {
    return false;
  }

  if (
    input.sourceBundleId !== undefined &&
    rules.ignoredBundleIds
      .map(normalizedBundleId)
      .includes(normalizedBundleId(input.sourceBundleId))
  ) {
    return false;
  }

  if (input.text === undefined) {
    return true;
  }

  return !matchesExcludedContent(input.text, rules);
}

export function isCapturePaused(
  state: CapturePauseState,
  now: Date | string | number = Date.now(),
): boolean {
  if (!state.paused) {
    return false;
  }
  if (state.resumeAt === undefined) {
    return true;
  }

  const resumeAt = Date.parse(state.resumeAt);
  const nowMs = new Date(now).getTime();
  return !Number.isFinite(resumeAt) || !Number.isFinite(nowMs) || nowMs < resumeAt;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function databaseStatus(error: unknown, status: number): boolean {
  return (
    isRecord(error) &&
    (error.status === status || error.statusCode === status)
  );
}

function parsedPrivacySettings(value: unknown): PrivacySettings | undefined {
  if (!isRecord(value) || !isRecord(value.settings)) {
    return undefined;
  }
  const settings = value.settings;
  if (!isRecord(settings.pause) || !isRecord(settings.rules)) {
    return undefined;
  }
  const pause = settings.pause;
  const rules = settings.rules;
  if (
    typeof pause.paused !== "boolean" ||
    !Array.isArray(rules.ignoredBundleIds) ||
    !rules.ignoredBundleIds.every((entry) => typeof entry === "string") ||
    typeof rules.blockLikelySecrets !== "boolean" ||
    !Array.isArray(rules.contentRules)
  ) {
    return undefined;
  }

  const contentRules: ClipboardContentRule[] = [];
  for (const candidate of rules.contentRules) {
    if (
      !isRecord(candidate) ||
      (candidate.type !== "literal" &&
        candidate.type !== "wildcard" &&
        candidate.type !== "regex") ||
      typeof candidate.value !== "string" ||
      (candidate.flags !== undefined && typeof candidate.flags !== "string")
    ) {
      return undefined;
    }
    contentRules.push({
      type: candidate.type,
      value: candidate.value,
      ...(candidate.flags === undefined ? {} : { flags: candidate.flags }),
    });
  }

  const retention = isRecord(settings.retention) ? settings.retention : undefined;
  const days = typeof retention?.days === "number" ? retention.days : undefined;
  const maxBlobBytes =
    typeof retention?.maxBlobBytes === "number"
      ? retention.maxBlobBytes
      : undefined;
  if (
    (days !== undefined && (!Number.isFinite(days) || !Number.isInteger(days) || days < 1)) ||
    (maxBlobBytes !== undefined &&
      (!Number.isSafeInteger(maxBlobBytes) || maxBlobBytes < 64 * 1_024 * 1_024)) ||
    (settings.screenShareProtection !== undefined &&
      typeof settings.screenShareProtection !== "boolean")
  ) {
    return undefined;
  }

  return {
    pause: {
      paused: pause.paused,
      ...(typeof pause.resumeAt === "string" ? { resumeAt: pause.resumeAt } : {}),
    },
    rules: {
      ignoredBundleIds: [...rules.ignoredBundleIds],
      blockLikelySecrets: rules.blockLikelySecrets,
      contentRules,
    },
    retention: {
      days: typeof days === "number" ? days : defaultPrivacySettings.retention.days,
      maxBlobBytes:
        typeof maxBlobBytes === "number"
          ? maxBlobBytes
          : defaultPrivacySettings.retention.maxBlobBytes,
    },
    screenShareProtection:
      typeof settings.screenShareProtection === "boolean"
        ? settings.screenShareProtection
        : defaultPrivacySettings.screenShareProtection,
  };
}

export class ZToolsPrivacySettingsStore {
  constructor(private readonly database: ZToolsDocumentDatabase) {}

  async get(): Promise<PrivacySettings> {
    try {
      const document = await this.database.get(PRIVACY_DOCUMENT_ID);
      return (
        parsedPrivacySettings(document) ??
        structuredClone(defaultPrivacySettings)
      );
    } catch (error) {
      if (databaseStatus(error, 404)) {
        return structuredClone(defaultPrivacySettings);
      }
      throw error;
    }
  }

  async put(settings: PrivacySettings): Promise<void> {
    // Compile every rule before persistence so invalid or unsafe regexes never
    // become a startup-time failure.
    for (const rule of settings.rules.contentRules) {
      compileRule(rule);
    }
    if (
      !Number.isInteger(settings.retention.days) ||
      settings.retention.days < 1 ||
      settings.retention.days > 3_650
    ) {
      throw new RangeError("Retention days must be between 1 and 3650");
    }
    if (
      !Number.isSafeInteger(settings.retention.maxBlobBytes) ||
      settings.retention.maxBlobBytes < 64 * 1_024 * 1_024 ||
      settings.retention.maxBlobBytes > 100 * 1_024 * 1_024 * 1_024
    ) {
      throw new RangeError("Blob budget must be between 64 MiB and 100 GiB");
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      let current: unknown;
      try {
        current = await this.database.get(PRIVACY_DOCUMENT_ID);
      } catch (error) {
        if (!databaseStatus(error, 404)) {
          throw error;
        }
      }
      const revision =
        isRecord(current) && typeof current._rev === "string"
          ? current._rev
          : undefined;
      try {
        await this.database.put({
          _id: PRIVACY_DOCUMENT_ID,
          ...(revision === undefined ? {} : { _rev: revision }),
          type: "pasteboard-pro-privacy-settings",
          settings: structuredClone(settings),
        });
        return;
      } catch (error) {
        if (!databaseStatus(error, 409) || attempt === 2) {
          throw error;
        }
      }
    }
  }
}

/** Recheck ownership before retrying a failed paste as a clipboard-only copy.
 * @example await performDirectPaste(target, host, session.isCurrent)
 */
export async function performDirectPaste(
  target: DirectPasteTarget,
  host: ClipboardPasteHost,
  isCurrent?: () => boolean,
): Promise<DirectPasteResult> {
  /** Only delayed content pastes need a continuation guard.
   * @example const result = await write(true)
   */
  function write(shouldPaste: boolean): Promise<ClipboardWriteResult> {
    if (target.type === "host") return host.write(target.hostItemId, shouldPaste);
    if (shouldPaste && isCurrent !== undefined) {
      return host.writeContent(target.content, shouldPaste, { shouldContinue: isCurrent });
    }
    return host.writeContent(target.content, shouldPaste);
  }

  let directPasteError: unknown = new Error("ZTools 未能写入所选剪贴板内容");
  try {
    const result = await write(true);
    if (result === "cancelled") return { status: "cancelled" };
    if (clipboardWriteSucceeded(result)) return { status: "pasted" };
  } catch (error) {
    directPasteError = error;
  }

  if (isCurrent?.() === false) return { status: "cancelled" };
  if (!clipboardWriteSucceeded(await write(false))) {
    throw new Error("ZTools 未能复制所选剪贴板内容", {
      cause: directPasteError,
    });
  }
  return {
    status: "accessibility_required",
    directPasteError: errorMessage(directPasteError),
  };
}
