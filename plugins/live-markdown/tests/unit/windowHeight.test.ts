import { describe, expect, it } from "vitest";
import {
  DEFAULT_WINDOW_HEIGHT_PX,
  MAX_WINDOW_HEIGHT_PX,
  MIN_WINDOW_HEIGHT_PX,
  WINDOW_HEIGHT_MAP,
  normalizeWindowHeightPreset,
  resolveWindowHeightPx
} from "../../src/core/windowHeight";

describe("windowHeight helpers", () => {
  it("maps presets to expected pixel heights with small-screen-friendly default", () => {
    expect(DEFAULT_WINDOW_HEIGHT_PX).toBe(620);
    expect(WINDOW_HEIGHT_MAP).toEqual({
      compact: 540,
      default: 620,
      tall: 720,
      large: 820
    });
    expect(resolveWindowHeightPx("compact")).toBe(540);
    expect(resolveWindowHeightPx("default")).toBe(620);
    expect(resolveWindowHeightPx("tall")).toBe(720);
    expect(resolveWindowHeightPx("large")).toBe(820);
  });

  it("normalizes unknown presets to default and clamps numeric heights", () => {
    expect(normalizeWindowHeightPreset("compact")).toBe("compact");
    expect(normalizeWindowHeightPreset("unknown")).toBe("default");
    expect(normalizeWindowHeightPreset(undefined)).toBe("default");

    expect(resolveWindowHeightPx(undefined)).toBe(620);
    expect(resolveWindowHeightPx("unknown")).toBe(620);
    expect(resolveWindowHeightPx(100)).toBe(MIN_WINDOW_HEIGHT_PX);
    expect(resolveWindowHeightPx(5000)).toBe(MAX_WINDOW_HEIGHT_PX);
    expect(resolveWindowHeightPx(680.4)).toBe(680);
  });
});
