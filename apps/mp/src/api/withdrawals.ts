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
