import type { WithdrawalPackage } from "@activity/shared";

/**
 * 适配层：拉起微信「商家转账 · 用户确认收款」页。
 *
 * 已核对：`@dcloudio/types@3.4.31`（uni-patches/wx）在 `interface Uni` 上声明
 * `requestMerchantTransfer(option: RequestMerchantTransferOption)`，必填 `mchId`、`package`，
 * 可选 `appId`（普通模式必填）/ `success` / `fail` / `complete`；基础库 >= 3.3.0。
 * mp-weixin 的 `uni` 代理对未封装的 API 回落到 `wx[name]`，故 `uni.requestMerchantTransfer`
 * 在微信小程序里即 `wx.requestMerchantTransfer`。
 * `success` 仅表示用户已在确认页确认；最终到账状态以服务端回调/扫描为准。
 */
export type MerchantTransferOutcome =
  | "success"
  | "cancel"
  | "fail"
  | "unsupported";

function isCancelled(err: unknown): boolean {
  const msg = (err as { errMsg?: string } | undefined)?.errMsg ?? "";
  return /cancel/i.test(msg);
}

export function launchMerchantTransfer(
  pkg: WithdrawalPackage,
): Promise<MerchantTransferOutcome> {
  return new Promise((resolve) => {
    // 基础库 < 3.3.0 或非微信端时该方法不存在
    if (typeof uni.requestMerchantTransfer !== "function") {
      resolve("unsupported");
      return;
    }
    uni.requestMerchantTransfer({
      mchId: pkg.mchId,
      appId: pkg.appId,
      package: pkg.package,
      success: () => resolve("success"),
      fail: (err) => resolve(isCancelled(err) ? "cancel" : "fail"),
    });
  });
}
