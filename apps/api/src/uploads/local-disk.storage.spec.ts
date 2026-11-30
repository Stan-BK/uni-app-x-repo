import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalDiskStorage } from "./local-disk.storage";

describe("LocalDiskStorage", () => {
  let root: string;
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("写入 kind 子目录并返回 PUBLIC_API_BASE URL", async () => {
    root = mkdtempSync(join(tmpdir(), "uploads-"));
    const storage = new LocalDiskStorage(root, "http://127.0.0.1:3000/api");
    const buf = Buffer.from("hi");
    const { url } = await storage.put({
      kind: "community",
      buffer: buf,
      ext: ".png",
      contentType: "image/png",
      filename: "123e4567-e89b-12d3-a456-426614174000.png",
    });
    expect(url).toBe(
      "http://127.0.0.1:3000/api/uploads/community/123e4567-e89b-12d3-a456-426614174000.png",
    );
    expect(
      readFileSync(
        join(
          root,
          "community",
          "123e4567-e89b-12d3-a456-426614174000.png",
        ),
      ).toString(),
    ).toBe("hi");
  });
});
