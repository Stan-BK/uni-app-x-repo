import {
  WithdrawalErrorCode,
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
} from "@activity/shared";
import { ApiError } from "@/utils/request";

export function formatYuan(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * 元（最多 2 位小数）→ 整数分；按字符串解析，避免浮点误差。
 * 非法输入返回 null。
 */
export function parseYuanToCents(input: string): number | null {
  const text = input.trim();
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
  return cents > 0 ? cents : null;
}

/** 客户端提示；服务端为准 */
export function validateAmountCents(
  cents: number | null,
  availableCents: number,
): string | null {
  if (cents === null) return "请输入正确的金额（最多两位小数）";
  if (cents < WITHDRAW_MIN_CENTS) return "单笔至少 1 元";
  if (cents > WITHDRAW_MAX_CENTS) return "单笔最高 1999.99 元";
  if (cents > availableCents) return "超过可用余额";
  return null;
}

const ERROR_TEXT: Record<string, string> = {
  [WithdrawalErrorCode.AmountTooSmall]: "单笔至少 1 元",
  [WithdrawalErrorCode.AmountTooLarge]: "单笔最高 1999.99 元",
  [WithdrawalErrorCode.InsufficientBalance]: "可用余额不足",
  [WithdrawalErrorCode.NotFound]: "提现记录不存在",
  [WithdrawalErrorCode.NeedWechatLogin]: "请使用微信登录后再提现",
  [WithdrawalErrorCode.Disabled]: "提现功能暂未开通",
  [WithdrawalErrorCode.CancelNotAllowed]: "当前无法取消确认收款",
  [WithdrawalErrorCode.CancelRejected]: "微信已不支持撤销，请刷新查看结果",
};

/** 服务端把错误码放在 code 或 message 中，两处都识别；其它错误回落到原文案 */
export function withdrawalErrorText(err: unknown, fallback = "提现失败"): string {
  if (err instanceof ApiError) {
    return (
      (err.code && ERROR_TEXT[err.code]) ||
      ERROR_TEXT[err.message] ||
      err.message ||
      fallback
    );
  }
  return err instanceof Error ? err.message || fallback : fallback;
}
