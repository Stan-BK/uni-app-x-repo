import {
  PaymentOrderStatus,
  RefundStatus,
  type Prisma,
} from "@prisma/client";

export type ActivityIdFilter = string | { in: string[] };

const REFUND_NOT_SUCCEEDED: Prisma.PaymentOrderWhereInput["OR"] = [
  { refund: null },
  { refund: { status: { not: RefundStatus.succeeded } } },
];

/** 已支付，但没有退款单或退款单不是 succeeded */
export function paidWithoutSucceededRefund(
  activityId: ActivityIdFilter,
): Prisma.PaymentOrderWhereInput {
  return {
    status: PaymentOrderStatus.paid,
    registration: { activityId },
    OR: REFUND_NOT_SUCCEEDED,
  };
}

/** 关单未完成：仍有 pending 支付单，或已支付但退款未成功（ADR-0019 决策 5） */
export function unfinishedCloseOrders(
  activityId: ActivityIdFilter,
): Prisma.PaymentOrderWhereInput {
  return {
    registration: { activityId },
    OR: [
      { status: PaymentOrderStatus.pending },
      { status: PaymentOrderStatus.paid, OR: REFUND_NOT_SUCCEEDED },
    ],
  };
}
