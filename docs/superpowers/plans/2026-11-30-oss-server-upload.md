# 服务端直传阿里云 OSS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 配置齐 `OSS_*` 时，三类 `POST /me/uploads/*` 经服务端写入阿里云 OSS 并返回公网 URL；未配置时保持本机 `uploads/` 行为。

**Architecture:** 抽取 `ObjectStorage`（`LocalDiskStorage` / `OssStorage`），UploadsController 改为 multer `memoryStorage` 后调用 `put`。社区 `isCommunityUploadUrl` 与头像 `isAllowedAvatarUrl` 扩展接受 `OSS_PUBLIC_BASE_URL` 下的对象路径。不上 CDN、不做存量迁移。

**Tech Stack:** NestJS、multer memoryStorage、`ali-oss`、Vitest；部署环境变量见 `deploy/.env.example`。

**规格 / ADR：** [2026-11-30-oss-server-upload-design.md](../specs/2026-11-30-oss-server-upload-design.md)、[ADR-0010](../../adr/0010-backend-ops-stack.md)

---

## File map

| 路径 | 职责 |
| --- | --- |
| `apps/api/src/uploads/object-storage.ts` | `UploadKind`、`ObjectStorage`、`readOssEnv`、`normalizeKeyPrefix`、`createObjectStorage` |
| `apps/api/src/uploads/local-disk.storage.ts` | 本机落盘 + 拼 `PUBLIC_API_BASE` URL |
| `apps/api/src/uploads/oss.storage.ts` | `ali-oss` putObject + 拼公网 URL |
| `apps/api/src/uploads/object-storage.spec.ts` | `readOssEnv` / factory 选择 |
| `apps/api/src/uploads/local-disk.storage.spec.ts` | 本地 put |
| `apps/api/src/uploads/oss.storage.spec.ts` | mock client put |
| `apps/api/src/uploads/uploads.controller.ts` | memory + 注入 storage |
| `apps/api/src/uploads/uploads.module.ts` | 注册 `OBJECT_STORAGE` |
| `apps/api/src/community/posts.service.ts` | `isCommunityUploadUrl` OSS 分支 |
| `apps/api/src/community/posts.service.spec.ts` | OSS URL 用例 |
| `apps/api/src/auth/avatar-url.ts` | `isAllowedAvatarUrl` OSS 分支 |
| `apps/api/src/auth/avatar-url.spec.ts` | OSS 头像用例 |
| `apps/api/package.json` | 依赖 `ali-oss` |
| `apps/api/.env.example`、`deploy/.env.example` | `OSS_*` 说明 |
| `docs/deploy-docker.md`、ADR-0010 / roadmap / 0012 / 0016 | 文档开闸备注 |

---

### Task 1: `readOssEnv` + 本地存储

**Files:**
- Create: `apps/api/src/uploads/object-storage.ts`
- Create: `apps/api/src/uploads/local-disk.storage.ts`
- Create: `apps/api/src/uploads/object-storage.spec.ts`
- Create: `apps/api/src/uploads/local-disk.storage.spec.ts`

- [ ] **Step 1: 写失败测 — `readOssEnv`**

```ts
// apps/api/src/uploads/object-storage.spec.ts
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
```

- [ ] **Step 2: 跑测确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/uploads/object-storage.spec.ts`

Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现类型与 `readOssEnv`**

```ts
// apps/api/src/uploads/object-storage.ts
export type UploadKind = "covers" | "avatars" | "community";

export type OssEnvConfig = {
  region: string;
  bucket: string;
  accessKeyId: string;
  accessKeySecret: string;
  publicBaseUrl: string;
  keyPrefix: string;
};

export type ObjectStoragePutInput = {
  kind: UploadKind;
  buffer: Buffer;
  ext: string;
  contentType: string;
  /** 已由调用方生成的 `{uuid}{ext}`，不含目录 */
  filename: string;
};

export interface ObjectStorage {
  put(input: ObjectStoragePutInput): Promise<{ url: string }>;
}

export function normalizeKeyPrefix(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  return t.endsWith("/") ? t : `${t}/`;
}

export function readOssEnv(
  env: Record<string, string | undefined> = process.env,
): OssEnvConfig | null {
  const region = env.OSS_REGION?.trim();
  const bucket = env.OSS_BUCKET?.trim();
  const accessKeyId = env.OSS_ACCESS_KEY_ID?.trim();
  const accessKeySecret = env.OSS_ACCESS_KEY_SECRET?.trim();
  const publicBaseUrl = env.OSS_PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
  if (!region || !bucket || !accessKeyId || !accessKeySecret || !publicBaseUrl) {
    return null;
  }
  return {
    region,
    bucket,
    accessKeyId,
    accessKeySecret,
    publicBaseUrl,
    keyPrefix: normalizeKeyPrefix(env.OSS_KEY_PREFIX ?? ""),
  };
}

