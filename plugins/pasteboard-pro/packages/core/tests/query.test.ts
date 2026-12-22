import { describe, expect, it } from "vitest";

import {
  formatTimestampRangeDateFilter,
  localDayTimestampRange,
  parsePasteQuery,
  searchPasteItems,
  type PasteItem,
} from "../src/index";

const NOW = new Date("2026-07-16T12:00:00.000Z");

function makeItem(
  id: string,
  overrides: Partial<PasteItem> = {},
): PasteItem {
  return {
    id,
    kind: "text",
    sourceDeviceId: "mac-default",
    copiedAt: "2026-07-16T10:00:00.000Z",
    updatedAt: "2026-07-16T10:00:00.000Z",
    contentFingerprint: `fingerprint-${id}`,
    payload: { revision: `revision-${id}` },
    pinned: false,
    fieldClocks: {},
    ...overrides,
  };
}

describe("parsePasteQuery", () => {
  it("parses text and filters with every array field present", () => {
    expect(
      parsePasteQuery('roadmap type:image app:"Preview" date:week'),
    ).toEqual({
      text: ["roadmap"],
      types: ["image"],
      apps: ["Preview"],
      devices: [],
      dates: ["week"],
      pinboards: [],
    });
  });

  it("supports aliases, quoted values, case-insensitive keys, and unknown text", () => {
    expect(
      parsePasteQuery(
        'FROM:"Visual Studio Code" device:mac-a BOARD:"board 1" foo:bar misc:"Keep Together" TyPe:image',
      ),
    ).toEqual({
      text: ["foo:bar", "misc:keep together"],
      types: ["image"],
      apps: ["Visual Studio Code"],
      devices: ["mac-a"],
      dates: [],
      pinboards: ["board 1"],
    });
  });

  it("keeps bare quoted phrases as one term and empty filters as text", () => {
    expect(parsePasteQuery('"Quarterly Roadmap" APP: type:')).toEqual({
      text: ["quarterly roadmap", "app:", "type:"],
      types: [],
      apps: [],
      devices: [],
      dates: [],
      pinboards: [],
    });
  });

  it("keeps a quoted URL phrase containing a colon as text", () => {
    expect(parsePasteQuery('"https://example.com/a b"')).toEqual({
      text: ["https://example.com/a b"],
      types: [],
      apps: [],
      devices: [],
      dates: [],
      pinboards: [],
    });
  });

  it("treats Object.prototype property names before colons as ordinary text tokens", () => {
    expect(
      parsePasteQuery(
        'constructor:test __proto__:test toString:foo valueOf:bar hasOwnProperty:baz CONSTRUCTOR:"Quoted Class" type:text',
      ),
    ).toEqual({
      text: [
        "constructor:test",
        "__proto__:test",
        "tostring:foo",
        "valueof:bar",
        "hasownproperty:baz",
        "constructor:quoted class",
      ],
      types: ["text"],
      apps: [],
      devices: [],
      dates: [],
      pinboards: [],
    });
  });
});

