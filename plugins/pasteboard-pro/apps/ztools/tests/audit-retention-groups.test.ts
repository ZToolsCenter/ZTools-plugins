import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { PasteItem } from "@pasteboard-pro/core";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import { afterEach, describe, expect, it } from "vitest";

import { assignToPinboard } from "../preload/clipboard-record-groups";
import type {
  CanonicalClipboardRecord,
  ClipboardGroupPort,
} from "../preload/clipboard-store-types";
import { CURRENT_APP_VERSION } from "../src/whats-new";

const execFileAsync = promisify(execFile);
const temporaryDirs: string[] = [];

afterEach(async () => {
  for (const dir of temporaryDirs.splice(0)) {
    await chmod(path.join(dir, "paste-stack-key-monitor.py"), 0o644).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

function createRecord(
  id: string,
  options: Readonly<{ pinboardId?: string; activityAt?: string }> = {},
): CanonicalClipboardRecord {
  const item: PasteItem = {
    id,
    kind: "text",
    sourceDeviceId: "device-a",
    copiedAt: "2026-07-10T00:00:00.000Z",
    updatedAt: "2026-07-10T00:00:00.000Z",
    contentFingerprint: `fp:${id}`,
    payload: { revision: `rev:${id}`, text: `hello-${id}` },
    ...(options.pinboardId === undefined ? {} : { pinboardId: options.pinboardId }),
    pinned: false,
    fieldClocks: {},
  };
  return {
    item,
    origin: {
      host: "ztools",
      hostItemId: `host:${id}`,
      hostType: "text",
    },
    ...(options.activityAt === undefined ? {} : { activityAt: options.activityAt }),
  };
}

function createGroupPort(
  initial: readonly CanonicalClipboardRecord[],
  options: Readonly<{ failOnPutIndex?: number }> = {},
): Readonly<{
  port: ClipboardGroupPort;
  records: Map<string, CanonicalClipboardRecord>;
}> {
  const records = new Map(initial.map((record) => [record.item.id, structuredClone(record)]));
  let timestamp = Date.parse("2026-07-16T12:00:00.000Z");
  let putCount = 0;

  const port: ClipboardGroupPort = {
    deviceId: "device-a",
    validTimestamp: () => ++timestamp,
    findRecordByItemId: async (itemId) => {
      const found = records.get(itemId);
      return found === undefined ? undefined : structuredClone(found);
    },
    listRecords: async () => [...records.values()].map((record) => structuredClone(record)),
    put: async (record) => {
      putCount += 1;
      if (options.failOnPutIndex !== undefined && putCount === options.failOnPutIndex) {
        throw new Error("Simulated write failure");
      }
      records.set(record.item.id, structuredClone(record));
    },
    database: {
      async get() {
        throw { status: 404 };
      },
      async put() {
        return { ok: true };
      },
      async remove() {
        return { ok: true };
      },
    },
    recordDocumentId: (fingerprint) => `pasteboard-pro:record:${fingerprint}`,
  };

  return { port, records };
}

describe("P2 #15 — pinboard assign/unassign/delete preserves activityAt", () => {
  it("preserves activityAt across pinboard assign, move, and unassign (deletePinboard path)", async () => {
    const promotedAt = "2026-07-15T18:30:00.000Z";
    const { port, records } = createGroupPort([
      createRecord("promoted-item", { activityAt: promotedAt }),
      createRecord("plain-item"),
    ]);

    const assigned = await assignToPinboard(port, ["promoted-item", "plain-item"], "board-work");
    expect(assigned[0]?.activityAt).toBe(promotedAt);
    expect(records.get("promoted-item")?.activityAt).toBe(promotedAt);
    expect(Object.hasOwn(assigned[1]!, "activityAt")).toBe(false);

    const moved = await assignToPinboard(port, ["promoted-item"], "board-archive");
    expect(moved[0]?.item.pinboardId).toBe("board-archive");
    expect(moved[0]?.activityAt).toBe(promotedAt);
    expect(records.get("promoted-item")?.activityAt).toBe(promotedAt);

    // Mirrors deletePinboard unassigning all records from the deleted pinboard.
    const unassigned = await assignToPinboard(port, ["promoted-item"], undefined);
    expect(unassigned[0]?.item.pinboardId).toBeUndefined();
    expect(unassigned[0]?.activityAt).toBe(promotedAt);
    expect(records.get("promoted-item")?.activityAt).toBe(promotedAt);
  });

  it("preserves activityAt on rollback when batch assignment fails mid-flight", async () => {
    const promotedAt = "2026-07-15T20:00:00.000Z";
    const { port, records } = createGroupPort(
      [
        createRecord("item-1", { pinboardId: "board-old", activityAt: promotedAt }),
        createRecord("item-2", { pinboardId: "board-old", activityAt: promotedAt }),
      ],
      { failOnPutIndex: 2 },
    );

    await expect(assignToPinboard(port, ["item-1", "item-2"], "board-new")).rejects.toThrow(
      "Simulated write failure",
    );
    expect(records.get("item-1")?.item.pinboardId).toBe("board-old");
    expect(records.get("item-1")?.activityAt).toBe(promotedAt);
    expect(records.get("item-2")?.activityAt).toBe(promotedAt);
  });
});

describe("P3 #30 — GeneralSettingsSection renders CURRENT_APP_VERSION", () => {
  it("imports CURRENT_APP_VERSION from ../whats-new instead of hardcoding v1.3.0", async () => {
    const source = await readFile(
      new URL("../src/components/GeneralSettingsSection.vue", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain("v1.3.0");

    const { descriptor } = parse(source);
    const script = compileScript(descriptor, { id: "general-settings-version" });
    const template = compileTemplate({
      source: descriptor.template?.content ?? "",
      filename: "GeneralSettingsSection.vue",
      id: "general-settings-version",
      ...(script.bindings === undefined
        ? {}
        : { compilerOptions: { bindingMetadata: script.bindings } }),
    });

    expect(script.content).toMatch(/from\s+["']\.\.\/whats-new["']/u);
    expect(script.bindings?.CURRENT_APP_VERSION).toBeDefined();
    expect(template.code).toContain("CURRENT_APP_VERSION");
    expect(CURRENT_APP_VERSION).toMatch(/^\d+\.\d+\.\d+/u);
  });
});

describe("P3 #31 — verify-package.mjs checks paste-stack-key-monitor.py", () => {
  const verifyScriptPath = fileURLToPath(
    new URL("../scripts/verify-package.mjs", import.meta.url),
  );
  const appRootPath = fileURLToPath(new URL("../", import.meta.url));

  async function loadVerifyModule(): Promise<{
    verifyKeyMonitorScript(filePath: string | URL): Promise<void>;
    verifyPackageContract(options?: Readonly<{
      root?: string | URL;
      platform?: string;
      packageOutputRoot?: string | URL;
    }>): Promise<void>;
  }> {
    const moduleUrl: string = pathToFileURL(verifyScriptPath).href;
    return (await import(moduleUrl)) as {
      verifyKeyMonitorScript(filePath: string | URL): Promise<void>;
      verifyPackageContract(options?: Readonly<{
        root?: string | URL;
        platform?: string;
        packageOutputRoot?: string | URL;
      }>): Promise<void>;
    };
  }

  it("passes via CLI and verifyPackageContract against the built macOS package output", async () => {
    const { stdout } = await execFileAsync(process.execPath, [verifyScriptPath], {
      cwd: appRootPath,
    });
    expect(stdout).toContain("PasteboardPro ZTools package contract verified");

    const mod = await loadVerifyModule();
    await expect(mod.verifyPackageContract({ platform: "darwin" })).resolves.toBeUndefined();
  });

  it("rejects missing, empty, whitespace-only, or unreadable paste-stack-key-monitor.py in macOS package output", async () => {
    const mod = await loadVerifyModule();
    const tempOutputDir = await mkdtemp(path.join(tmpdir(), "pasteboard-verify-pkg-"));
    temporaryDirs.push(tempOutputDir);

    await expect(
      mod.verifyPackageContract({
        root: appRootPath,
        platform: "darwin",
        packageOutputRoot: tempOutputDir,
      }),
    ).rejects.toThrow();

    const monitorFile = path.join(tempOutputDir, "paste-stack-key-monitor.py");
    await writeFile(monitorFile, "", "utf8");
    await expect(
      mod.verifyPackageContract({
        root: appRootPath,
        platform: "darwin",
        packageOutputRoot: tempOutputDir,
      }),
    ).rejects.toThrow(/non-empty/i);

    await writeFile(monitorFile, "   \n\t  ", "utf8");
    await expect(mod.verifyKeyMonitorScript(monitorFile)).rejects.toThrow(/readable source/i);

    await writeFile(monitorFile, "#!/usr/bin/env python3\nprint('ok')\n", "utf8");
    await expect(
      mod.verifyPackageContract({
        root: appRootPath,
        platform: "darwin",
        packageOutputRoot: tempOutputDir,
      }),
    ).resolves.toBeUndefined();

    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      await chmod(monitorFile, 0o000);
      await expect(mod.verifyKeyMonitorScript(monitorFile)).rejects.toThrow();
    }
  });
});
