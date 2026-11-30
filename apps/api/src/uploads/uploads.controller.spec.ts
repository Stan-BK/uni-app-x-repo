import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { OssPutError } from "./oss.storage";
import { UploadsController } from "./uploads.controller";
import type { ObjectStorage } from "./object-storage";

describe("UploadsController", () => {
  const storage: ObjectStorage = {
    put: vi.fn().mockResolvedValue({
      url: "https://juyouu.oss-cn-shenzhen.aliyuncs.com/covers/a.jpg",
    }),
  };
  const ctrl = new UploadsController(storage);
  const req = {
    protocol: "http",
    get: () => "localhost:3000",
  } as never;

  it("无文件 400", async () => {
    await expect(ctrl.uploadCover(undefined, req)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("有文件则 put 并返回 url", async () => {
    const file = {
      buffer: Buffer.from("x"),
      mimetype: "image/jpeg",
      originalname: "x.jpg",
    } as Express.Multer.File;
    const res = await ctrl.uploadCover(file, req);
    expect(res.url).toContain("covers");
    expect(storage.put).toHaveBeenCalled();
  });

  it("OssPutError → 503 上传失败", async () => {
    (storage.put as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new OssPutError(new Error("x")),
    );
    const file = {
      buffer: Buffer.from("x"),
      mimetype: "image/png",
      originalname: "x.png",
    } as Express.Multer.File;
    await expect(ctrl.uploadAvatar(file, req)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
