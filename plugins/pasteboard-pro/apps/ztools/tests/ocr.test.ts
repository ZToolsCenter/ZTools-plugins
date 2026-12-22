import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  createOcrClient,
  createTesseractOcrClient,
  validateOcrRequest,
  type OcrProcess,
  type OcrSpawn,
} from "../preload/ocr";

class FakeStream extends EventEmitter {
  end(value?: string): void {
    if (value !== undefined) this.emit("written", value);
  }
}

class FakeProcess extends EventEmitter implements OcrProcess {
  readonly stdin = new FakeStream();
  readonly stdout = new FakeStream();
  readonly stderr = new FakeStream();
  killed = false;

  kill(): void {
    this.killed = true;
  }
}

describe("OCR protocol", () => {
  it("validates absolute image requests and rejects unsafe input", () => {
    expect(
      validateOcrRequest({ requestId: "req-1", imagePath: "/tmp/input.png" }),
    ).toEqual({ requestId: "req-1", imagePath: "/tmp/input.png" });
    expect(() =>
      validateOcrRequest({ requestId: "req-1", imagePath: "relative.png" }),
    ).toThrow(/absolute/i);
    expect(() =>
      validateOcrRequest({
        requestId: "req-1",
        imagePath: `/tmp/${"x".repeat(8_200)}.png`,
      }),
    ).toThrow(/8 KiB/i);
    expect(() =>
      validateOcrRequest({ requestId: "req-1", imagePath: "/tmp/input.txt" }),
    ).toThrow(/image/i);
  });

  it("spawns the absolute helper without a shell and parses one JSON response", async () => {
    const process = new FakeProcess();
    const calls: unknown[][] = [];
    const spawn: OcrSpawn = (...args) => {
      calls.push(args);
      queueMicrotask(() => {
        process.stdout.emit(
          "data",
          Buffer.from('{"requestId":"req-1","ok":true,"text":"hello"}\n'),
        );
        process.emit("close", 0);
      });
      return process;
    };
    const client = createOcrClient({
      helperPath: "/Applications/PasteboardPro/pasteboard-vision",
      spawn,
      stat: async () => ({ isFile: () => true }),
      requestId: () => "req-1",
    });

    await expect(client.recognize("/tmp/input.png")).resolves.toBe("hello");
    expect(calls[0]).toEqual([
      "/Applications/PasteboardPro/pasteboard-vision",
      [],
      { shell: false, stdio: ["pipe", "pipe", "pipe"] },
    ]);
  });

  it("kills helpers that exceed the response limit", async () => {
    const process = new FakeProcess();
    const spawn: OcrSpawn = () => {
      queueMicrotask(() => {
        process.stdout.emit("data", Buffer.alloc(1_048_577));
      });
      return process;
    };
    const client = createOcrClient({
      helperPath: "/absolute/helper",
      spawn,
      stat: async () => ({ isFile: () => true }),
      requestId: () => "req-1",
    });

    await expect(client.recognize("/tmp/input.png")).rejects.toThrow(/1 MiB/i);
    expect(process.killed).toBe(true);
  });

  it("preserves structured helper errors even when the process exits nonzero", async () => {
    const process = new FakeProcess();
    const spawn: OcrSpawn = () => {
      queueMicrotask(() => {
        process.stdout.emit(
          "data",
          Buffer.from(
            '{"requestId":"req-1","ok":false,"error":"unsupported image"}\n',
          ),
        );
        process.emit("close", 1);
      });
      return process;
    };
    const client = createOcrClient({
      helperPath: "/absolute/helper",
      spawn,
      stat: async () => ({ isFile: () => true }),
      requestId: () => "req-1",
    });

    await expect(client.recognize("/tmp/input.png")).rejects.toThrow(
      "unsupported image",
    );
  });

  it("keeps the Swift helper constrained to Vision and JSON line IO", async () => {
    const source = await readFile(
      new URL("../native/vision-helper/main.swift", import.meta.url),
      "utf8",
    );
    expect(source).toContain("VNRecognizeTextRequest");
    expect(source).toContain("CGImageSourceCreateWithURL");
    expect(source).toContain("readLine");
    expect(source).not.toMatch(/URLSession|Process\(|system\(|NSTask/);
  });

  it("uses Tesseract CLI on Windows/Linux", async () => {
    for (const [platform, command] of [["win32", "tesseract.exe"], ["linux", "tesseract"]] as const) {
      const process = new FakeProcess();
      const calls: unknown[][] = [];
      const spawn: OcrSpawn = (...args) => {
        calls.push(args);
        queueMicrotask(() => {
          process.stdout.emit("data", Buffer.from("hello from tesseract\n"));
          process.emit("close", 0);
        });
        return process;
      };
      const client = createTesseractOcrClient({
        platform,
        spawn,
        stat: async () => ({ isFile: () => true }),
      });
      await expect(client.recognize("/tmp/input.png")).resolves.toBe("hello from tesseract");
      expect(calls[0]).toEqual([
        command,
        ["/tmp/input.png", "stdout"],
        { shell: false, stdio: ["pipe", "pipe", "pipe"] },
      ]);
    }
  });

  it.each([
    "/tmp/sample.gif",
    "/tmp/sample.heic",
    "/tmp/sample.heif",
    "/tmp/sample.tif",
    "/tmp/sample.tiff",
    "/tmp/sample.bmp",
    "/tmp/sample.webp",
    "/tmp/sample.jpg",
    "/tmp/sample.jpeg",
    "/tmp/sample.png",
  ])("accepts supported image extension %s in Vision and Tesseract OCR", async (imagePath) => {
    expect(validateOcrRequest({ requestId: "req-ext", imagePath })).toEqual({
      requestId: "req-ext",
      imagePath,
    });
    const process = new FakeProcess();
    const client = createTesseractOcrClient({
      platform: "linux",
      stat: async () => ({ isFile: () => true }),
      spawn: () => {
        queueMicrotask(() => {
          process.stdout.emit("data", Buffer.from("recognized\n"));
          process.emit("close", 0);
        });
        return process;
      },
    });
    await expect(client.recognize(imagePath)).resolves.toBe("recognized");
  });

  it("remains backwards-compatible with legacy managed .bin blobs while rejecting arbitrary .bin paths", async () => {
    const digest = "ab".repeat(32);
    const legacyManagedBin = `/plugin/blobs/ab/${digest}.bin`;
    expect(validateOcrRequest({ requestId: "req-legacy", imagePath: legacyManagedBin })).toEqual({
      requestId: "req-legacy",
      imagePath: legacyManagedBin,
    });

    const visionProcess = new FakeProcess();
    const visionClient = createOcrClient({
      helperPath: "/Applications/PasteboardPro/pasteboard-vision",
      stat: async () => ({ isFile: () => true }),
      requestId: () => "req-legacy",
      spawn: () => {
        queueMicrotask(() => {
          visionProcess.stdout.emit(
            "data",
            Buffer.from('{"requestId":"req-legacy","ok":true,"text":"legacy gif text"}\n'),
          );
          visionProcess.emit("close", 0);
        });
        return visionProcess;
      },
    });
    await expect(visionClient.recognize(legacyManagedBin)).resolves.toBe("legacy gif text");

    const tesseractProcess = new FakeProcess();
    const tesseractClient = createTesseractOcrClient({
      platform: "linux",
      stat: async () => ({ isFile: () => true }),
      spawn: () => {
        queueMicrotask(() => {
          tesseractProcess.stdout.emit("data", Buffer.from("legacy heic text\n"));
          tesseractProcess.emit("close", 0);
        });
        return tesseractProcess;
      },
    });
    await expect(tesseractClient.recognize(legacyManagedBin)).resolves.toBe("legacy heic text");

    // Non-managed or mismatched-prefix .bin paths remain rejected
    expect(() =>
      validateOcrRequest({ requestId: "req-bad", imagePath: "/tmp/arbitrary.bin" }),
    ).toThrow(/image/i);
    expect(() =>
      validateOcrRequest({ requestId: "req-bad", imagePath: `/plugin/blobs/cd/${digest}.bin` }),
    ).toThrow(/image/i);
    await expect(tesseractClient.recognize("/tmp/arbitrary.bin")).rejects.toThrow(/image/i);
  });
});
