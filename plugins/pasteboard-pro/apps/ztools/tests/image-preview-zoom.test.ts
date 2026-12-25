import { describe, expect, it } from "vitest";
import {
  LIGHTBOX_STAGE_PADDING,
  MAX_LIGHTBOX_SCALE,
  MIN_LIGHTBOX_SCALE,
  clampLightboxOffset,
  clampLightboxScale,
  computeFitScale,
  nextDoubleClickScale,
  resolveAdjacentImageId,
  zoomAroundPoint,
  type LightboxViewState,
} from "../src/image-preview-zoom";

describe("floating image lightbox math", () => {
  it("exposes the documented zoom bounds and stage padding", () => {
    expect(MIN_LIGHTBOX_SCALE).toBe(0.25);
    expect(MAX_LIGHTBOX_SCALE).toBe(5);
    expect(LIGHTBOX_STAGE_PADDING).toBe(24);
  });

  describe("computeFitScale", () => {
    it("shrinks large images to fit inside the padded stage", () => {
      // 800x600 stage with 24px padding leaves 752x552; 552 / 2400 = 0.23.
      expect(computeFitScale(800, 600, 3200, 2400)).toBe(0.23);
      // Width-limited: 752 / 3200 = 0.235 < 552 / 1200.
      expect(computeFitScale(800, 600, 3200, 1200)).toBe(0.235);
    });

    it("keeps small images at 1:1 instead of forcing them to fill the stage", () => {
      expect(computeFitScale(800, 600, 200, 150)).toBe(1);
      expect(computeFitScale(800, 600, 1, 1)).toBe(1);
    });

    it("returns 1 when the image exactly matches the available box", () => {
      // 800 - 48 = 752, 600 - 48 = 552.
      expect(computeFitScale(800, 600, 752, 552)).toBe(1);
      expect(computeFitScale(800, 600, 753, 553)).toBeLessThan(1);
    });

    it("honors custom padding and floors tiny fit ratios at 0.05", () => {
      expect(computeFitScale(100, 100, 200, 200, 0)).toBe(0.5);
      expect(computeFitScale(800, 600, 100000, 100000)).toBe(0.05);
    });

    it("falls back to 1 for zero, negative, or non-finite dimensions", () => {
      expect(computeFitScale(0, 600, 3200, 2400)).toBe(1);
      expect(computeFitScale(800, -1, 3200, 2400)).toBe(1);
      expect(computeFitScale(800, 600, 0, 2400)).toBe(1);
      expect(computeFitScale(800, 600, 3200, -5)).toBe(1);
      expect(computeFitScale(Number.NaN, 600, 3200, 2400)).toBe(1);
      expect(computeFitScale(800, Number.POSITIVE_INFINITY, 3200, 2400)).toBe(1);
      expect(computeFitScale(800, 600, 3200, Number.NaN)).toBe(1);
      expect(computeFitScale(800, 600, Number.POSITIVE_INFINITY, 2400)).toBe(1);
    });
  });

  describe("clampLightboxScale", () => {
    it("clamps to the documented zoom range", () => {
      expect(clampLightboxScale(1, 1)).toBe(1);
      expect(clampLightboxScale(0.1, 1)).toBe(MIN_LIGHTBOX_SCALE);
      expect(clampLightboxScale(10, 1)).toBe(MAX_LIGHTBOX_SCALE);
      expect(clampLightboxScale(2.5, 1)).toBe(2.5);
    });

    it("follows fitScale below the normal floor for very large images", () => {
      expect(clampLightboxScale(0.23, 0.1)).toBe(0.23);
      expect(clampLightboxScale(0.05, 0.1)).toBe(0.1);
      expect(clampLightboxScale(1, 0.1)).toBe(1);
      expect(clampLightboxScale(9, 0.1)).toBe(MAX_LIGHTBOX_SCALE);
    });

    it("falls back to fitScale for non-finite scales and to 1 for non-finite fit", () => {
      expect(clampLightboxScale(Number.NaN, 1)).toBe(1);
      expect(clampLightboxScale(Number.NaN, 0.1)).toBe(0.1);
      expect(clampLightboxScale(Number.NaN, Number.NaN)).toBe(1);
      expect(clampLightboxScale(Number.POSITIVE_INFINITY, 1)).toBe(1);
      expect(clampLightboxScale(Number.NEGATIVE_INFINITY, 0.1)).toBe(0.1);
      expect(clampLightboxScale(2, Number.NaN)).toBe(2);
      expect(clampLightboxScale(2, Number.POSITIVE_INFINITY)).toBe(2);
    });
  });

  describe("clampLightboxOffset", () => {
    it("re-centers both axes to 0 once the image fits inside the stage", () => {
      expect(clampLightboxOffset(40, -30, 0.5, 800, 600, 800, 600)).toEqual({ offsetX: 0, offsetY: 0 });
    });

    it("limits panning so the stage edge never leaves the image edge", () => {
      expect(clampLightboxOffset(1000, 500, 1, 800, 600, 1600, 1200)).toEqual({ offsetX: 400, offsetY: 300 });
      expect(clampLightboxOffset(-1000, -500, 1, 800, 600, 1600, 1200)).toEqual({ offsetX: -400, offsetY: -300 });
      expect(clampLightboxOffset(120, -80, 1, 800, 600, 1600, 1200)).toEqual({ offsetX: 120, offsetY: -80 });
    });

    it("centers the axis that fits while clamping only the overflowing axis", () => {
      expect(clampLightboxOffset(999, 50, 1, 800, 600, 1600, 300)).toEqual({ offsetX: 400, offsetY: 0 });
      expect(clampLightboxOffset(50, -999, 1, 800, 600, 300, 1200)).toEqual({ offsetX: 0, offsetY: -300 });
    });

    it("treats non-finite offsets as 0 and invalid scales or sizes as no offset", () => {
      expect(clampLightboxOffset(Number.NaN, Number.POSITIVE_INFINITY, 1, 800, 600, 1600, 1200)).toEqual({
        offsetX: 0,
        offsetY: 0,
      });
      expect(clampLightboxOffset(10, 20, 0, 800, 600, 1600, 1200)).toEqual({ offsetX: 0, offsetY: 0 });
      expect(clampLightboxOffset(10, 20, Number.NaN, 800, 600, 1600, 1200)).toEqual({ offsetX: 0, offsetY: 0 });
      expect(clampLightboxOffset(10, 20, 1, 0, 600, 1600, 1200)).toEqual({ offsetX: 0, offsetY: 0 });
      expect(clampLightboxOffset(10, 20, 1, 800, 600, 1600, Number.NaN)).toEqual({ offsetX: 0, offsetY: 0 });
    });
  });

  describe("zoomAroundPoint", () => {
    const stageWidth = 800;
    const stageHeight = 600;
    const centered: LightboxViewState = { scale: 1, offsetX: 0, offsetY: 0 };

    it("keeps the image point under the pointer fixed when no clamping occurs", () => {
      const pointerX = 600;
      const pointerY = 450;
      const next = zoomAroundPoint(centered, 1.5, pointerX, pointerY, stageWidth, stageHeight, 800, 600);
      expect(next).toEqual({ scale: 1.5, offsetX: -100, offsetY: -75 });

      // World point under the pointer is identical before and after the zoom.
      const px = pointerX - stageWidth / 2;
      const py = pointerY - stageHeight / 2;
      const worldBefore = {
        x: (px - centered.offsetX) / centered.scale,
        y: (py - centered.offsetY) / centered.scale,
      };
      const worldAfter = {
        x: (px - next.offsetX) / next.scale,
        y: (py - next.offsetY) / next.scale,
      };
      expect(worldAfter.x).toBeCloseTo(worldBefore.x, 10);
      expect(worldAfter.y).toBeCloseTo(worldBefore.y, 10);
      expect(worldAfter).toEqual({ x: 200, y: 150 });
    });

    it("preserves the anchor from a panned, already zoomed state", () => {
      const state: LightboxViewState = { scale: 2, offsetX: 100, offsetY: -50 };
      const pointerX = 500;
      const pointerY = 350;
      const next = zoomAroundPoint(state, 3, pointerX, pointerY, stageWidth, stageHeight, 1600, 1200);
      expect(next).toEqual({ scale: 3, offsetX: 100, offsetY: -100 });

      const px = pointerX - stageWidth / 2;
      const py = pointerY - stageHeight / 2;
      expect((px - next.offsetX) / next.scale).toBeCloseTo((px - state.offsetX) / state.scale, 10);
      expect((py - next.offsetY) / next.scale).toBeCloseTo((py - state.offsetY) / state.scale, 10);
    });

    it("handles pointers at the top-left corner and the stage center", () => {
      // Top-left pointer pins world point (-400, -300) to screen (0, 0).
      const topLeft = zoomAroundPoint(centered, 1.5, 0, 0, stageWidth, stageHeight, 800, 600);
      expect(topLeft).toEqual({ scale: 1.5, offsetX: 200, offsetY: 150 });
      expect(stageWidth / 2 + topLeft.offsetX + -400 * topLeft.scale).toBe(0);
      expect(stageHeight / 2 + topLeft.offsetY + -300 * topLeft.scale).toBe(0);

      // Center pointer keeps the image centered at every zoom level.
      const center = zoomAroundPoint(centered, 2, stageWidth / 2, stageHeight / 2, stageWidth, stageHeight, 800, 600);
      expect(center).toEqual({ scale: 2, offsetX: 0, offsetY: 0 });
    });

    it("clamps offsets to the stage boundary after a large zoom", () => {
      // A 400x300 image at 4x renders 1600x1200: max pan is (400, 300).
      const next = zoomAroundPoint(centered, 4, 700, 500, stageWidth, stageHeight, 400, 300);
      expect(next.scale).toBe(4);
      expect(next.offsetX).toBe(-400);
      expect(next.offsetY).toBe(-300);
      expect(Math.abs(next.offsetX)).toBeLessThanOrEqual((400 * next.scale - stageWidth) / 2);
      expect(Math.abs(next.offsetY)).toBeLessThanOrEqual((300 * next.scale - stageHeight) / 2);
    });

    it("clamps the requested scale and re-centers when zooming back out", () => {
      expect(zoomAroundPoint(centered, 10, 600, 450, stageWidth, stageHeight, 800, 600).scale).toBe(MAX_LIGHTBOX_SCALE);
      expect(zoomAroundPoint(centered, 0.1, 600, 450, stageWidth, stageHeight, 800, 600)).toEqual({
        scale: MIN_LIGHTBOX_SCALE,
        offsetX: 0,
        offsetY: 0,
      });

      const zoomedIn: LightboxViewState = { scale: 2, offsetX: 400, offsetY: 300 };
      expect(zoomAroundPoint(zoomedIn, 1, 0, 0, stageWidth, stageHeight, 800, 600)).toEqual({
        scale: 1,
        offsetX: 0,
        offsetY: 0,
      });
    });

    it("falls back safely for non-finite state, pointer, or stage inputs", () => {
      const broken: LightboxViewState = { scale: Number.NaN, offsetX: Number.NaN, offsetY: 0 };
      const next = zoomAroundPoint(broken, 1.5, Number.NaN, Number.NaN, stageWidth, stageHeight, 800, 600);
      expect(next.scale).toBe(1.5);
      expect(Number.isFinite(next.offsetX)).toBe(true);
      expect(Number.isFinite(next.offsetY)).toBe(true);

      const noStage = zoomAroundPoint(centered, 2, 400, 300, Number.NaN, Number.NaN, 800, 600);
      expect(noStage).toEqual({ scale: 2, offsetX: 0, offsetY: 0 });
    });
  });

  describe("nextDoubleClickScale", () => {
    it("toggles from fit to 1:1 for large images", () => {
      expect(nextDoubleClickScale(0.23, 0.23)).toBe(1);
      expect(nextDoubleClickScale(0.52, 0.5)).toBe(1);
      expect(nextDoubleClickScale(0.96, 0.96)).toBe(1);
    });

    it("toggles from fit to 200% when the image already fits at 1:1", () => {
      expect(nextDoubleClickScale(1, 1)).toBe(2);
      expect(nextDoubleClickScale(0.97, 0.97)).toBe(2);
      expect(nextDoubleClickScale(1.01, 1)).toBe(2);
    });

    it("returns to fit from 1:1 or 200%, and ignores differences beyond tolerance", () => {
      expect(nextDoubleClickScale(1, 0.23)).toBe(0.23);
      expect(nextDoubleClickScale(2, 1)).toBe(1);
      expect(nextDoubleClickScale(2, 0.23)).toBe(0.23);
      expect(nextDoubleClickScale(0.53, 0.5)).toBe(0.5);
    });
  });

  describe("resolveAdjacentImageId", () => {
    const ids = ["a", "b", "c"] as const;

    it("resolves previous and next images and returns undefined at edges", () => {
      expect(resolveAdjacentImageId(ids, "b", -1)).toBe("a");
      expect(resolveAdjacentImageId(ids, "b", 1)).toBe("c");
      expect(resolveAdjacentImageId(ids, "a", -1)).toBeUndefined();
      expect(resolveAdjacentImageId(ids, "c", 1)).toBeUndefined();
      expect(resolveAdjacentImageId(ids, "missing", 1)).toBeUndefined();
    });
  });
});
