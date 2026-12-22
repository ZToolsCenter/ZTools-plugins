import { describe, expect, it } from "vitest";
import {
  estimateTimelineCardSize,
  estimateTimelineViewport,
  timelineFocusOffset,
  timelineRange,
} from "../src/virtual-timeline";

describe("virtual timeline", () => {
  it("estimates initial card sizes accurately across uiVersion, orientation, and density", () => {
    expect(estimateTimelineCardSize("modern", false, false)).toBe(264);
    expect(estimateTimelineCardSize("modern", false, true)).toBe(200);
    expect(estimateTimelineCardSize("classic", false, false)).toBe(220);
    expect(estimateTimelineCardSize("classic", false, true)).toBe(148);
    expect(estimateTimelineCardSize("modern", true, false)).toBe(270);
    expect(estimateTimelineCardSize("modern", true, true)).toBe(180);
    expect(estimateTimelineCardSize("classic", true, false)).toBe(142);
    expect(estimateTimelineCardSize("classic", true, true)).toBe(108);
  });

  it("estimates initial viewport from window dimensions deducting timeline chrome with safe clamps", () => {
    expect(estimateTimelineViewport(false, { innerWidth: 1440, innerHeight: 360 })).toBe(1394);
    expect(estimateTimelineViewport(true, { innerWidth: 420, innerHeight: 900 })).toBe(730);
    expect(estimateTimelineViewport(true, { innerWidth: 420, innerHeight: 200 })).toBe(120);
    expect(estimateTimelineViewport(true, { innerWidth: 420, innerHeight: 80 })).toBe(80);
    expect(estimateTimelineViewport(false, { innerWidth: 0, innerHeight: 0 })).toBe(800);
    expect(estimateTimelineViewport(true, undefined)).toBe(800);
  });

  it("bounds rendering at the start, middle, and end of 10,000 records", () => {
    for (const stride of [252, 154, 116]) {
      for (const offset of [0, 5000 * stride, 10000 * stride]) {
        const { start, end } = timelineRange(10000, stride, offset, 900);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeLessThanOrEqual(10000);
        expect(end - start).toBeGreaterThanOrEqual(30);
        expect(end - start).toBeLessThanOrEqual(50);
      }
    }
  });

  it("handles empty and shortened search results at an old scroll position", () => {
    expect(timelineRange(0, 154, 50000, 500)).toEqual({ start: 0, end: 0 });
    expect(timelineRange(2, 154, 50000, 500)).toEqual({ start: 0, end: 2 });
  });

  it("reveals unmounted focus targets and keeps already visible targets stable", () => {
    expect(timelineFocusOffset(0, 154, 142, 9000, 500)).toBe(0);
    const offset = timelineFocusOffset(9999, 154, 142, 0, 500);
    expect(offset + 500).toBe(9999 * 154 + 142);
    const range = timelineRange(10000, 154, offset, 500);
    expect(range.end).toBe(10000);
    expect(timelineFocusOffset(3, 154, 142, 400, 500)).toBe(400);
    expect(timelineFocusOffset(3, 154, 142, 0, 100)).toBe(462);
  });
});
