import { Injectable } from "@nestjs/common";
import type { AdminWithdrawalRow, WithdrawalStatusValue } from "@activity/shared";
import { PrismaService } from "../prisma/prisma.service";

export const ADMIN_WITHDRAWALS_MAX = 100;

/**
 * 只读观察：本期不提供审核/重试/手动退款（ADR-0020）。
 * 不分页，与用户侧一致：按创建时间倒序取最近 N 条。
 */
@Injectable()
export class AdminWithdrawalsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    query: { status?: string; limit?: number } = {},
  ): Promise<{ items: AdminWithdrawalRow[] }> {
    const limit = Math.min(
      ADMIN_WITHDRAWALS_MAX,
      Math.max(1, Math.trunc(Number(query.limit)) || ADMIN_WITHDRAWALS_MAX),
    );
    const rows = await this.prisma.withdrawal.findMany({
      where: query.status
        ? { status: query.status as WithdrawalStatusValue }
        : {},
      orderBy: { createdAt: "desc" },
      take: limit,
      include: { user: { select: { nickname: true } } },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        nickname: row.user.nickname,
        amountCents: row.amountCents,
        feeCents: row.feeCents,
        payoutCents: row.payoutCents,
        status: row.status as WithdrawalStatusValue,
        failReason: row.failReason,
        outBillNo: row.outBillNo,
        transferBillNo: row.transferBillNo,
        wechatState: row.wechatState,
        createdAt: row.createdAt.toISOString(),
        finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      })),
    };
  }
}
