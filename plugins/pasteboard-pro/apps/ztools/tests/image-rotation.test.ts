import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { rotateBitmapPixels, rotateImageFile } from "../preload/image-rotation";
import type { OcrProcess, OcrSpawn } from "../preload/ocr";

class FakeStream extends EventEmitter {
  end(): void {}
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

describe("image rotation", () => {
  it("uses absolute sips invocation without a shell", async () => {
    const process = new FakeProcess();
    const calls: unknown[][] = [];
    const spawn: OcrSpawn = (...args) => {
      calls.push(args);
      queueMicrotask(() => process.emit("close", 0));
      return process;
    };

    await rotateImageFile(
      {
        sourcePath: "/tmp/input.tiff",
        destinationPath: "/tmp/output.png",
        quarterTurns: -1,
      },
      {
        platform: "darwin",
        spawn,
        stat: async () => ({ isFile: () => true, size: 128 }),
      },
    );

    expect(calls[0]).toEqual([
      "/usr/bin/sips",
      [
        "--rotate",
        "-90",
        "--setProperty",
        "format",
        "png",
        "/tmp/input.tiff",
        "--out",
        "/tmp/output.png",
      ],
      { shell: false, stdio: ["pipe", "pipe", "pipe"] },
    ]);
  });

  it("rejects unsafe paths and unsupported turns before spawning", async () => {
    await expect(
      rotateImageFile({
        sourcePath: "relative.png",
        destinationPath: "/tmp/output.png",
        quarterTurns: 1,
      }),
    ).rejects.toThrow(/absolute/i);
    await expect(
      rotateImageFile({
        sourcePath: "/tmp/input.png",
        destinationPath: "/tmp/output.jpg",
        quarterTurns: 1,
      }),
    ).rejects.toThrow(/PNG/i);
  });

  it("kills a process whose output exceeds the bounded limit", async () => {
    const process = new FakeProcess();
    const spawn: OcrSpawn = () => {
      queueMicrotask(() => process.stdout.emit("data", Buffer.alloc(65_537)));
      return process;
    };
    await expect(
      rotateImageFile(
        {
          sourcePath: "/tmp/input.png",
          destinationPath: "/tmp/output.png",
          quarterTurns: 1,
        },
        { spawn, stat: async () => ({ isFile: () => true }) },
      ),
    ).rejects.toThrow(/64 KiB/i);
    expect(process.killed).toBe(true);
  });

  it("uses ImageMagick on Windows and Linux", async () => {
    for (const [platform, command] of [["win32", "magick.exe"], ["linux", "magick"]] as const) {
      const process = new FakeProcess();
      const calls: unknown[][] = [];
      const spawn: OcrSpawn = (...args) => {
        calls.push(args);
        queueMicrotask(() => process.emit("close", 0));
        return process;
      };
      await rotateImageFile(
        {
          sourcePath: "/tmp/input.jpg",
          destinationPath: "/tmp/output.png",
          quarterTurns: 1,
        },
        {
          platform,
          spawn,
          stat: async () => ({ isFile: () => true }),
        },
      );
      expect(calls[0]?.[0]).toBe(command);
      expect(calls[0]?.[1]).toEqual([
        "/tmp/input.jpg",
        "-rotate",
        "90",
        "png:/tmp/output.png",
      ]);
    }
  });

  it("rotates RGBA/BGRA bitmap pixels accurately for clockwise and counter-clockwise turns", () => {
    // 2x3 image (width=2, height=3):
    // [A, B]
    // [C, D]
    // [E, F]
    const px = (id: number) => [id, id + 10, id + 20, 255];
    const source = Uint8Array.from([
      ...px(1), ...px(2),
      ...px(3), ...px(4),
      ...px(5), ...px(6),
    ]);

    // Clockwise 90° -> 3x2:
    // [E, C, A]
    // [F, D, B]
    const cw = rotateBitmapPixels(source, 2, 3, 1);
    expect({ width: cw.width, height: cw.height }).toEqual({ width: 3, height: 2 });
    expect([...cw.buffer]).toEqual([
      ...px(5), ...px(3), ...px(1),
      ...px(6), ...px(4), ...px(2),
    ]);

    // Counter-clockwise 90° -> 3x2:
    // [B, D, F]
    // [A, C, E]
    const ccw = rotateBitmapPixels(source, 2, 3, -1);
    expect({ width: ccw.width, height: ccw.height }).toEqual({ width: 3, height: 2 });
    expect([...ccw.buffer]).toEqual([
      ...px(2), ...px(4), ...px(6),
      ...px(1), ...px(3), ...px(5),
    ]);
  });

  it("rotates in-memory via nativeImage without spawning any external process", async () => {
    const written: Array<{ path: string; data: Uint8Array }> = [];
    const createdBitmaps: Array<{ width: number; height: number; byteLength: number }> = [];
    const spawn: OcrSpawn = () => {
      throw new Error("should not spawn external process when nativeImage succeeds");
    };
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const nativeImage = {
      createFromPath: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 2, height: 1 }),
        resize: () => { throw new Error("unused"); },
        toJPEG: () => new Uint8Array(),
        toBitmap: () => Uint8Array.from([1, 2, 3, 255, 4, 5, 6, 255]),
      }),
      createFromBitmap: (buffer: Uint8Array, options: Readonly<{ width: number; height: number }>) => {
        createdBitmaps.push({ width: options.width, height: options.height, byteLength: buffer.byteLength });
        return {
          isEmpty: () => false,
          resize: () => { throw new Error("unused"); },
          toJPEG: () => new Uint8Array(),
          toPNG: () => fakePng,
        };
      },
    };

    await rotateImageFile(
      {
        sourcePath: "/tmp/input.png",
        destinationPath: "/tmp/output.png",
        quarterTurns: 1,
      },
      {
        platform: "win32",
        nativeImage,
        spawn,
        stat: async () => ({ isFile: () => true }),
        writeFile: async (filePath, data) => { written.push({ path: filePath, data }); },
      },
    );

    expect(createdBitmaps).toEqual([{ width: 1, height: 2, byteLength: 8 }]);
    expect(written).toEqual([{ path: "/tmp/output.png", data: fakePng }]);
  });

  it("falls back to Windows PowerShell System.Drawing when magick.exe is missing (ENOENT)", async () => {
    const calls: unknown[][] = [];
    const spawn: OcrSpawn = (...args) => {
      calls.push(args);
      const proc = new FakeProcess();
      if (calls.length === 1) {
        queueMicrotask(() => {
          const err = Object.assign(new Error("spawn magick.exe ENOENT"), { code: "ENOENT" });
          proc.emit("error", err);
        });
      } else {
        queueMicrotask(() => proc.emit("close", 0));
      }
      return proc;
    };

    await rotateImageFile(
      {
        sourcePath: "C:\\tmp\\input.png",
        destinationPath: "C:\\tmp\\output.png",
        quarterTurns: -1,
      },
      {
        platform: "win32",
        spawn,
        stat: async () => ({ isFile: () => true }),
      },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toBe("magick.exe");
    expect(calls[1]?.[0]).toBe("powershell.exe");
    expect(String((calls[1]?.[1] as string[])?.[3])).toContain("Rotate270FlipNone");
  });
});
