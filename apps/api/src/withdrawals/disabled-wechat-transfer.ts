import type {
  CancelTransferBillResult,
  CreateTransferBillResult,
  QueryTransferBillResult,
  WechatTransferPort,
} from "./wechat-transfer.port";

/**
 * 生产环境未配置微信商家转账时注入。不会真实打款，也不会伪造成功：
 * 服务层在扣款前检查 enabled，直接返回 WITHDRAW_DISABLED；其它 API 调用一律报错。
 * 这样 API 仍可正常启动，不影响免费活动与收费报名。
 */
export class DisabledWechatTransfer implements WechatTransferPort {
  readonly enabled = false;

  async createBill(): Promise<CreateTransferBillResult> {
    throw new Error("WeChat transfer is not configured");
  }

  async queryByOutBillNo(): Promise<QueryTransferBillResult> {
    throw new Error("WeChat transfer is not configured");
  }

  async cancelByOutBillNo(): Promise<CancelTransferBillResult> {
    throw new Error("WeChat transfer is not configured");
  }
}
