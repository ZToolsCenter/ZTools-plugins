export type WhatsNewBadgeClass =
  | "badge--violet"
  | "badge--blue"
  | "badge--emerald"
  | "badge--pink"
  | "badge--amber"
  | "badge--cyan"
  | "badge--slate";

export type WhatsNewFeature = Readonly<{
  icon: string;
  title: string;
  badge: string;
  tagClass: WhatsNewBadgeClass;
  desc: string;
}>;

export type WhatsNewRelease = Readonly<{
  version: string;
  date?: string | undefined;
  title: string;
  subtitle: string;
  features: readonly WhatsNewFeature[];
}>;

type SectionMeta = Readonly<{
  icon: string;
  badge: string;
  tagClass: WhatsNewBadgeClass;
}>;

type RawBullet = {
  top: string;
  subs: string[];
  section: string | undefined;
};

const VERSION_HEADING_PATTERN =
  /^##\s+\[?v?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?)\]?(?:\s*[-–—]\s*([^\n]+))?\s*$/;
const SECTION_HEADING_PATTERN = /^###\s+(.+?)\s*$/;
const TOP_BULLET_PATTERN = /^(?:[-*])\s+(.+)$/;
const SUB_BULLET_PATTERN = /^\s+(?:[-*])\s+(.+)$/;
const BOLD_PREFIX_PATTERN = /^\*\*(.+?)\*\*\s*(?:[：:]\s*)?(.*)$/;

const UNNAMED_SECTION_META: SectionMeta = {
  icon: "✨",
  badge: "更新",
  tagClass: "badge--cyan",
};

const SECTION_META_BY_KEY = new Map<string, SectionMeta>([
  ["新增", { icon: "✨", badge: "新增", tagClass: "badge--violet" }],
  ["新特性", { icon: "✨", badge: "新增", tagClass: "badge--violet" }],
  ["added", { icon: "✨", badge: "新增", tagClass: "badge--violet" }],
  ["features", { icon: "✨", badge: "新增", tagClass: "badge--violet" }],
  ["优化", { icon: "⚡", badge: "优化", tagClass: "badge--blue" }],
  ["改进", { icon: "⚡", badge: "优化", tagClass: "badge--blue" }],
  ["性能", { icon: "⚡", badge: "优化", tagClass: "badge--blue" }],
  ["improved", { icon: "⚡", badge: "优化", tagClass: "badge--blue" }],
  ["performance", { icon: "⚡", badge: "优化", tagClass: "badge--blue" }],
  ["修复", { icon: "🛠️", badge: "修复", tagClass: "badge--emerald" }],
  ["fixed", { icon: "🛠️", badge: "修复", tagClass: "badge--emerald" }],
  ["bug fixes", { icon: "🛠️", badge: "修复", tagClass: "badge--emerald" }],
  ["安全", { icon: "🛡️", badge: "安全", tagClass: "badge--pink" }],
  ["security", { icon: "🛡️", badge: "安全", tagClass: "badge--pink" }],
]);

const CHANGE_SECTION_KEYS = new Set([
  "变更",
  "移除",
  "废弃",
  "changed",
  "removed",
  "deprecated",
]);

function stripTrailingColon(text: string): string {
  return text.trim().replace(/[：:]+$/, "").trim();
}

function resolveSectionMeta(heading: string | undefined): SectionMeta {
  if (heading === undefined) {
    return UNNAMED_SECTION_META;
  }
  const trimmed = heading.trim();
  const key = trimmed.toLowerCase();
  const known = SECTION_META_BY_KEY.get(key);
  if (known !== undefined) {
    return known;
  }
  if (CHANGE_SECTION_KEYS.has(key)) {
    return { icon: "📦", badge: trimmed, tagClass: "badge--amber" };
  }
  return { icon: "📝", badge: trimmed, tagClass: "badge--slate" };
}

function splitAtSeparator(
  text: string,
  pattern: RegExp,
): Readonly<{ title: string; desc: string }> | undefined {
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    const token = match[0];
    if (index === undefined) continue;
    const title = text.slice(0, index).trim();
    const desc = text.slice(index + token.length).trim();
    if (title.length >= 4 && title.length <= 28 && desc.length > 0) {
      return { title, desc };
    }
  }
  return undefined;
}

