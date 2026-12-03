import { useDevLoginCode } from "./auth";

export type WechatPhoneDetail = {
  errMsg?: string;
  code?: string;
};

export type WechatPhoneAttempt =
  | { ok: true; code: string }
  | { ok: false; denied: boolean };

/** 从 getPhoneNumber 回调取出一次性 code。拒绝授权与其他失败分开。 */
export function wechatPhoneAttempt(
  detail: WechatPhoneDetail | undefined,
): WechatPhoneAttempt {
  const errMsg = detail?.errMsg ?? "";
  const code = detail?.code?.trim() ?? "";
  if (errMsg.includes(":ok")) {
    return code ? { ok: true, code } : { ok: false, denied: false };
  }
  const denied =
    !errMsg ||
    errMsg.includes("user deny") ||
    errMsg.includes("user cancel");
  return { ok: false, denied };
}

export function phoneBindFailureToast(attempt: WechatPhoneAttempt): string | null {
  if (attempt.ok) return null;
  return attempt.denied ? "需要授权微信手机号" : "获取微信手机号失败，请重试";
}

export function devPhoneBindCode(): string {
  return "dev";
}

export function shouldUseDevPhoneBind(): boolean {
  return useDevLoginCode();
}
