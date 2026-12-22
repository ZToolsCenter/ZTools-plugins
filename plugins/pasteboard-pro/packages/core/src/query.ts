import type { PasteItem } from "./types.js";

export type PasteQuery = {
  text: string[];
  types: string[];
  apps: string[];
  devices: string[];
  dates: string[];
  pinboards: string[];
};

/** Inclusive UTC epoch millisecond bounds for filtering clipboard item creation times. */
export type TimestampRange = Readonly<{
  createdFromMs: number;
  createdToMs: number;
}>;

export type SearchPasteOptions = {
  now?: Date | string | number;
  recencyTimestamp?: (item: PasteItem) => number;
  /** Inclusive lower bound (UTC epoch ms) matched against item `copiedAt`. */
  createdFromMs?: number;
  /** Inclusive upper bound (UTC epoch ms) matched against item `copiedAt`. */
  createdToMs?: number;
  /**
   * Timezone offset in minutes ahead of UTC (e.g. `480` for UTC+8, `-300` for UTC-5)
   * used when evaluating calendar `date:` tokens (`today`, `yesterday`, `YYYY-MM-DD`).
   * Omit to preserve UTC semantics for existing `date:` protocol queries.
   */
  timezoneOffsetMinutes?: number;
};

type QueryFilter = Exclude<keyof PasteQuery, "text">;

const FILTER_ALIASES: ReadonlyMap<string, QueryFilter> = new Map([
  ["type", "types"],
  ["app", "apps"],
  ["from", "apps"],
  ["device", "devices"],
  ["date", "dates"],
  ["pinboard", "pinboards"],
  ["board", "pinboards"],
]);

const DAY_MS = 24 * 60 * 60 * 1_000;
const MINUTE_MS = 60 * 1_000;
const EXACT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const EPOCH_RANGE_PATTERN = /^(-?\d+)?\.\.(-?\d+)?$/;

/**
 * Compute inclusive UTC epoch millisecond bounds for a local calendar day.
 *
 * @example
 * const todayRange = localDayTimestampRange(new Date(), 0);
 * const yesterdayRange = localDayTimestampRange(new Date(), -1);
 */
export function localDayTimestampRange(
  reference: Date | string | number = new Date(),
  dayOffset = 0,
): TimestampRange {
  const base = reference instanceof Date ? reference : new Date(reference);
  if (!Number.isFinite(base.getTime()) || !Number.isInteger(dayOffset)) {
    throw new RangeError("Invalid local day range input");
  }
  const start = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + dayOffset,
    0,
    0,
    0,
    0,
  ).getTime();
  const nextStart = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + dayOffset + 1,
    0,
    0,
    0,
    0,
  ).getTime();
  return { createdFromMs: start, createdToMs: nextStart - 1 };
}

/**
 * Format an inclusive UTC epoch range for use inside a `date:` query clause.
 *
 * @example
 * `date:${formatTimestampRangeDateFilter(localDayTimestampRange())}`
 */
export function formatTimestampRangeDateFilter(range: TimestampRange): string {
  if (
    !Number.isSafeInteger(range.createdFromMs) ||
    !Number.isSafeInteger(range.createdToMs) ||
    range.createdFromMs > range.createdToMs
  ) {
    throw new RangeError("Invalid timestamp range");
  }
  return `${range.createdFromMs}..${range.createdToMs}`;
}

export function parsePasteQuery(input: string): PasteQuery {
  const query: PasteQuery = {
    text: [],
    types: [],
    apps: [],
    devices: [],
    dates: [],
    pinboards: [],
  };

  for (const token of tokenize(input)) {
    if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) {
      const text = stripWrappingQuotes(token).toLowerCase();
      if (text.length > 0) {
        query.text.push(text);
      }
      continue;
    }

    const separatorIndex = token.indexOf(":");
    const key = separatorIndex >= 0 ? token.slice(0, separatorIndex) : "";
    const target = FILTER_ALIASES.get(key.toLowerCase());
    const rawValue =
      separatorIndex >= 0 ? token.slice(separatorIndex + 1) : "";
    const value = stripWrappingQuotes(rawValue);

    if (target !== undefined && value.length > 0) {
      query[target].push(value);
      continue;
    }

    const text = (
      separatorIndex >= 0
        ? `${key}:${stripWrappingQuotes(rawValue)}`
        : stripWrappingQuotes(token)
    ).toLowerCase();
    if (text.length > 0) {
      query.text.push(text);
    }
  }

  return query;
}

