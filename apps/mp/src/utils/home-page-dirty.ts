/** 首页 Tab：公开活动列表/热门改过再刷新，避免 Tab 切换无意义重拉 */

let dirty = true;

export function markHomePageDirty() {
  dirty = true;
}

/** 读取并清除；true 表示本次 onShow 需要拉列表与热门 */
export function consumeHomePageDirty() {
  const next = dirty;
  dirty = false;
  return next;
}