describe("searchPasteItems", () => {
  it("scores text matches and uses copiedAt to break equal-score ties", () => {
    const items = [
      makeItem("title-old", {
        title: "Invoice archive",
        copiedAt: "2026-07-14T10:00:00.000Z",
      }),
      makeItem("payload-newest", {
        copiedAt: "2026-07-16T11:00:00.000Z",
        payload: { revision: "r-payload", text: "Invoice body" },
      }),
      makeItem("title-new", {
        title: "Latest invoice",
        copiedAt: "2026-07-15T10:00:00.000Z",
      }),
      makeItem("ocr", {
        copiedAt: "2026-07-16T12:00:00.000Z",
        ocrText: "scanned invoice",
      }),
    ];

    expect(searchPasteItems(items, "invoice").map(({ id }) => id)).toEqual([
      "title-new",
      "title-old",
      "payload-newest",
      "ocr",
    ]);
  });

  it("returns an empty query newest-first and remains stable for exact ties", () => {
    const items = [
      makeItem("same-time-first", {
        copiedAt: "2026-07-15T10:00:00.000Z",
      }),
      makeItem("newest", { copiedAt: "2026-07-16T10:00:00.000Z" }),
      makeItem("same-time-second", {
        copiedAt: "2026-07-15T10:00:00.000Z",
      }),
    ];
    const original = structuredClone(items);

    expect(searchPasteItems(items, "").map(({ id }) => id)).toEqual([
      "newest",
      "same-time-first",
      "same-time-second",
    ]);
    expect(items).toEqual(original);
  });

  it("ORs values within a filter category and ANDs different categories", () => {
    const items = [
      makeItem("image-preview", {
        kind: "image",
        sourceApp: { name: "Preview", bundleId: "com.apple.Preview" },
        sourceDeviceId: "mac-a",
        pinboardId: "board-1",
      }),
      makeItem("pdf-chrome", {
        kind: "pdf",
        sourceApp: { name: "Google Chrome", bundleId: "com.google.Chrome" },
        sourceDeviceId: "mac-b",
        pinboardId: "board-1",
      }),
      makeItem("wrong-type", {
        kind: "text",
        sourceApp: { name: "Preview" },
        sourceDeviceId: "mac-a",
        pinboardId: "board-1",
      }),
      makeItem("wrong-app", {
        kind: "image",
        sourceApp: { name: "Photos" },
        sourceDeviceId: "mac-a",
        pinboardId: "board-1",
      }),
      makeItem("wrong-device", {
        kind: "image",
        sourceApp: { name: "Preview" },
        sourceDeviceId: "iphone-a",
        pinboardId: "board-1",
      }),
      makeItem("wrong-board", {
        kind: "image",
        sourceApp: { name: "Preview" },
        sourceDeviceId: "mac-a",
        pinboardId: "board-2",
      }),
    ];

    expect(
      searchPasteItems(
        items,
        "type:IMAGE type:pdf app:preview app:chrome device:mac-a device:mac-b board:BOARD-1",
      ).map(({ id }) => id),
    ).toEqual(["image-preview", "pdf-chrome"]);
  });

  it("supports UTC relative and exact date filters with an injected clock", () => {
    const items = [
      makeItem("today", { copiedAt: "2026-07-16T00:00:00.000Z" }),
      makeItem("week", { copiedAt: "2026-07-10T12:00:00.000Z" }),
      makeItem("too-old-for-week", {
        copiedAt: "2026-07-09T11:59:59.999Z",
      }),
      makeItem("month", { copiedAt: "2026-06-20T12:00:00.000Z" }),
      makeItem("too-old-for-month", {
        copiedAt: "2026-06-16T11:59:59.999Z",
      }),
      makeItem("exact-date", { copiedAt: "2026-07-01T23:59:59.999Z" }),
      makeItem("future", { copiedAt: "2026-07-17T12:00:00.000Z" }),
    ];

    const weekResults = searchPasteItems(items, "date:week", {
      now: NOW,
    }).map(({ id }) => id);
    const monthResults = searchPasteItems(items, "date:month", {
      now: NOW,
    }).map(({ id }) => id);

    expect(
      searchPasteItems(items, "date:today", { now: NOW }).map(({ id }) => id),
    ).toEqual(["today"]);
    expect(weekResults).not.toContain("future");
    expect(weekResults).toEqual(["today", "week"]);
    expect(monthResults).not.toContain("future");
    expect(monthResults).toEqual([
      "today",
      "week",
      "too-old-for-week",
      "exact-date",
      "month",
    ]);
    expect(
      searchPasteItems(items, "date:2026-07-01", { now: NOW }).map(
        ({ id }) => id,
      ),
    ).toEqual(["exact-date"]);
    expect(searchPasteItems(items, "date:someday", { now: NOW })).toEqual([]);
  });

  it.each([
    ["title", { title: "needle" }],
    [
      "urlMeta title",
      { kind: "url", payload: { revision: "r-url-meta", text: "https://example.com", urlMeta: { title: "needle page" } } },
    ],
    [
      "urlMeta hostname",
      { kind: "url", payload: { revision: "r-url-host", text: "https://needle.org", urlMeta: { hostname: "needle.org" } } },
    ],
    [
      "URL payload text",
      { kind: "url", payload: { revision: "r-url-text", text: "https://needle.test" } },
    ],
    [
      "URL payload html",
      { kind: "url", payload: { revision: "r-url-html", html: '<a href="https://needle.test">link</a>' } },
    ],
    ["source app name", { sourceApp: { name: "Needle App" } }],
    ["source app bundle id", { sourceApp: { bundleId: "com.needle.app" } }],
    ["source device", { sourceDeviceId: "needle-mac" }],
    [
      "file path including filename and extension",
      { payload: { revision: "r-file", filePaths: ["/tmp/needle.pdf"] } },
    ],
    ["OCR text", { ocrText: "needle scan" }],
    [
      "media type",
      { payload: { revision: "r-media", mediaType: "image/needle" } },
    ],
  ] satisfies Array<[string, Partial<PasteItem>]>) (
    "searches %s",
    (_label, overrides) => {
      const matching = makeItem("matching", overrides);
      const unrelated = makeItem("unrelated");

      expect(
        searchPasteItems([unrelated, matching], "NeEdLe").map(({ id }) => id),
      ).toEqual(["matching"]);
    },
  );

  it("ANDs ordinary terms even when each term matches a different field", () => {
    const items = [
      makeItem("all-terms", {
        title: "Roadmap",
        sourceApp: { name: "Preview" },
        payload: { revision: "r-all", text: "Quarterly Plan" },
      }),
      makeItem("missing-phrase", {
        title: "Roadmap",
        sourceApp: { name: "Preview" },
      }),
    ];

    expect(
      searchPasteItems(items, 'roadmap preview "quarterly plan"').map(
        ({ id }) => id,
      ),
    ).toEqual(["all-terms"]);
  });

  it("searches a quoted URL phrase containing a colon", () => {
    const items = [
      makeItem("matching", {
        payload: {
          revision: "r-matching",
          text: "Open https://example.com/a b for details",
        },
      }),
      makeItem("unrelated", {
        payload: { revision: "r-unrelated", text: "No matching URL here" },
      }),
    ];

    expect(
      searchPasteItems(items, '"https://example.com/a b"').map(({ id }) => id),
    ).toEqual(["matching"]);
  });

  it("supports createdFromMs/createdToMs and timezone-aware date filters for UTC+8 00:00-07:59", () => {
    // 2026-07-16 01:00:00+08:00 === 2026-07-15T17:00:00.000Z (still 2026-07-15 in UTC)
    const utcPlus8EarlyMorning = "2026-07-15T17:00:00.000Z";
    const items = [
      makeItem("two-days-ago-late", { copiedAt: "2026-07-14T15:59:59.999Z" }), // 2026-07-14 23:59:59.999+08
      makeItem("yesterday-start", { copiedAt: "2026-07-14T16:00:00.000Z" }),   // 2026-07-15 00:00:00.000+08
      makeItem("yesterday-noon", { copiedAt: "2026-07-15T04:00:00.000Z" }),    // 2026-07-15 12:00:00.000+08
      makeItem("yesterday-end", { copiedAt: "2026-07-15T15:59:59.999Z" }),     // 2026-07-15 23:59:59.999+08
      makeItem("today-start", { copiedAt: "2026-07-15T16:00:00.000Z" }),       // 2026-07-16 00:00:00.000+08
      makeItem("today-0130", { copiedAt: "2026-07-15T17:30:00.000Z" }),        // 2026-07-16 01:30:00.000+08
      makeItem("today-end", { copiedAt: "2026-07-16T15:59:59.999Z" }),         // 2026-07-16 23:59:59.999+08
      makeItem("tomorrow-start", { copiedAt: "2026-07-16T16:00:00.000Z" }),    // 2026-07-17 00:00:00.000+08
    ];

    const todayFromMs = Date.parse("2026-07-15T16:00:00.000Z");
    const todayToMs = Date.parse("2026-07-16T15:59:59.999Z");
    const yesterdayFromMs = Date.parse("2026-07-14T16:00:00.000Z");
    const yesterdayToMs = Date.parse("2026-07-15T15:59:59.999Z");

    // Structured createdFromMs / createdToMs bounds
    expect(
      searchPasteItems(items, "", {
        createdFromMs: todayFromMs,
        createdToMs: todayToMs,
      }).map(({ id }) => id),
    ).toEqual(["today-end", "today-0130", "today-start"]);

    expect(
      searchPasteItems(items, "", {
        createdFromMs: yesterdayFromMs,
        createdToMs: yesterdayToMs,
      }).map(({ id }) => id),
    ).toEqual(["yesterday-end", "yesterday-noon", "yesterday-start"]);

    // One-sided and inverted bounds
    expect(
      searchPasteItems(items, "", { createdFromMs: Date.parse("2026-07-16T15:59:59.999Z") }).map(({ id }) => id),
    ).toEqual(["tomorrow-start", "today-end"]);
    expect(
      searchPasteItems(items, "", { createdToMs: Date.parse("2026-07-14T16:00:00.000Z") }).map(({ id }) => id),
    ).toEqual(["yesterday-start", "two-days-ago-late"]);
    expect(
      searchPasteItems(items, "", { createdFromMs: todayToMs + 1, createdToMs: todayFromMs }),
    ).toEqual([]);
    expect(
      searchPasteItems(items, "", { createdFromMs: Number.NaN }),
    ).toEqual([]);

    // Explicit epoch-ms date: range query syntax
    const todayRangeClause = `date:${formatTimestampRangeDateFilter({
      createdFromMs: todayFromMs,
      createdToMs: todayToMs,
    })}`;
    expect(searchPasteItems(items, todayRangeClause).map(({ id }) => id)).toEqual([
      "today-end",
      "today-0130",
      "today-start",
    ]);
    expect(
      searchPasteItems(items, `date:${yesterdayFromMs}..${yesterdayToMs}`).map(({ id }) => id),
    ).toEqual(["yesterday-end", "yesterday-noon", "yesterday-start"]);
    expect(
      searchPasteItems(items, `date:${todayToMs + 1}..${todayFromMs}`),
    ).toEqual([]);
    expect(searchPasteItems(items, "date:..")).toEqual([]);

    // timezoneOffsetMinutes: +480 (UTC+8) makes date:today / date:yesterday / date:YYYY-MM-DD match local day
    expect(
      searchPasteItems(items, "date:today", {
        now: utcPlus8EarlyMorning,
        timezoneOffsetMinutes: 480,
      }).map(({ id }) => id),
    ).toEqual(["today-end", "today-0130", "today-start"]);

    expect(
      searchPasteItems(items, "date:yesterday", {
        now: utcPlus8EarlyMorning,
        timezoneOffsetMinutes: 480,
      }).map(({ id }) => id),
    ).toEqual(["yesterday-end", "yesterday-noon", "yesterday-start"]);

    expect(
      searchPasteItems(items, "date:2026-07-15", {
        now: utcPlus8EarlyMorning,
        timezoneOffsetMinutes: 480,
      }).map(({ id }) => id),
    ).toEqual(["yesterday-end", "yesterday-noon", "yesterday-start"]);

    // Backwards compatibility: omitting timezoneOffsetMinutes keeps UTC semantics
    expect(
      searchPasteItems(items, "date:today", { now: utcPlus8EarlyMorning }).map(({ id }) => id),
    ).toEqual(["today-0130", "today-start", "yesterday-end", "yesterday-noon"]);
  });

  it("computes contiguous non-overlapping local calendar day ranges via localDayTimestampRange", () => {
    const reference = new Date(2026, 6, 16, 1, 15, 0, 0);
    const today = localDayTimestampRange(reference, 0);
    const yesterday = localDayTimestampRange(reference, -1);

    expect(yesterday.createdToMs + 1).toBe(today.createdFromMs);
    expect(reference.getTime()).toBeGreaterThanOrEqual(today.createdFromMs);
    expect(reference.getTime()).toBeLessThanOrEqual(today.createdToMs);

    const localStartItem = makeItem("local-today-start", {
      copiedAt: new Date(today.createdFromMs).toISOString(),
    });
    const localYesterdayEndItem = makeItem("local-yesterday-end", {
      copiedAt: new Date(yesterday.createdToMs).toISOString(),
    });
    expect(
      searchPasteItems(
        [localYesterdayEndItem, localStartItem],
        `date:${formatTimestampRangeDateFilter(today)}`,
      ).map(({ id }) => id),
    ).toEqual(["local-today-start"]);
    expect(
      searchPasteItems(
        [localYesterdayEndItem, localStartItem],
        `date:${formatTimestampRangeDateFilter(yesterday)}`,
      ).map(({ id }) => id),
    ).toEqual(["local-yesterday-end"]);

    expect(() => localDayTimestampRange("not-a-date")).toThrow(RangeError);
    expect(() => formatTimestampRangeDateFilter({ createdFromMs: 10, createdToMs: 5 })).toThrow(RangeError);
  });

  it("searches prototype-key colon queries without throwing TypeError", () => {
    const items = [
      makeItem("ctor-match", {
        payload: { revision: "r-ctor", text: "Notes on constructor:test behavior" },
      }),
      makeItem("proto-match", {
        payload: { revision: "r-proto", text: "Edge case __proto__:test value" },
      }),
      makeItem("other", {
        payload: { revision: "r-other", text: "Unrelated snippet" },
      }),
    ];

    expect(
      searchPasteItems(items, "constructor:test").map(({ id }) => id),
    ).toEqual(["ctor-match"]);
    expect(
      searchPasteItems(items, "__proto__:test").map(({ id }) => id),
    ).toEqual(["proto-match"]);
  });
});