export function objectKey(
  kind: UploadKind,
  filename: string,
  keyPrefix: string,
): string {
  return `${keyPrefix}${kind}/${filename}`;
}
```

- [ ] **Step 4: 再跑 `object-storage.spec.ts` — PASS**

- [ ] **Step 5: 写本地存储测 + 实现**

```ts
// apps/api/src/uploads/local-disk.storage.spec.ts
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
```

```ts
// apps/api/src/uploads/local-disk.storage.ts
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import type { ObjectStorage, ObjectStoragePutInput } from "./object-storage";

export class LocalDiskStorage implements ObjectStorage {
  constructor(
    private readonly uploadsRoot: string,
    private readonly publicApiBase: string,
  ) {}

  async put(input: ObjectStoragePutInput): Promise<{ url: string }> {
    const dir = join(this.uploadsRoot, input.kind);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, input.filename), input.buffer);
    const base = this.publicApiBase.replace(/\/$/, "");
    return { url: `${base}/uploads/${input.kind}/${input.filename}` };
  }
}
```

- [ ] **Step 6: 跑本地测 PASS**

Run: `pnpm --filter @activity/api exec vitest run src/uploads/local-disk.storage.spec.ts src/uploads/object-storage.spec.ts`

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/uploads/object-storage.ts apps/api/src/uploads/local-disk.storage.ts apps/api/src/uploads/object-storage.spec.ts apps/api/src/uploads/local-disk.storage.spec.ts
git commit -m "$(cat <<'EOF'
feat(api): OSS 配置解析与本地 ObjectStorage

EOF
)"
```

---

### Task 2: `OssStorage` + 依赖

**Files:**
- Modify: `apps/api/package.json`（经 pnpm 安装）
- Create: `apps/api/src/uploads/oss.storage.ts`
- Create: `apps/api/src/uploads/oss.storage.spec.ts`
- Modify: `apps/api/src/uploads/object-storage.ts`（补 `createObjectStorage`）

- [ ] **Step 1: 安装依赖**

Run: `pnpm --filter @activity/api add ali-oss && pnpm --filter @activity/api add -D @types/ali-oss`

Expected: `package.json` / lockfile 更新成功。

- [ ] **Step 2: 写失败测 — mock put**

```ts
// apps/api/src/uploads/oss.storage.spec.ts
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
```

- [ ] **Step 3: 跑测确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/uploads/oss.storage.spec.ts`

Expected: FAIL

- [ ] **Step 4: 实现 `OssStorage` + factory**

```ts
// apps/api/src/uploads/oss.storage.ts
import OSS from "ali-oss";
import {
  objectKey,
  type ObjectStorage,
  type ObjectStoragePutInput,
  type OssEnvConfig,
} from "./object-storage";

export class OssPutError extends Error {
  constructor(cause: unknown) {
    super("OSS_PUT_FAILED");
    this.name = "OssPutError";
    this.cause = cause;
  }
}

export class OssStorage implements ObjectStorage {
  constructor(
    private readonly config: OssEnvConfig,
    private readonly client: Pick<OSS, "put">,
  ) {}

  static fromEnv(config: OssEnvConfig): OssStorage {
    const client = new OSS({
      region: config.region,
      bucket: config.bucket,
      accessKeyId: config.accessKeyId,
      accessKeySecret: config.accessKeySecret,
    });
    return new OssStorage(config, client);
  }

  async put(input: ObjectStoragePutInput): Promise<{ url: string }> {
    const key = objectKey(input.kind, input.filename, this.config.keyPrefix);
    try {
      await this.client.put(key, input.buffer, {
        headers: { "Content-Type": input.contentType },
      });
    } catch (err) {
      throw new OssPutError(err);
    }
    return { url: `${this.config.publicBaseUrl}/${key}` };
  }
}
```

在 `object-storage.ts` 末尾追加：

```ts
import { join } from "path";
import { LocalDiskStorage } from "./local-disk.storage";
import { OssStorage } from "./oss.storage";

