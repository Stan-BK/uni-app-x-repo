import type { WithdrawalItem } from "@activity/shared";
import { request } from "@/utils/request";

export type { WithdrawalItem };

export function createWithdrawal(input: {
  amountCents: number;
  requestId: string;
}) {
  return request<WithdrawalItem>("/me/withdrawals", {
    method: "POST",
    data: input,
  });
}

export function getWithdrawal(id: string) {
  return request<WithdrawalItem>(`/me/withdrawals/${encodeURIComponent(id)}`);
}

/** 服务端不分页，固定返回最近 50 条：`{ items }` */
export function listWithdrawals() {
  return request<{ items: WithdrawalItem[] }>("/me/withdrawals");
}

/** 撤销待确认收款（ADR-0024）：仅微信仍为待用户确认时可用 */
export function cancelWithdrawal(id: string) {
  return request<WithdrawalItem>(
    `/me/withdrawals/${encodeURIComponent(id)}/cancel`,
    { method: "POST" },
  );
}
