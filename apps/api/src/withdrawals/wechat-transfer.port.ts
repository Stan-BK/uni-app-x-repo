import type { WechatTransferState } from "./withdrawal.rules";

export const WECHAT_TRANSFER_PORT = Symbol("WECHAT_TRANSFER_PORT");

export type CreateTransferBillResult = {
  transferBillNo: string;
  state: WechatTransferState;
  /** 拉起确认收款页用的 package_info */
  packageInfo: string | null;
};

/** 撤销受理结果：通常为 CANCELING，最终以查单为准（ADR-0024） */
export type CancelTransferBillResult = {
  transferBillNo: string;
  state: WechatTransferState;
};

export type QueryTransferBillResult =
  | { found: false }
  | {
      found: true;
      transferBillNo: string;
      state: WechatTransferState;
      failReason: string | null;
    };

export type TransferNotification = {
  outBillNo: string;
  transferBillNo: string;
  state: WechatTransferState;
  failReason: string | null;
};

export interface WechatTransferPort {
  /** false 时拒绝发起提现（在扣款前），用于生产环境未配置微信转账的降级 */
  readonly enabled: boolean;

  createBill(input: {
    outBillNo: string;
    openid: string;
    amountCents: number;
    remark: string;
  }): Promise<CreateTransferBillResult>;

  queryByOutBillNo(outBillNo: string): Promise<QueryTransferBillResult>;

  /** 撤销转账（用户确认收款前）。返回仅表示受理，最终状态需查单（ADR-0024） */
  cancelByOutBillNo(outBillNo: string): Promise<CancelTransferBillResult>;
}
