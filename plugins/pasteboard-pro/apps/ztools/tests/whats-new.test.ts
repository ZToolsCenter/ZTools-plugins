import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  CURRENT_APP_VERSION,
  WHATS_NEW_STORAGE_KEY,
  markWhatsNewSeen,
  shouldShowWhatsNew,
} from "../src/whats-new";
import {
  buildWhatsNewRelease,
  formatWhatsNewTitle,
  parseChangelogRelease,
  stripInlineMarkdown,
} from "../src/whats-new-changelog";
import { getBundledWhatsNewRelease } from "../src/whats-new-source";

const CHANGELOG_URL = new URL("../../../CHANGELOG.md", import.meta.url);

describe("whats-new version checker", () => {
  it("shows whats new when no version has been recorded", () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, val: string) => memory.set(key, val),
    };

    expect(shouldShowWhatsNew(storage)).toBe(true);
  });

  it("shows whats new when older version was recorded", () => {
    const memory = new Map<string, string>([[WHATS_NEW_STORAGE_KEY, "1.2.0"]]);
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, val: string) => memory.set(key, val),
    };

    expect(shouldShowWhatsNew(storage)).toBe(true);
  });

  it("suppresses whats new when current version is already recorded", () => {
    const memory = new Map<string, string>([[WHATS_NEW_STORAGE_KEY, CURRENT_APP_VERSION]]);
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, val: string) => memory.set(key, val),
    };

    expect(shouldShowWhatsNew(storage)).toBe(false);
  });

  it("marks current version as seen in storage", () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, val: string) => memory.set(key, val),
    };

    markWhatsNewSeen(storage);
    expect(memory.get(WHATS_NEW_STORAGE_KEY)).toBe(CURRENT_APP_VERSION);
    expect(shouldShowWhatsNew(storage)).toBe(false);
  });
});

describe("release announcement consistency", () => {
  it("matches the runtime version to both manifests and the application package", async () => {
    const versions = await Promise.all([
      new URL("../../../plugin.json", import.meta.url),
      new URL("../public/plugin.json", import.meta.url),
      new URL("../package.json", import.meta.url),
    ].map(async path => JSON.parse(await readFile(path, "utf8")).version as string));
    expect(versions).toEqual([CURRENT_APP_VERSION, CURRENT_APP_VERSION, CURRENT_APP_VERSION]);
  });

  it("uses the shared runtime version and dynamic changelog loader in WhatsNewModal", async () => {
    const [source, realChangelog] = await Promise.all([
      readFile(new URL("../src/components/WhatsNewModal.vue", import.meta.url), "utf8"),
      readFile(CHANGELOG_URL, "utf8"),
    ]);
    expect(source).toContain('from "../whats-new-source"');
    expect(source).not.toContain("const features = [");
    const { descriptor } = parse(source);
    const compiled = compileScript(descriptor, { id: "release-announcement-consistency" });
    const emitted = ts.transpileModule(compiled.content, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports: {
      default?: {
        props: { version: { default: string } };
      };
    } = {};
    runInNewContext(emitted, {
      exports,
      require(specifier: string) {
        if (specifier === "vue") {
          return {
            defineComponent: (value: unknown) => value,
            computed: (getter: () => unknown) => ({ get value() { return getter(); } }),
            onMounted: () => {},
            onUnmounted: () => {},
          };
        }
        if (specifier === "../whats-new") return { CURRENT_APP_VERSION };
        if (specifier === "../whats-new-source") {
          return {
            getBundledWhatsNewRelease: (version: string) =>
              buildWhatsNewRelease(realChangelog, version),
          };
        }
        throw new Error(`Unexpected release announcement dependency: ${specifier}`);
      },
    }, { timeout: 1000 });
    expect(exports.default?.props.version.default).toBe(CURRENT_APP_VERSION);
  });

  it("contains a real CHANGELOG entry matching CURRENT_APP_VERSION", async () => {
    const markdown = await readFile(CHANGELOG_URL, "utf8");
    const parsed = parseChangelogRelease(markdown, CURRENT_APP_VERSION);
    expect(parsed).toBeDefined();
    expect(parsed?.version).toBe(CURRENT_APP_VERSION);
    expect(parsed?.title).toBe(formatWhatsNewTitle(CURRENT_APP_VERSION));
    expect(parsed?.features.length).toBeGreaterThan(0);
    for (const feature of parsed?.features ?? []) {
      expect(feature.title.length).toBeGreaterThan(0);
    }
  });

  it("resolves the bundled CHANGELOG via Vite raw import for CURRENT_APP_VERSION", () => {
    const bundled = getBundledWhatsNewRelease(CURRENT_APP_VERSION);
    expect(bundled.version).toBe(CURRENT_APP_VERSION);
    expect(bundled.title).toBe(formatWhatsNewTitle(CURRENT_APP_VERSION));
    expect(bundled.features.length).toBeGreaterThan(0);
  });

  it("shows the new release once without overwriting the older release record", () => {
    const oldKey = "pasteboard_pro_whats_new_release_1_3_0";
    const memory = new Map([[oldKey, "1.3.0"]]);
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, value); },
    };
    expect(shouldShowWhatsNew(storage)).toBe(true);
    markWhatsNewSeen(storage);
    expect(shouldShowWhatsNew(storage)).toBe(false);
    expect(memory.get(oldKey)).toBe("1.3.0");
  });
});

