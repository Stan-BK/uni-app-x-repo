/** 小程序运行时无 crypto.randomUUID，用 Math.random 生成 v4 格式（仅用于幂等键，不用于安全场景） */
export function uuidV4(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
