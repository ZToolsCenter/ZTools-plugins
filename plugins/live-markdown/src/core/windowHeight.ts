export type WindowHeightPreset = "compact" | "default" | "tall" | "large";

export const WINDOW_HEIGHT_MAP: Record<WindowHeightPreset, number> = {
  compact: 540,
  default: 620,
  tall: 720,
  large: 820
};

export const DEFAULT_WINDOW_HEIGHT_PRESET: WindowHeightPreset = "default";
export const DEFAULT_WINDOW_HEIGHT_PX = WINDOW_HEIGHT_MAP[DEFAULT_WINDOW_HEIGHT_PRESET];
export const MIN_WINDOW_HEIGHT_PX = 420;
export const MAX_WINDOW_HEIGHT_PX = 1200;

export function normalizeWindowHeightPreset(value: unknown): WindowHeightPreset {
  if (value === "compact" || value === "default" || value === "tall" || value === "large") {
    return value;
  }
  return DEFAULT_WINDOW_HEIGHT_PRESET;
}

export function resolveWindowHeightPx(value: unknown): number {
  if (value === "compact" || value === "default" || value === "tall" || value === "large") {
    return WINDOW_HEIGHT_MAP[value];
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(MIN_WINDOW_HEIGHT_PX, Math.min(MAX_WINDOW_HEIGHT_PX, Math.round(value)));
  }
  return DEFAULT_WINDOW_HEIGHT_PX;
}