export function createObjectStorage(opts: {
  uploadsRoot?: string;
  publicApiBase: string;
  env?: Record<string, string | undefined>;
}): ObjectStorage {
  const oss = readOssEnv(opts.env ?? process.env);
  if (oss) return OssStorage.fromEnv(oss);
  return new LocalDiskStorage(
    opts.uploadsRoot ?? join(process.cwd(), "uploads"),
    opts.publicApiBase,
  );
}
```

注意：若出现循环 import，把 `createObjectStorage` 放到单独文件 `create-object-storage.ts`，本计划优先单独文件以避免环。

推荐最终落点：

```ts
// apps/api/src/uploads/create-object-storage.ts
import { join } from "path";
import { LocalDiskStorage } from "./local-disk.storage";
import { readOssEnv, type ObjectStorage } from "./object-storage";
import { OssStorage } from "./oss.storage";

export function createObjectStorage(opts: {
  uploadsRoot?: string;
  publicApiBase: string;
  env?: Record<string, string | undefined>;
}): ObjectStorage {
  const oss = readOssEnv(opts.env ?? process.env);
  if (oss) return OssStorage.fromEnv(oss);
  return new LocalDiskStorage(
    opts.uploadsRoot ?? join(process.cwd(), "uploads"),
    opts.publicApiBase,
  );
}
```

并在 `object-storage.spec.ts` 增加 factory 用例（有 OSS → 实例为 OssStorage；无 → LocalDiskStorage）。可用 `storage.constructor.name` 或 `instanceof`。

- [ ] **Step 5: 跑测 PASS**

Run: `pnpm --filter @activity/api exec vitest run src/uploads/`

- [ ] **Step 6: Commit**

```bash
git add apps/api/package.json apps/api/src/uploads/ pnpm-lock.yaml
git commit -m "$(cat <<'EOF'
feat(api): OssStorage 与 createObjectStorage

EOF
)"
```

---

### Task 3: 改造 UploadsController + Module

**Files:**
- Modify: `apps/api/src/uploads/uploads.controller.ts`
- Modify: `apps/api/src/uploads/uploads.module.ts`
- Create: `apps/api/src/uploads/uploads.controller.spec.ts`（可选但推荐）

- [ ] **Step 1: 写控制器测（mock storage）**

```ts
// apps/api/src/uploads/uploads.controller.spec.ts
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
```

- [ ] **Step 2: 跑测确认失败（构造签名不符）**

Run: `pnpm --filter @activity/api exec vitest run src/uploads/uploads.controller.spec.ts`

- [ ] **Step 3: 重写 controller（memoryStorage + storage）**

要点（完整替换现有 disk 逻辑）：

```ts
import {
  BadRequestException,
  Controller,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { randomUUID } from "crypto";
import type { Request } from "express";
import { UserJwtGuard } from "../common/guards/user-jwt.guard";
import { CanPublishGuard } from "../common/guards/can-publish.guard";
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  type UploadKind,
} from "./object-storage";
import { OssPutError } from "./oss.storage";

const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};
const ALLOWED_MIME = new Set(Object.keys(MIME_EXT));

function imageInterceptor(maxBytes: number) {
  return FileInterceptor("file", {
    limits: { fileSize: maxBytes },
    storage: memoryStorage(),
    fileFilter: (_req, file, cb) => {
      if (!ALLOWED_MIME.has(file.mimetype)) {
        cb(new Error("仅支持 jpg / png / webp / gif 图片"), false);
        return;
      }
      cb(null, true);
    },
  });
}

@Controller("me/uploads")
@UseGuards(UserJwtGuard)
export class UploadsController {
  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  private async save(
    kind: UploadKind,
    file: Express.Multer.File | undefined,
    emptyMessage: string,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException(emptyMessage);
    }
    const ext = MIME_EXT[file.mimetype] ?? ".jpg";
    const filename = `${randomUUID()}${ext}`;
    try {
      return await this.storage.put({
        kind,
        buffer: file.buffer,
        ext,
        contentType: file.mimetype,
        filename,
      });
    } catch (err) {
      if (err instanceof OssPutError) {
        throw new ServiceUnavailableException("上传失败，请重试");
      }
      throw err;
    }
  }

  @Post("cover")
  @UseGuards(CanPublishGuard)
  @UseInterceptors(imageInterceptor(5 * 1024 * 1024))
  uploadCover(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() _req: Request,
  ) {
    return this.save("covers", file, "请选择封面图片");
  }

  @Post("avatar")
  @UseInterceptors(imageInterceptor(2 * 1024 * 1024))
  uploadAvatar(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() _req: Request,
  ) {
    return this.save("avatars", file, "请选择头像图片");
  }

  @Post("community")
  @UseInterceptors(imageInterceptor(2 * 1024 * 1024))
  uploadCommunity(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() _req: Request,
  ) {
    return this.save("community", file, "请选择社区动态图片");
  }
}
```

在 `object-storage.ts` 增加：

```ts
export const OBJECT_STORAGE = Symbol("OBJECT_STORAGE");
```

`uploads.module.ts`：

```ts
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CanPublishGuard } from "../common/guards/can-publish.guard";
import { createObjectStorage } from "./create-object-storage";
import { OBJECT_STORAGE } from "./object-storage";
import { UploadsController } from "./uploads.controller";

