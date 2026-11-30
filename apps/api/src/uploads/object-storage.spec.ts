import { afterEach, describe, expect, it } from "vitest";
import { normalizeKeyPrefix, readOssEnv } from "./object-storage";

describe("readOssEnv", () => {
  const keys = [
    "OSS_REGION",
    "OSS_BUCKET",
    "OSS_ACCESS_KEY_ID",
    "OSS_ACCESS_KEY_SECRET",
    "OSS_PUBLIC_BASE_URL",
    "OSS_KEY_PREFIX",
  ] as const;
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  function clearOss() {
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  }

  it("缺任一必填返回 null", () => {
    clearOss();
    process.env.OSS_REGION = "oss-cn-shenzhen";
    process.env.OSS_BUCKET = "juyouu";
    expect(readOssEnv()).toBeNull();
  });

  it("五项齐备返回配置并去掉公网基址尾斜杠", () => {
    clearOss();
    process.env.OSS_REGION = "oss-cn-shenzhen";
    process.env.OSS_BUCKET = "juyouu";
    process.env.OSS_ACCESS_KEY_ID = "id";
    process.env.OSS_ACCESS_KEY_SECRET = "secret";
    process.env.OSS_PUBLIC_BASE_URL =
      "https://juyouu.oss-cn-shenzhen.aliyuncs.com/";
    process.env.OSS_KEY_PREFIX = "prod";
    expect(readOssEnv()).toEqual({
      region: "oss-cn-shenzhen",
      bucket: "juyouu",
      accessKeyId: "id",
      accessKeySecret: "secret",
      publicBaseUrl: "https://juyouu.oss-cn-shenzhen.aliyuncs.com",
      keyPrefix: "prod/",
    });
  });
});

describe("normalizeKeyPrefix", () => {
  it("空与规范化", () => {
    expect(normalizeKeyPrefix("")).toBe("");
    expect(normalizeKeyPrefix("prod")).toBe("prod/");
    expect(normalizeKeyPrefix("prod/")).toBe("prod/");
  });
});
