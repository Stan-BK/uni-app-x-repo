/** 与 Prisma LedgerEntryType 对齐 */
export const LedgerEntryType = {
  SettlementCredit: "settlement_credit",
  WithdrawalDebit: "withdrawal_debit",
  WithdrawalRefund: "withdrawal_refund",
} as const;
export type LedgerEntryType =
  (typeof LedgerEntryType)[keyof typeof LedgerEntryType];

export const LEDGER_ENTRY_TYPE_LABEL: Record<LedgerEntryType, string> = {
  settlement_credit: "结算入账",
  withdrawal_debit: "提现",
  withdrawal_refund: "提现退回",
};

export type WalletView = {
  availableCents: number;
  pendingCents: number;
  /** 提现中（创建中 + 待确认收款 + 处理中）金额合计 */
  withdrawingCents: number;
};

export type WalletLedgerItem = {
  id: string;
  type: LedgerEntryType;
  availableDeltaCents: number;
  availableAfterCents: number;
  createdAt: string;
  title: string;
  activityId: string | null;
};

export type WalletPendingItem = {
  activityId: string;
  title: string;
  pendingCents: number;
  endAt: string;
  lifecycle: string;
};

export type WalletPaged<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
