import {
  createRegistration,
  syncRegistrationPayment,
  type RegistrationPayParams,
} from "@/api/registrations";

export function isRegistrationPaymentConfirmed(input: {
  status: string;
  paymentStatus?: "pending" | "paid" | null;
}): boolean {
  return input.status === "confirmed" || input.paymentStatus === "paid";
}

function isPayCancelled(err: unknown): boolean {
  const msg =
    (err as { errMsg?: string })?.errMsg ??
    (err instanceof Error ? err.message : "");
  return /cancel/i.test(msg);
}

/** 拉起微信支付；用户取消返回 cancel，其它失败返回 fail，成功返回 success */
export async function launchWechatRegistrationPay(
  pay: RegistrationPayParams,
): Promise<"success" | "cancel" | "fail"> {
  try {
    await uni.requestPayment({
      provider: "wxpay",
      timeStamp: pay.timeStamp,
      nonceStr: pay.nonceStr,
      package: pay.package,
      signType: pay.signType,
      paySign: pay.paySign,
    });
    return "success";
  } catch (err) {
    if (isPayCancelled(err)) return "cancel";
    return "fail";
  }
}

/** 支付 sheet 关闭后同步服务端状态 */
export async function syncAfterPaymentSheet(registrationId: string) {
  return syncRegistrationPayment(registrationId);
}

/** 微信支付成功但服务端尚未确认时的提示 */
export const REGISTRATION_PAYMENT_PENDING_CONFIRM_TOAST =
  "支付结果确认中，请到我的报名查看";

export type PayExistingRegistrationOutcome =
  | "paid"
  | "cancel"
  | "fail"
  | "pending_confirm"
  | "unavailable";

/**
 * 对已有待支付报名续付：服务端对未过期待支付单复用同一支付单（ADR-0014）。
 * 详情页与「我的报名」共用，避免两处各自维护拉起支付的分支。
 */
export async function payExistingRegistration(input: {
  activityId: string;
  name: string;
  phone: string;
}): Promise<PayExistingRegistrationOutcome> {
  const result = await createRegistration({
    activityId: input.activityId,
    name: input.name,
    phone: input.phone,
  });
  if (
    isRegistrationPaymentConfirmed({
      status: result.status,
      paymentStatus: result.paymentStatus,
    })
  ) {
    return "paid";
  }
  if (!result.pay) return "unavailable";

  const payResult = await launchWechatRegistrationPay(result.pay);
  if (payResult === "cancel") return "cancel";
  if (payResult === "fail") return "fail";

  try {
    const synced = await syncAfterPaymentSheet(result.id);
    if (
      isRegistrationPaymentConfirmed({
        status: synced.status,
        paymentStatus: synced.paymentStatus,
      })
    ) {
      return "paid";
    }
  } catch {
    /* 同步失败时仍可能已支付，交由列表刷新兜底 */
  }
  return "pending_confirm";
}

export function toastForPayOutcome(outcome: PayExistingRegistrationOutcome): {
  title: string;
  icon: "success" | "none";
} {
  switch (outcome) {
    case "paid":
      return { title: "支付成功", icon: "success" };
    case "cancel":
      return { title: "待支付", icon: "none" };
    case "fail":
      return { title: "支付未完成", icon: "none" };
    case "unavailable":
      return { title: "暂无法拉起支付", icon: "none" };
    case "pending_confirm":
      return { title: REGISTRATION_PAYMENT_PENDING_CONFIRM_TOAST, icon: "none" };
  }
}
