export const OBJECT_STORAGE = Symbol("OBJECT_STORAGE");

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
