import { describe, expect, it } from "vitest";
import { createObjectStorage } from "./create-object-storage";
import { LocalDiskStorage } from "./local-disk.storage";
import { OssStorage } from "./oss.storage";

describe("createObjectStorage", () => {
  it("OSS 环境变量齐备时返回 OssStorage", () => {
    const storage = createObjectStorage({
      publicApiBase: "http://localhost:3000",
      env: {
        OSS_REGION: "oss-cn-shenzhen",
        OSS_BUCKET: "juyouu",
        OSS_ACCESS_KEY_ID: "id",
        OSS_ACCESS_KEY_SECRET: "secret",
        OSS_PUBLIC_BASE_URL: "https://juyouu.oss-cn-shenzhen.aliyuncs.com",
      },
    });
    expect(storage).toBeInstanceOf(OssStorage);
  });

  it("缺 OSS 配置时回落 LocalDiskStorage", () => {
    const storage = createObjectStorage({
      publicApiBase: "http://localhost:3000",
      env: {},
    });
    expect(storage).toBeInstanceOf(LocalDiskStorage);
  });
});
