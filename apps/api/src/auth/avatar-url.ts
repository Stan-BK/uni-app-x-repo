import { normalizeKeyPrefix } from "../uploads/object-storage";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** OSS 公网地址：`{OSS_PUBLIC_BASE_URL}/{keyPrefix}avatars/{uuid}.{ext}` */
function isOssAvatarUrl(parsed: URL): boolean {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return false;
  }
  const ossBase = process.env.OSS_PUBLIC_BASE_URL?.trim();
  if (!ossBase) return false;
  let ossOrigin: string;
  try {
    ossOrigin = new URL(ossBase).origin;
  } catch {
    return false;
  }
  if (parsed.origin !== ossOrigin) return false;
  const keyPrefix = normalizeKeyPrefix(process.env.OSS_KEY_PREFIX ?? "");
  const re = new RegExp(
    `^/${escapeRegExp(keyPrefix)}avatars/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(?:jpe?g|png|webp|gif)$`,
    "i",
  );
  return re.test(parsed.pathname);
}

export function isAllowedAvatarUrl(value: string): boolean {
  if (!value || /^\s*$/.test(value)) return false;
  if (/^(wxfile:|file:|weixin:)/i.test(value)) return false;
  try {
    const parsed = new URL(value);
    const pathname = parsed.pathname;
    if (pathname.includes("..")) return false;
    if (pathname.includes("/uploads/avatars/")) return true;
    return isOssAvatarUrl(parsed);
  } catch {
    return false;
  }
}
