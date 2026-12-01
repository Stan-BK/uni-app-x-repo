/** 「我的」Tab：报名/钱包数据变过再刷新，避免从二级页返回无意义重拉闪屏 */

let dirty = true;

export function markMinePageDirty() {
  dirty = true;
}

/** 读取并清除；true 表示本次 onShow 需要拉报名列表与钱包 */
export function consumeMinePageDirty() {
  const next = dirty;
  dirty = false;
  return next;
}
