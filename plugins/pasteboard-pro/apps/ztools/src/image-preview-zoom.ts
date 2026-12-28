export const MIN_LIGHTBOX_SCALE = 0.25;
export const MAX_LIGHTBOX_SCALE = 5;
export const LIGHTBOX_STAGE_PADDING = 24;

/** Immutable zoom/pan state of the floating image lightbox. */
export type LightboxViewState = Readonly<{
  scale: number;
  offsetX: number;
  offsetY: number;
}>;

const MIN_FIT_SCALE = 0.05;
const DEFAULT_SCALE = 1;
const DOUBLE_CLICK_TOLERANCE = 0.03;

const isPositiveFinite = (value: number): boolean => Number.isFinite(value) && value > 0;
const finiteOr = (value: number, fallback: number): number => (Number.isFinite(value) ? value : fallback);

/**
 * Fit scale keeping the whole image inside the padded stage; small images stay 1:1.
 * @example computeFitScale(800, 600, 3200, 2400) // 0.23
 */
export function computeFitScale(
  stageWidth: number,
  stageHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  padding: number = LIGHTBOX_STAGE_PADDING,
): number {
  if (![stageWidth, stageHeight, naturalWidth, naturalHeight].every(isPositiveFinite)) return DEFAULT_SCALE;
  const inset = finiteOr(padding, LIGHTBOX_STAGE_PADDING);
  const availW = Math.max(1, stageWidth - inset * 2);
  const availH = Math.max(1, stageHeight - inset * 2);
  const ratio = Math.min(availW / naturalWidth, availH / naturalHeight);
  return ratio >= 1 ? 1 : Math.max(MIN_FIT_SCALE, ratio);
}

/** Clamp a zoom level between the adaptive floor (min of 0.25 and fitScale) and 500%. @example clampLightboxScale(10, 0.23) // 5 */
export function clampLightboxScale(scale: number, fitScale: number): number {
  const safeFit = isPositiveFinite(fitScale) ? fitScale : DEFAULT_SCALE;
  const min = Math.min(MIN_LIGHTBOX_SCALE, safeFit);
  const target = Number.isFinite(scale) ? scale : safeFit;
  return Math.min(MAX_LIGHTBOX_SCALE, Math.max(min, target));
}

/**
 * Center an axis that fits; otherwise allow panning only until image and stage edges align.
 * @example clampLightboxOffset(999, -999, 1, 800, 600, 1600, 300) // { offsetX: 400, offsetY: 0 }
 */
export function clampLightboxOffset(
  offsetX: number,
  offsetY: number,
  scale: number,
  stageWidth: number,
  stageHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): { offsetX: number; offsetY: number } {
  if (![scale, stageWidth, stageHeight, naturalWidth, naturalHeight].every(isPositiveFinite)) {
    return { offsetX: 0, offsetY: 0 };
  }
  const clampAxis = (offset: number, rendered: number, stage: number): number => {
    const max = Math.max(0, (rendered - stage) / 2);
    if (max === 0) return 0;
    return Math.min(max, Math.max(-max, finiteOr(offset, 0)));
  };
  return {
    offsetX: clampAxis(offsetX, naturalWidth * scale, stageWidth),
    offsetY: clampAxis(offsetY, naturalHeight * scale, stageHeight),
  };
}

/**
 * Zoom to `nextScale` while keeping the image point under the pointer fixed.
 * Pointer coordinates are relative to the stage's top-left corner.
 * @example zoomAroundPoint({ scale: 1, offsetX: 0, offsetY: 0 }, 1.5, 600, 450, 800, 600, 800, 600)
 */
export function zoomAroundPoint(
  state: LightboxViewState,
  nextScale: number,
  pointerX: number,
  pointerY: number,
  stageWidth: number,
  stageHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): { scale: number; offsetX: number; offsetY: number } {
  const scale = clampLightboxScale(nextScale, computeFitScale(stageWidth, stageHeight, naturalWidth, naturalHeight));
  const px = finiteOr(pointerX, stageWidth / 2) - stageWidth / 2;
  const py = finiteOr(pointerY, stageHeight / 2) - stageHeight / 2;
  const prevScale = isPositiveFinite(state.scale) ? state.scale : 1;
  const worldX = (px - finiteOr(state.offsetX, 0)) / prevScale;
  const worldY = (py - finiteOr(state.offsetY, 0)) / prevScale;
  const { offsetX, offsetY } = clampLightboxOffset(
    px - worldX * scale,
    py - worldY * scale,
    scale,
    stageWidth,
    stageHeight,
    naturalWidth,
    naturalHeight,
  );
  return { scale, offsetX, offsetY };
}

/** Double-click toggles fit -> 1:1 (or 200% for small images) -> fit. @example nextDoubleClickScale(0.23, 0.23) // 1 */
export function nextDoubleClickScale(currentScale: number, fitScale: number): number {
  if (Math.abs(currentScale - fitScale) < DOUBLE_CLICK_TOLERANCE) return fitScale < 0.97 ? 1 : 2;
  return fitScale;
}

/** Resolve the adjacent image id, or undefined at gallery edges / for unknown ids. */
export function resolveAdjacentImageId(
  imageIds: readonly string[],
  currentId: string,
  delta: -1 | 1,
): string | undefined {
  const index = imageIds.indexOf(currentId);
  if (index < 0) return undefined;
  const target = index + delta;
  return target >= 0 && target < imageIds.length ? imageIds[target] : undefined;
}
