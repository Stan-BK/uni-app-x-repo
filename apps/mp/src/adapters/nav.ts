/** 胶囊按钮下沿与页面内容之间的间距（px） */
const CAPSULE_GAP_PX = 4;
/** 无法读取胶囊信息时的兜底导航栏高度（px） */
const FALLBACK_NAV_HEIGHT_PX = 44;

let cachedTopPx: number | null = null;

/**
 * 一级页内容区的 padding-top（px）：让内容位于胶囊按钮下沿之下 4px。
 * 微信端读取 `getMenuButtonBoundingClientRect().bottom`；其他端或读取失败时，
 * 退回为 `statusBarHeight + 44`。结果缓存，避免每个页面重复调用。
 */
export function getPageContentTopPx(): number {
  if (cachedTopPx !== null) return cachedTopPx;

  let capsuleBottom = 0;
  // #ifdef MP-WEIXIN
  try {
    capsuleBottom = uni.getMenuButtonBoundingClientRect().bottom || 0;
  } catch {
    capsuleBottom = 0;
  }
  // #endif

  if (!capsuleBottom) {
    let statusBarHeight = 0;
    try {
      statusBarHeight = uni.getWindowInfo().statusBarHeight || 0;
    } catch {
      statusBarHeight = 0;
    }
    capsuleBottom = statusBarHeight + FALLBACK_NAV_HEIGHT_PX;
  }

  cachedTopPx = capsuleBottom + CAPSULE_GAP_PX;
  return cachedTopPx;
}
