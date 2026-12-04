/** 提现单状态，与 Prisma WithdrawalStatus 取值一致 */
export const WithdrawalStatusCode = {
  Creating: "creating",
  Transferring: "transferring",
  Succeeded: "succeeded",
  Failed: "failed",
} as const;
export type WithdrawalStatusValue =
  (typeof WithdrawalStatusCode)[keyof typeof WithdrawalStatusCode];

export const WITHDRAWAL_STATUS_LABEL: Record<WithdrawalStatusValue, string> = {
  creating: "提交中",
  transferring: "待确认收款",
  succeeded: "已到账",
  failed: "已退回",
};

/** 单笔提现下限：1 元（100 分）。ADR-0023 决策 4 */
export const WITHDRAW_MIN_CENTS = 100;
/** 单笔提现上限：200 元（分）。与商户号默认单笔限额一致，且低于 2000 元，微信不要求收款人实名（ADR-0020 决策 3） */
export const WITHDRAW_MAX_CENTS = 20000;

/** 提现手续费千分比（ADR-0023 决策 3） */
export const WITHDRAW_FEE_PERMILLE = 6;
/** 单笔最低手续费：0.1 元（10 分） */
export const WITHDRAW_FEE_MIN_CENTS = 10;

/**
 * 提现手续费（分）：max(最低手续费, round(金额 × 6‰))，四舍五入半数向上。
 * 整数运算：floor((x + 500) / 1000) 等价于 round(x / 1000)，避免浮点误差。
 * 仅对已通过金额校验的整数分调用。
 */
export function withdrawFeeCents(amountCents: number): number {
  const byRate = Math.floor((amountCents * WITHDRAW_FEE_PERMILLE + 500) / 1000);
  return Math.max(WITHDRAW_FEE_MIN_CENTS, byRate);
}

/** 到账金额（分）= 提现金额 − 手续费；即微信商家转账金额 */
export function withdrawPayoutCents(amountCents: number): number {
  return amountCents - withdrawFeeCents(amountCents);
}

export const WithdrawalErrorCode = {
  AmountTooSmall: "WITHDRAW_AMOUNT_TOO_SMALL",
  AmountTooLarge: "WITHDRAW_AMOUNT_TOO_LARGE",
  InsufficientBalance: "WITHDRAW_INSUFFICIENT_BALANCE",
  NotFound: "WITHDRAW_NOT_FOUND",
  NeedWechatLogin: "WITHDRAW_NEED_WECHAT_LOGIN",
  /** 生产环境未配置微信商家转账：功能暂未开通，发起前即拒绝，不扣款 */
  Disabled: "WITHDRAW_DISABLED",
  /** 当前状态不可撤销确认收款（仅用户未确认的待确认收款可撤销，ADR-0024） */
  CancelNotAllowed: "WITHDRAW_CANCEL_NOT_ALLOWED",
  /** 微信明确拒绝撤销（如已确认收款或超过有效期），余额不变（ADR-0024） */
  CancelRejected: "WITHDRAW_CANCEL_REJECTED",
} as const;
export type WithdrawalErrorCode =
  (typeof WithdrawalErrorCode)[keyof typeof WithdrawalErrorCode];

/** 小程序拉起「确认收款」页所需参数 */
export type WithdrawalPackage = {
  appId: string;
  mchId: string;
  package: string;
};

export type WithdrawalItem = {
  id: string;
  /** 提现金额（余额扣减额） */
  amountCents: number;
  /** 手续费（分）；迁移前的历史单为 0 */
  feeCents: number;
  /** 到账金额（分）= amountCents − feeCents，即微信转账金额 */
  payoutCents: number;
  status: WithdrawalStatusValue;
  failReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** 微信撤销受理中（wechatState = CANCELING），ADR-0024 */
  cancelling: boolean;
  /** 仅 transferring 且微信仍为待确认时返回 */
  package: WithdrawalPackage | null;
};

/** Admin 只读列表行 */
export type AdminWithdrawalRow = {
  id: string;
  userId: string;
  /** 提现人昵称，未设置时为 null */
  nickname: string | null;
  amountCents: number;
  feeCents: number;
  payoutCents: number;
  status: WithdrawalStatusValue;
  failReason: string | null;
  outBillNo: string;
  transferBillNo: string | null;
  wechatState: string | null;
  createdAt: string;
  finishedAt: string | null;
};
