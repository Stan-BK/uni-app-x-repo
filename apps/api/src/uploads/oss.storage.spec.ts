import { describe, expect, it, vi } from "vitest";
import { OssStorage } from "./oss.storage";

describe("OssStorage", () => {
  it("put 调用 client.put 并返回公网 URL", async () => {
    const put = vi.fn().mockResolvedValue({});
    const storage = new OssStorage(
      {
        region: "oss-cn-shenzhen",
        bucket: "juyouu",
        accessKeyId: "id",
        accessKeySecret: "secret",
        publicBaseUrl: "https://juyouu.oss-cn-shenzhen.aliyuncs.com",
        keyPrefix: "prod/",
      },
      { put } as never,
    );
    const buf = Buffer.from("x");
    const { url } = await storage.put({
      kind: "covers",
      buffer: buf,
      ext: ".jpg",
      contentType: "image/jpeg",
      filename: "123e4567-e89b-12d3-a456-426614174000.jpg",
    });
    expect(put).toHaveBeenCalledWith(
      "prod/covers/123e4567-e89b-12d3-a456-426614174000.jpg",
      buf,
      { headers: { "Content-Type": "image/jpeg" } },
    );
    expect(url).toBe(
      "https://juyouu.oss-cn-shenzhen.aliyuncs.com/prod/covers/123e4567-e89b-12d3-a456-426614174000.jpg",
    );
  });

  it("put 失败抛出可识别错误供控制器转 503", async () => {
    const put = vi.fn().mockRejectedValue(new Error("network"));
    const storage = new OssStorage(
      {
        region: "oss-cn-shenzhen",
        bucket: "juyouu",
        accessKeyId: "id",
        accessKeySecret: "secret",
        publicBaseUrl: "https://juyouu.oss-cn-shenzhen.aliyuncs.com",
        keyPrefix: "",
      },
      { put } as never,
    );
    await expect(
      storage.put({
        kind: "avatars",
        buffer: Buffer.from("x"),
        ext: ".png",
        contentType: "image/png",
        filename: "123e4567-e89b-12d3-a456-426614174000.png",
      }),
    ).rejects.toThrow(/OSS_PUT_FAILED/);
  });
});
