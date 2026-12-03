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

/** 单笔提现下限：0.1 元（10 分）。微信商家转账单笔最低额度，低于此值会返回「超过单笔转账上下限」（ADR-0020 决策 3 修订） */
export const WITHDRAW_MIN_CENTS = 10;
/** 单笔提现上限：1999.99 元（分）。低于 2000 元，微信不要求收款人实名（ADR-0020 决策 3） */
export const WITHDRAW_MAX_CENTS = 199999;

export const WithdrawalErrorCode = {
  AmountTooSmall: "WITHDRAW_AMOUNT_TOO_SMALL",
  AmountTooLarge: "WITHDRAW_AMOUNT_TOO_LARGE",
  InsufficientBalance: "WITHDRAW_INSUFFICIENT_BALANCE",
  NotFound: "WITHDRAW_NOT_FOUND",
  NeedWechatLogin: "WITHDRAW_NEED_WECHAT_LOGIN",
  /** 生产环境未配置微信商家转账：功能暂未开通，发起前即拒绝，不扣款 */
  Disabled: "WITHDRAW_DISABLED",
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
  amountCents: number;
  status: WithdrawalStatusValue;
  failReason: string | null;
  createdAt: string;
  finishedAt: string | null;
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
  status: WithdrawalStatusValue;
  failReason: string | null;
  outBillNo: string;
  transferBillNo: string | null;
  wechatState: string | null;
  createdAt: string;
  finishedAt: string | null;
};
