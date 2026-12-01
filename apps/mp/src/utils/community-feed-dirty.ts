/** 社区 Tab：动态流改过再刷新，避免 Tab 切换无意义重拉 */

let dirty = true;

export function markCommunityFeedDirty() {
  dirty = true;
}

/** 读取并清除；true 表示本次 onShow 需要重拉动态流 */
export function consumeCommunityFeedDirty() {
  const next = dirty;
  dirty = false;
  return next;
}