export function searchPasteItems(
  items: readonly PasteItem[],
  input: string,
  options: SearchPasteOptions = {},
): PasteItem[] {
  const query = parsePasteQuery(input);
  const matches: Array<{
    item: PasteItem;
    index: number;
    score: number;
  }> = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) {
      continue;
    }

    const score = scoreItem(item, query.text);
    if (
      score === null ||
      !matchesAny(query.types, (value) =>
        equalsIgnoreCase(item.kind, value),
      ) ||
      !matchesAny(query.apps, (value) =>
        [item.sourceApp?.name, item.sourceApp?.bundleId].some((field) =>
          includesIgnoreCase(field, value),
        ),
      ) ||
      !matchesAny(query.devices, (value) =>
        includesIgnoreCase(item.sourceDeviceId, value),
      ) ||
      !matchesAny(query.pinboards, (value) =>
        equalsIgnoreCase(item.pinboardId, value),
      ) ||
      !matchesTimestampRange(item.copiedAt, options) ||
      !matchesDate(item.copiedAt, query.dates, options)
    ) {
      continue;
    }

    matches.push({ item, index, score });
  }

  const timestampFor = options.recencyTimestamp ?? ((item: PasteItem) => Date.parse(item.copiedAt));

  return matches
    .sort(
      (left, right) =>
        right.score - left.score ||
        timestampFor(right.item) - timestampFor(left.item) ||
        left.index - right.index,
    )
    .map(({ item }) => item);
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let token = "";
  let quoted = false;

  for (const character of input.trim()) {
    if (character === '"') {
      quoted = !quoted;
      token += character;
      continue;
    }

    if (/\s/.test(character) && !quoted) {
      if (token.length > 0) {
        tokens.push(token);
        token = "";
      }
      continue;
    }

    token += character;
  }

  if (token.length > 0) {
    tokens.push(token);
  }

  return tokens;
}

function stripWrappingQuotes(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;
}

function matchesAny(
  filters: readonly string[],
  predicate: (filter: string) => boolean,
): boolean {
  return filters.length === 0 || filters.some(predicate);
}

function equalsIgnoreCase(
  field: string | undefined,
  expected: string,
): boolean {
  return field?.toLowerCase() === expected.toLowerCase();
}

function includesIgnoreCase(
  field: string | undefined,
  expected: string,
): boolean {
  return field?.toLowerCase().includes(expected.toLowerCase()) ?? false;
}

function matchesTimestampRange(
  copiedAt: string,
  options: SearchPasteOptions,
): boolean {
  if (
    options.createdFromMs === undefined &&
    options.createdToMs === undefined
  ) {
    return true;
  }

  const copiedAtMs = Date.parse(copiedAt);
  if (!Number.isFinite(copiedAtMs)) {
    return false;
  }

  if (options.createdFromMs !== undefined) {
    if (!Number.isFinite(options.createdFromMs) || copiedAtMs < options.createdFromMs) {
      return false;
    }
  }

  if (options.createdToMs !== undefined) {
    if (!Number.isFinite(options.createdToMs) || copiedAtMs > options.createdToMs) {
      return false;
    }
  }

  return true;
}