function parseBulletText(bullet: RawBullet): Readonly<{ title: string; desc: string }> {
  const cleanedSubs = bullet.subs
    .map((sub) => stripInlineMarkdown(sub))
    .filter((sub) => sub.length > 0);

  const boldMatch = BOLD_PREFIX_PATTERN.exec(bullet.top.trim());
  if (boldMatch !== null) {
    const rawTitle = boldMatch[1] ?? "";
    const inlineDesc = stripInlineMarkdown(boldMatch[2] ?? "");
    const title = stripTrailingColon(stripInlineMarkdown(rawTitle));
    const descParts = inlineDesc.length > 0 ? [inlineDesc, ...cleanedSubs] : cleanedSubs;
    return { title, desc: descParts.join(" ") };
  }

  const cleanedTop = stripInlineMarkdown(bullet.top);
  if (cleanedSubs.length > 0) {
    return {
      title: stripTrailingColon(cleanedTop),
      desc: cleanedSubs.join(" "),
    };
  }

  if (cleanedTop.length > 24) {
    const colonSplit = splitAtSeparator(cleanedTop, /[：:]/g);
    if (colonSplit !== undefined) {
      return colonSplit;
    }
    const clauseSplit = splitAtSeparator(cleanedTop, /[；。，]/g);
    if (clauseSplit !== undefined) {
      return clauseSplit;
    }
  }

  return { title: cleanedTop, desc: "" };
}

function buildSubtitle(
  features: readonly WhatsNewFeature[],
  date: string | undefined,
  allNamed: boolean,
): string {
  const counts = new Map<string, number>();
  for (const feature of features) {
    counts.set(feature.badge, (counts.get(feature.badge) ?? 0) + 1);
  }
  const summary = allNamed && counts.size > 0
    ? `包含 ${Array.from(counts, ([badge, count]) => `${count} 项${badge}`).join("、")}`
    : `共 ${features.length} 项更新`;
  return date !== undefined && date.length > 0
    ? `${date} 发布 · ${summary}`
    : summary;
}

export function normalizeVersion(version: string): string {
  return version.trim().replace(/^[vV]/, "");
}

export function formatWhatsNewTitle(version: string): string {
  return `Paste剪切板 v${normalizeVersion(version)} 更新说明`;
}

export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseChangelogRelease(
  markdown: string,
  targetVersion: string,
): WhatsNewRelease | undefined {
  const normalizedTarget = normalizeVersion(targetVersion);
  if (normalizedTarget.length === 0) {
    return undefined;
  }

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let inTargetSection = false;
  let releaseDate: string | undefined;
  let currentSection: string | undefined;
  const bullets: RawBullet[] = [];

  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (inTargetSection) {
        break;
      }
      const match = VERSION_HEADING_PATTERN.exec(line);
      if (match !== null && normalizeVersion(match[1] ?? "") === normalizedTarget) {
        inTargetSection = true;
        const parsedDate = match[2]?.trim();
        releaseDate = parsedDate !== undefined && parsedDate.length > 0 ? parsedDate : undefined;
        currentSection = undefined;
      }
      continue;
    }

    if (!inTargetSection) {
      continue;
    }

    const sectionMatch = SECTION_HEADING_PATTERN.exec(line);
    if (sectionMatch !== null) {
      currentSection = sectionMatch[1]?.trim();
      continue;
    }

    const subMatch = SUB_BULLET_PATTERN.exec(line);
    if (subMatch !== null) {
      const currentBullet = bullets.at(-1);
      const text = subMatch[1]?.trim();
      if (currentBullet !== undefined && text !== undefined && text.length > 0) {
        currentBullet.subs.push(text);
      }
      continue;
    }

    const topMatch = TOP_BULLET_PATTERN.exec(line);
    if (topMatch !== null) {
      const text = topMatch[1]?.trim();
      if (text !== undefined && text.length > 0) {
        bullets.push({ top: text, subs: [], section: currentSection });
      }
    }
  }

  if (!inTargetSection) {
    return undefined;
  }

  let allNamed = true;
  const features: WhatsNewFeature[] = [];
  for (const bullet of bullets) {
    if (bullet.section === undefined) {
      allNamed = false;
    }
    const meta = resolveSectionMeta(bullet.section);
    const { title, desc } = parseBulletText(bullet);
    if (title.length === 0) {
      continue;
    }
    features.push({
      icon: meta.icon,
      title,
      badge: meta.badge,
      tagClass: meta.tagClass,
      desc,
    });
  }

  const subtitle = buildSubtitle(features, releaseDate, allNamed);
  return {
    version: normalizedTarget,
    ...(releaseDate !== undefined ? { date: releaseDate } : {}),
    title: formatWhatsNewTitle(normalizedTarget),
    subtitle,
    features,
  };
}

export function buildWhatsNewRelease(
  markdown: string,
  targetVersion: string,
): WhatsNewRelease {
  const parsed = parseChangelogRelease(markdown, targetVersion);
  if (parsed !== undefined && parsed.features.length > 0) {
    return parsed;
  }
  const normalized = normalizeVersion(targetVersion) || targetVersion;
  return {
    version: normalized,
    title: formatWhatsNewTitle(targetVersion),
    subtitle: "包含多项功能改进与稳定性修复",
    features: [
      {
        icon: "✨",
        title: "版本已更新",
        badge: "更新",
        tagClass: "badge--violet",
        desc: "当前版本已包含最新优化与问题修复，详细记录请查看 CHANGELOG.md。",
      },
    ],
  };
}
