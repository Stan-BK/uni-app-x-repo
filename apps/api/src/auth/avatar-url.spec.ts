import { afterEach, describe, expect, it } from "vitest";
import { isAllowedAvatarUrl } from "./avatar-url";

describe("isAllowedAvatarUrl", () => {
  const originalOssBase = process.env.OSS_PUBLIC_BASE_URL;
  const originalOssPrefix = process.env.OSS_KEY_PREFIX;

  afterEach(() => {
    if (originalOssBase === undefined) delete process.env.OSS_PUBLIC_BASE_URL;
    else process.env.OSS_PUBLIC_BASE_URL = originalOssBase;
    if (originalOssPrefix === undefined) delete process.env.OSS_KEY_PREFIX;
    else process.env.OSS_KEY_PREFIX = originalOssPrefix;
  });

  it("accepts OSS public avatar path when OSS_PUBLIC_BASE_URL set", () => {
    process.env.OSS_PUBLIC_BASE_URL =
      "https://juyouu.oss-cn-shenzhen.aliyuncs.com";
    delete process.env.OSS_KEY_PREFIX;
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(
      isAllowedAvatarUrl(
        `https://juyouu.oss-cn-shenzhen.aliyuncs.com/avatars/${uuid}.jpg`,
      ),
    ).toBe(true);
    expect(isAllowedAvatarUrl(`https://evil.com/avatars/${uuid}.jpg`)).toBe(
      false,
    );
  });

  it("OSS avatar honors key prefix and rejects covers / query", () => {
    process.env.OSS_PUBLIC_BASE_URL =
      "https://juyouu.oss-cn-shenzhen.aliyuncs.com";
    process.env.OSS_KEY_PREFIX = "prod";
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    const base = "https://juyouu.oss-cn-shenzhen.aliyuncs.com";
    expect(isAllowedAvatarUrl(`${base}/prod/avatars/${uuid}.png`)).toBe(true);
    expect(isAllowedAvatarUrl(`${base}/avatars/${uuid}.png`)).toBe(false);
    expect(isAllowedAvatarUrl(`${base}/prod/covers/${uuid}.png`)).toBe(false);
    expect(isAllowedAvatarUrl(`${base}/prod/avatars/${uuid}.png?x=1`)).toBe(
      false,
    );
  });

  it("accepts this service avatar path", () => {
    expect(
      isAllowedAvatarUrl("http://192.168.1.3:3000/api/uploads/avatars/a.jpg"),
    ).toBe(true);
    expect(
      isAllowedAvatarUrl("https://example.com/api/uploads/avatars/a.webp"),
    ).toBe(true);
  });

  it("rejects temp, cover, and traversal paths", () => {
    expect(isAllowedAvatarUrl("wxfile://tmp_a.png")).toBe(false);
    expect(isAllowedAvatarUrl("http://tmp/foo.png")).toBe(false);
    expect(
      isAllowedAvatarUrl("http://192.168.1.3:3000/api/uploads/covers/a.jpg"),
    ).toBe(false);
    expect(
      isAllowedAvatarUrl(
        "http://192.168.1.3:3000/api/uploads/avatars/../covers/a.jpg",
      ),
    ).toBe(false);
    expect(isAllowedAvatarUrl("not-a-url")).toBe(false);
    expect(isAllowedAvatarUrl("")).toBe(false);
  });
});
