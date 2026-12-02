import { Injectable } from "@nestjs/common";

export const REGISTRATION_CANCEL_HOOK = Symbol("REGISTRATION_CANCEL_HOOK");

export type CloseActivityResult = {
  /** 无 pending 支付单，且已支付订单全部退款成功 */
  complete: boolean;
};

export interface RegistrationCancelHook {
  /** 取消某活动下全部有效免费报名（已确认） */
  cancelAllForActivity(activityId: string): Promise<void>;
  /**
   * 活动关闭一轮：关未支付单、退已支付、全部完成后取消免费已确认报名。
   * 幂等；未完成时返回 `complete: false`，不抛错（ADR-0019）。
   */
  tryCloseActivity(activityId: string): Promise<CloseActivityResult>;
  /** 同步关单：未完成则抛 409。运营下架使用 */
  closeActivity(activityId: string): Promise<void>;
}

@Injectable()
export class NoopRegistrationCancelHook implements RegistrationCancelHook {
  async cancelAllForActivity(_activityId: string): Promise<void> {
    // P0-4 接入真实报名取消
  }

  async tryCloseActivity(_activityId: string): Promise<CloseActivityResult> {
    return { complete: true };
  }

  async closeActivity(_activityId: string): Promise<void> {
    // P0-4 接入真实报名取消
  }
}
