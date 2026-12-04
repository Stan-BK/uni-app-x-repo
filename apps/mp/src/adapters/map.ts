/** 地图适配：打开活动地点；无坐标、不支持或失败时降级复制地址。平台差异收口在此。 */

export type ActivityPlace = {
  name: string;
  lat?: number | null;
  lng?: number | null;
};

/** 打开地图的结果；`copied` 表示已降级为复制地址 */
export type PlaceOpenOutcome = "opened" | "copied" | "failed";

/** 坐标是否可用于地图：两者均为有限数字，且在经纬度范围内 */
export function hasValidPlaceCoords(p: ActivityPlace): boolean {
  const { lat, lng } = p;
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function tryOpenLocation(p: ActivityPlace & { lat: number; lng: number }): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      uni.openLocation({
        latitude: p.lat,
        longitude: p.lng,
        name: p.name,
        address: p.name,
        scale: 16,
        success: () => resolve(true),
        fail: () => resolve(false),
      });
    } catch {
      // 平台不支持 openLocation 时同步抛错，按失败处理
      resolve(false);
    }
  });
}

function copyPlaceName(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    uni.setClipboardData({
      data: name,
      success: () => resolve(true),
      fail: () => resolve(false),
    });
  });
}

/**
 * 打开活动地点。
 * 1. 坐标有效时调用 `uni.openLocation`，成功返回 `opened`。
 * 2. 无坐标或打开失败时复制地点名称，返回 `copied`。
 * 3. 复制也失败时返回 `failed`。
 */
export async function openActivityPlace(p: ActivityPlace): Promise<PlaceOpenOutcome> {
  const name = p.name.trim();
  if (hasValidPlaceCoords(p)) {
    const opened = await tryOpenLocation({
      name,
      lat: p.lat as number,
      lng: p.lng as number,
    });
    if (opened) return "opened";
  }
  const copied = await copyPlaceName(name);
  return copied ? "copied" : "failed";
}