function matchesEpochRangeFilter(copiedAtMs: number, filter: string): boolean {
  const match = EPOCH_RANGE_PATTERN.exec(filter);
  if (match === null) {
    return false;
  }

  const rawFrom = match[1];
  const rawTo = match[2];
  if (rawFrom === undefined && rawTo === undefined) {
    return false;
  }

  const fromMs = rawFrom === undefined ? undefined : Number(rawFrom);
  const toMs = rawTo === undefined ? undefined : Number(rawTo);
  if (
    (fromMs !== undefined && !Number.isSafeInteger(fromMs)) ||
    (toMs !== undefined && !Number.isSafeInteger(toMs)) ||
    (fromMs !== undefined && toMs !== undefined && fromMs > toMs)
  ) {
    return false;
  }

  return (
    (fromMs === undefined || copiedAtMs >= fromMs) &&
    (toMs === undefined || copiedAtMs <= toMs)
  );
}

function matchesDate(
  copiedAt: string,
  filters: readonly string[],
  options: SearchPasteOptions,
): boolean {
  if (filters.length === 0) {
    return true;
  }

  const copiedAtMs = Date.parse(copiedAt);
  if (!Number.isFinite(copiedAtMs)) {
    return false;
  }

  const offsetMinutes = options.timezoneOffsetMinutes ?? 0;

  let nowMs: number | undefined;
  const resolveNowMs = (): number => {
    nowMs ??=
      options.now === undefined ? Date.now() : new Date(options.now).getTime();
    return nowMs;
  };

  return filters.some((filter) => {
    if (filter.includes("..")) {
      return matchesEpochRangeFilter(copiedAtMs, filter);
    }

    const normalized = filter.toLowerCase();

    if (normalized === "today") {
      const currentMs = resolveNowMs();
      return (
        Number.isFinite(currentMs) &&
        Number.isFinite(offsetMinutes) &&
        toCalendarDate(copiedAtMs, offsetMinutes) ===
          toCalendarDate(currentMs, offsetMinutes)
      );
    }

    if (normalized === "yesterday") {
      const currentMs = resolveNowMs();
      return (
        Number.isFinite(currentMs) &&
        Number.isFinite(offsetMinutes) &&
        toCalendarDate(copiedAtMs, offsetMinutes) ===
          toCalendarDate(currentMs - DAY_MS, offsetMinutes)
      );
    }

    if (normalized === "week") {
      const currentMs = resolveNowMs();
      return (
        Number.isFinite(currentMs) &&
        copiedAtMs >= currentMs - 7 * DAY_MS &&
        copiedAtMs <= currentMs
      );
    }

    if (normalized === "month") {
      const currentMs = resolveNowMs();
      return (
        Number.isFinite(currentMs) &&
        copiedAtMs >= currentMs - 30 * DAY_MS &&
        copiedAtMs <= currentMs
      );
    }

    return (
      EXACT_DATE_PATTERN.test(filter) &&
      Number.isFinite(offsetMinutes) &&
      toCalendarDate(copiedAtMs, offsetMinutes) === filter
    );
  });
}

function toCalendarDate(timestamp: number, offsetMinutes: number): string {
  const shifted = timestamp + offsetMinutes * MINUTE_MS;
  if (!Number.isFinite(shifted)) {
    return "";
  }
  return new Date(shifted).toISOString().slice(0, 10);
}

function scoreItem(item: PasteItem, terms: readonly string[]): number | null {
  let total = 0;

  for (const term of terms) {
    const score = highestFieldScore(item, term);
    if (score === 0) {
      return null;
    }
    total += score;
  }

  return total;
}

function highestFieldScore(item: PasteItem, term: string): number {
  const weightedFields: ReadonlyArray<readonly [number, readonly string[]]> = [
    [8, presentFields(item.title, item.payload.urlMeta?.title)],
    [6, presentFields(item.payload.text, item.payload.html)],
    [5, presentFields(item.ocrText)],
    [4, presentFields(item.sourceApp?.name, item.sourceApp?.bundleId)],
    [3, item.payload.filePaths ?? []],
    [2, presentFields(item.sourceDeviceId, item.payload.mediaType, item.payload.urlMeta?.hostname)],
  ];

  for (const [score, fields] of weightedFields) {
    if (fields.some((field) => includesIgnoreCase(field, term))) {
      return score;
    }
  }

  return 0;
}

function presentFields(...fields: Array<string | undefined>): string[] {
  return fields.filter((field): field is string => field !== undefined);
}