@Module({
  imports: [AuthModule],
  controllers: [UploadsController],
  providers: [
    CanPublishGuard,
    {
      provide: OBJECT_STORAGE,
      useFactory: () => {
        const publicApiBase =
          process.env.PUBLIC_API_BASE?.replace(/\/$/, "") ||
          "http://127.0.0.1:3000/api";
        return createObjectStorage({ publicApiBase });
      },
    },
  ],
})
export class UploadsModule {}
```

说明：本地模式仍依赖 `PUBLIC_API_BASE`；请求动态 host 回退在 factory 里用固定默认即可（与多数部署一致）。若需严格按请求 host，可把 base 解析挪回 controller，仅 LocalDisk 时覆盖——本期按 factory 固定 base（与现网优先 `PUBLIC_API_BASE` 一致）。

- [ ] **Step 4: 跑 uploads 相关测 + type-check**

Run:

```bash
pnpm --filter @activity/api exec vitest run src/uploads/
pnpm --filter @activity/api type-check
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/uploads/
git commit -m "$(cat <<'EOF'
feat(api): 上传接口经 ObjectStorage 落盘或 OSS

EOF
)"
```

---

### Task 4: 社区 URL 校验支持 OSS

**Files:**
- Modify: `apps/api/src/community/posts.service.ts`（`isCommunityUploadUrl`）
- Modify: `apps/api/src/community/posts.service.spec.ts`

- [ ] **Step 1: 追加失败测**

在 `describe("isCommunityUploadUrl")` 增加（注意 before/after 清理 `OSS_PUBLIC_BASE_URL` / `OSS_KEY_PREFIX`）：

```ts
it("OSS 公网 community 路径通过；错误 origin 拒绝", () => {
  process.env.OSS_PUBLIC_BASE_URL =
    "https://juyouu.oss-cn-shenzhen.aliyuncs.com";
  process.env.OSS_KEY_PREFIX = "prod/";
  const uuid = "123e4567-e89b-12d3-a456-426614174000";
  expect(
    isCommunityUploadUrl(
      `https://juyouu.oss-cn-shenzhen.aliyuncs.com/prod/community/${uuid}.png`,
    ),
  ).toBe(true);
  expect(
    isCommunityUploadUrl(
      `https://evil.oss-cn-shenzhen.aliyuncs.com/prod/community/${uuid}.png`,
    ),
  ).toBe(false);
  expect(
    isCommunityUploadUrl(
      `https://juyouu.oss-cn-shenzhen.aliyuncs.com/prod/covers/${uuid}.png`,
    ),
  ).toBe(false);
});
```

- [ ] **Step 2: 跑测确认新用例 FAIL**

Run: `pnpm --filter @activity/api exec vitest run src/community/posts.service.spec.ts -t isCommunityUploadUrl`

- [ ] **Step 3: 实现 OSS 分支**

在 `isCommunityUploadUrl` 中：先跑现有本机 pathname 规则；若不通过且配置了 `OSS_PUBLIC_BASE_URL`，则：

1. 解析 `OSS_PUBLIC_BASE_URL` origin
2. `parsed.origin === ossOrigin`
3. pathname 匹配  
   `^/${escapeRegex(keyPrefix)}community/[0-9a-f-]{36}\.(jpe?g|png|webp|gif)$`（忽略扩展名大小写）
4. 同样禁止 userinfo/search/hash

`keyPrefix` 用 `normalizeKeyPrefix(process.env.OSS_KEY_PREFIX ?? "")`（从 `object-storage` 导入，避免重复逻辑）。

本机规则保持不变，使无 OSS 时行为与现网一致。

- [ ] **Step 4: 跑测 PASS**

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/community/posts.service.ts apps/api/src/community/posts.service.spec.ts
git commit -m "$(cat <<'EOF'
feat(api): 社区图 URL 校验接受 OSS 公网路径

EOF
)"
```

---

### Task 5: 头像 URL 校验支持 OSS

**Files:**
- Modify: `apps/api/src/auth/avatar-url.ts`
- Modify: `apps/api/src/auth/avatar-url.spec.ts`

- [ ] **Step 1: 追加测**

