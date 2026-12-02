import type {
  CreateTransferBillResult,
  QueryTransferBillResult,
  WechatTransferPort,
} from "./wechat-transfer.port";
import type { WechatTransferState } from "./withdrawal.rules";

type StoredBill = {
  transferBillNo: string;
  state: WechatTransferState;
  failReason: string | null;
};

/** 本地开发与测试用：未配置微信转账时注入 */
export class FakeWechatTransfer implements WechatTransferPort {
  readonly enabled = true;
  private readonly bills = new Map<string, StoredBill>();
  private seq = 0;

  async createBill(input: {
    outBillNo: string;
    openid: string;
    amountCents: number;
    remark: string;
  }): Promise<CreateTransferBillResult> {
    this.seq += 1;
    const bill: StoredBill = {
      transferBillNo: `fake-tb-${this.seq}`,
      state: "WAIT_USER_CONFIRM",
      failReason: null,
    };
    this.bills.set(input.outBillNo, bill);
    return {
      transferBillNo: bill.transferBillNo,
      state: bill.state,
      packageInfo: `fake-package-${this.seq}`,
    };
  }

  async queryByOutBillNo(outBillNo: string): Promise<QueryTransferBillResult> {
    const bill = this.bills.get(outBillNo);
    if (!bill) return { found: false };
    return { found: true, ...bill };
  }

  /** 测试辅助：模拟用户确认或微信终态 */
  setState(
    outBillNo: string,
    state: WechatTransferState,
    failReason: string | null = null,
  ) {
    const bill = this.bills.get(outBillNo);
    if (bill) {
      bill.state = state;
      bill.failReason = failReason;
    }
  }
}
