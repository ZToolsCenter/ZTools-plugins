export const shareSizes = {
  wide: { width: 1600, height: 900, label: "横版 · 16:9" },
  square: { width: 1080, height: 1080, label: "方形 · 1:1" },
  portrait: { width: 1080, height: 1440, label: "竖版 · 3:4" },
  story: { width: 1080, height: 1920, label: "故事 · 9:16" }
} as const;

export const shareBackgrounds = {
  fjord: { label: "雾蓝", colors: ["#C2F2EA", "#7DB8F1", "#6459BD"] },
  dawn: { label: "日出", colors: ["#FFF0B6", "#FFAD93", "#C97AB2"] },
  meadow: { label: "青苔", colors: ["#E2EDC8", "#85C0AB", "#337B77"] },
  iris: { label: "鸢尾", colors: ["#F7DFF1", "#BEA4F8", "#686BDF"] },
  ink: { label: "夜幕", colors: ["#324362", "#192638", "#0E1320"] }
} as const;

export type ShareSize = keyof typeof shareSizes;
export type ShareGradient = keyof typeof shareBackgrounds;

export interface ShareSettings {
  frame: "none" | "browser" | "device";
  size: ShareSize;
  background: ShareGradient | "solid";
  color: string;
  /** Percent of the canvas short edge. */
  padding: number;
  /** Corner radius in output pixels. */
  radius: number;
  /** Shadow strength in percent. */
  shadow: number;
}

export function defaultShareSettings(): ShareSettings {
  return {
    frame: "browser", size: "wide", background: "fjord", color: "#F0EFEA",
    padding: 10, radius: 24, shadow: 50
  };
}

function bounded(value: unknown, maximum: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(maximum, Math.round(value))) : fallback;
}

// The same strict allowlist protects restored preferences and the preload's SVG input.
export function normalizeShareSettings(saved: unknown): ShareSettings {
  const fallback = defaultShareSettings();
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return fallback;
  const raw = saved as Partial<ShareSettings>;
  return {
    frame: raw.frame === "none" || raw.frame === "browser" || raw.frame === "device" ? raw.frame : fallback.frame,
    size: typeof raw.size === "string" && Object.hasOwn(shareSizes, raw.size) ? raw.size : fallback.size,
    background: typeof raw.background === "string" &&
      (raw.background === "solid" || Object.hasOwn(shareBackgrounds, raw.background)) ? raw.background : fallback.background,
    color: typeof raw.color === "string" && /^#[0-9A-Fa-f]{6}$/.test(raw.color) ? raw.color : fallback.color,
    padding: bounded(raw.padding, 32, fallback.padding),
    radius: bounded(raw.radius, 80, fallback.radius),
    shadow: bounded(raw.shadow, 100, fallback.shadow)
  };
}
