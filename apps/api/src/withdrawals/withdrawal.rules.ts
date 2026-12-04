import { randomBytes } from "node:crypto";
import {
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
  WithdrawalErrorCode,
  WithdrawalStatusCode,
  type WithdrawalStatusValue,
} from "@activity/shared";

/** 创建接口超时/非 200 后，查不到单的最长等待时间（规格 §6.3） */
export const NOT_FOUND_WINDOW_MS = 60 * 60 * 1000;

export type WechatTransferState =
  | "ACCEPTED"
  | "WAIT_USER_CONFIRM"
  | "PROCESSING"
  | "TRANSFERING"
  | "CANCELING"
  | "SUCCESS"
  | "FAIL"
  | "CANCELLED";

export function validateWithdrawAmount(
  amountCents: number,
): WithdrawalErrorCode | null {
  // NaN / 小数 / Infinity 等非安全整数一律拒绝，避免 NaN 绕过区间比较
  if (!Number.isSafeInteger(amountCents)) {
    return WithdrawalErrorCode.AmountTooSmall;
  }
  if (amountCents < WITHDRAW_MIN_CENTS) {
    return WithdrawalErrorCode.AmountTooSmall;
  }
  if (amountCents > WITHDRAW_MAX_CENTS) {
    return WithdrawalErrorCode.AmountTooLarge;
  }
  return null;
}

/** 微信单据状态 → 内部状态（ADR-0020 决策 5） */
export function mapWechatTransferState(
  state: string,
): Exclude<WithdrawalStatusValue, "creating"> {
  if (state === "SUCCESS") return WithdrawalStatusCode.Succeeded;
  if (state === "FAIL" || state === "CANCELLED") {
    return WithdrawalStatusCode.Failed;
  }
  return WithdrawalStatusCode.Transferring;
}

export function isTerminalWithdrawalStatus(status: string): boolean {
  return status === WithdrawalStatusCode.Succeeded ||
    status === WithdrawalStatusCode.Failed;
}

export function isNotFoundAfterCreate(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= NOT_FOUND_WINDOW_MS;
}

/** 创建被微信明确拒绝（未受理）时写入 failReason（ADR-0020 修订 2026-12-03） */
export const WECHAT_REJECTED_ON_CREATE = "WECHAT_REJECTED_ON_CREATE";

/**
 * 微信返回 HTTP 4xx 业务错误即视为未受理；408 为请求超时，语义不确定，不算明确拒绝。
 * 超时、网络错误、5xx 均不属于此类，仍按查单窗口处理。
 */
export function isDefinitiveWechatRejection(error: unknown): boolean {
  const status = (error as { wechatHttpStatus?: unknown } | null)
    ?.wechatHttpStatus;
  return (
    typeof status === "number" && status >= 400 && status < 500 && status !== 408
  );
}

/** 商户单号：字母数字，26 位，创建后固定 */
export function newOutBillNo(): string {
  return `WD${randomBytes(12).toString("hex")}`;
}

/**
 * 仅用户尚未确认收款（微信 WAIT_USER_CONFIRM）时可撤销（ADR-0024）。
 * 与「去确认收款」按钮的展示条件一致；CANCELING 与终态不可再次撤销。
 */
export function isCancellableWithdrawal(row: {
  status: string;
  wechatState: string | null;
}): boolean {
  return (
    row.status === WithdrawalStatusCode.Transferring &&
    row.wechatState === "WAIT_USER_CONFIRM"
  );
}