describe("whats-new changelog parser", () => {
  it("parses historical CHANGELOG entries across section and heading formats", async () => {
    const markdown = await readFile(CHANGELOG_URL, "utf8");

    const v142 = parseChangelogRelease(markdown, "1.4.2");
    expect(v142?.date).toBe("2026-11-13");
    expect(v142?.subtitle).toBe("2026-11-13 发布 · 包含 1 项优化");
    expect(v142?.features).toHaveLength(1);
    expect(v142?.features[0]).toMatchObject({
      title: "剪贴板活动置顶与分组保序",
      badge: "优化",
      tagClass: "badge--blue",
    });

    const v140 = parseChangelogRelease(markdown, "1.4.0");
    expect(v140?.date).toBe("2026-10-29");
    expect(v140?.features.length).toBe(7);
    expect(v140?.subtitle).toBe("2026-10-29 发布 · 包含 3 项新增、3 项优化、1 项验证边界");
    expect(v140?.features[0]?.title).toBe("新版 Paste 风格浮窗与设置界面");
    expect(v140?.features[0]?.desc).toBe("支持切换经典版；来源应用图标按宿主能力显示。");
    expect(v140?.features.at(-1)?.tagClass).toBe("badge--slate");

    const v131 = parseChangelogRelease(markdown, "1.3.1");
    expect(v131?.version).toBe("1.3.1");
    expect(v131?.features).toHaveLength(1);
    expect(v131?.features[0]?.title).toBe("macOS 微信等第三方应用复制图片分层兼容");
    expect(v131?.features[0]?.desc).toContain("layered-image-detection");
    expect(v131?.features[0]?.desc).toContain("14 项完整端到端自动化测试覆盖");

    const v130 = parseChangelogRelease(markdown, "1.3.0");
    expect(v130?.date).toBe("2026-09-01");
    expect(v130?.features.length).toBeGreaterThan(10);
    expect(v130?.subtitle).toBe("2026-09-01 发布 · 包含 3 项新增、5 项优化、6 项修复");
    expect(v130?.features[0]?.title).toBe("WebDAV 自动定时加密备份");
    expect(v130?.features[0]?.desc).toContain("休眠唤醒补漏检查");
    expect(v130?.features.some((item) => item.badge === "修复" && item.tagClass === "badge--emerald")).toBe(true);

    const v120 = parseChangelogRelease(markdown, "1.2.0");
    expect(v120?.date).toBe("2026-08-03");
    expect(v120?.features.length).toBe(19);
    expect(v120?.subtitle).toBe("2026-08-03 发布 · 共 19 项更新");
    expect(v120?.features[0]?.badge).toBe("更新");
    expect(v120?.features[0]?.tagClass).toBe("badge--cyan");
    expect(v120?.features.at(-1)?.badge).toBe("根据提交记录补充");
    expect(v120?.features.at(-1)?.tagClass).toBe("badge--slate");
  });

  it("handles CRLF, optional v/brackets, bold colons, and inline markdown cleanup", () => {
    const fixture = [
      "# Changelog",
      "",
      "## [v2.0.0] - 2027-01-01",
      "",
      "### Security",
      "",
      "- **凭据隔离：**补齐 `MKCOL` 校验，详见 [文档](https://example.com/docs)。",
      "- **自动清理**: 删除过期缓存并保留 __关键数据__。",
      "",
      "## 1.0.0 - 2026-01-01",
      "- 忽略旧版本条目",
    ].join("\r\n");

    const parsed = parseChangelogRelease(fixture, "v2.0.0");
    expect(parsed).toEqual({
      version: "2.0.0",
      date: "2027-01-01",
      title: "Paste剪切板 v2.0.0 更新说明",
      subtitle: "2027-01-01 发布 · 包含 2 项安全",
      features: [
        {
          icon: "🛡️",
          title: "凭据隔离",
          badge: "安全",
          tagClass: "badge--pink",
          desc: "补齐 MKCOL 校验，详见 文档。",
        },
        {
          icon: "🛡️",
          title: "自动清理",
          badge: "安全",
          tagClass: "badge--pink",
          desc: "删除过期缓存并保留 关键数据。",
        },
      ],
    });
    expect(stripInlineMarkdown("保留 `a` 与 [b](https://x.test) 和 **c**")).toBe("保留 a 与 b 和 c");
  });

  it("returns undefined for missing versions and provides a safe fallback release", () => {
    expect(parseChangelogRelease("# Changelog\n\n## 1.0.0\n- hello\n", "9.9.9")).toBeUndefined();

    const missing = buildWhatsNewRelease("# Changelog\n\n## 1.0.0\n- hello\n", "9.9.9");
    expect(missing.version).toBe("9.9.9");
    expect(missing.title).toBe("Paste剪切板 v9.9.9 更新说明");
    expect(missing.features).toHaveLength(1);
    expect(missing.features[0]?.title).toBe("版本已更新");

    const empty = buildWhatsNewRelease("", "1.5.0");
    expect(empty.version).toBe("1.5.0");
    expect(empty.features).toHaveLength(1);
    expect(empty.features[0]?.desc).toContain("CHANGELOG.md");
  });
});