```ts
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
  expect(
    isAllowedAvatarUrl(
      `https://evil.com/avatars/${uuid}.jpg`,
    ),
  ).toBe(false);
});
```

（`afterEach` 恢复 env）

- [ ] **Step 2: 跑测 FAIL → 实现**

`isAllowedAvatarUrl`：保留拒绝 `wxfile`/`file`/`weixin` 与 `..`；本机仍 `pathname.includes("/uploads/avatars/")`；另增与社区同构的 OSS origin + `/{prefix}avatars/{uuid}.{ext}` 分支。

- [ ] **Step 3: 跑 `avatar-url.spec.ts` + 相关 `auth.service.spec.ts` PASS**

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/auth/avatar-url.ts apps/api/src/auth/avatar-url.spec.ts
git commit -m "$(cat <<'EOF'
feat(api): 头像 URL 校验接受 OSS 公网路径

EOF
)"
```

---

### Task 6: 环境变量与部署文档

**Files:**
- Modify: `apps/api/.env.example`
- Modify: `deploy/.env.example`
- Modify: `docs/deploy-docker.md`（文首「不含 OSS」改为「OSS 可选」并加配置小节）
- Modify: `docs/adr/0010-backend-ops-stack.md` 实现备注
- Modify: `docs/backend-ops-roadmap.md` 阶段 B 存储行
- Modify: `docs/adr/0012-user-profile-display.md`、`docs/adr/0016-community-feed.md` 中「OSS 后置」指向本切片
- Modify: `docs/roadmap.md` 若有 OSS/上传相关未勾项则勾选或加注

- [ ] **Step 1: `.env.example` 追加**

```bash
# 阿里云 OSS（五项齐备后新上传走 OSS；缺一则仍落盘 uploads/）
# OSS_PUBLIC_BASE_URL 用控制台「Bucket 域名」，带 https、无尾斜杠
# 例：https://juyouu.oss-cn-shenzhen.aliyuncs.com
OSS_REGION=
OSS_BUCKET=
OSS_ACCESS_KEY_ID=
OSS_ACCESS_KEY_SECRET=
OSS_PUBLIC_BASE_URL=
# 可选，多环境共 Bucket 时加前缀，如 prod/
OSS_KEY_PREFIX=
```

`apps/api/.env.example` 与 `deploy/.env.example` 同步。

- [ ] **Step 2: `docs/deploy-docker.md`**

- 文首改为：可配置 OSS；CDN 仍不含。
- 新增小节「对象存储（可选）」：齐配 `OSS_*`、Bucket 公共读、微信 downloadFile 合法域名、**须重新发版 API**；历史本地 `/api/uploads` 不保证。

- [ ] **Step 3: ADR / roadmap 短注**

- ADR-0010 实现备注：服务端直传 OSS 已开闸；CDN 后置。
- backend-ops 阶段 B：`存储` 行改为 OSS 上传已接、CDN 后置。
- ADR-0012 / 0016：媒体「OSS 后置」改为已由 2026-11-30 切片覆盖（CDN 仍后置）。

- [ ] **Step 4: Commit**

```bash
git add apps/api/.env.example deploy/.env.example docs/
git commit -m "$(cat <<'EOF'
docs: OSS 服务端直传配置与阶段 B 开闸备注

EOF
)"
```

---

### Task 7: 全量验证

- [ ] **Step 1: 单测**

Run: `pnpm --filter @activity/api test`

Expected: PASS

- [ ] **Step 2: type-check**

Run: `pnpm --filter @activity/api type-check`

Expected: PASS

- [ ] **Step 3: 手动清单（实现者勾选，不写进 CI）**

1. 无 `OSS_*`：本地上传三类，URL 仍 `/uploads/...`
2. 齐配后：对象进 Bucket，返回 `https://juyouu.oss-cn-shenzhen.aliyuncs.com/...`
3. 社区发帖带 OSS 图通过；伪造域名拒绝
4. `PATCH /me` 带头像 OSS URL 通过
5. 生产：发版 API + 微信 downloadFile 域名

---

## Self-review（对照规格）

| 规格项 | 任务 |
| --- | --- |
| 服务端直传 + memory put | Task 2–3 |
| 三类上传 | Task 3 |
| 无完整 `OSS_*` 落盘 | Task 1–2 factory |
| 社区 URL OSS | Task 4 |
| 头像 URL OSS（规格修订） | Task 5 |
| 配置 / 发版文档 | Task 6 |
| 不上 CDN / 无存量迁移 | 全计划未引入 |
| 测试与验收 | Task 1–5 单测 + Task 7 |

无 TBD；`OBJECT_STORAGE` / `OssPutError` / `createObjectStorage` 命名前后一致。
