import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  WithdrawalErrorCode,
  withdrawFeeCents,
  withdrawPayoutCents,
  type WithdrawalItem,
  type WithdrawalStatusValue,
} from "@activity/shared";
import {
  IdentityProvider,
  LedgerEntryType,
  Prisma,
  WithdrawalStatus,
  type Withdrawal,
} from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  WECHAT_TRANSFER_PORT,
  type QueryTransferBillResult,
  type WechatTransferPort,
} from "./wechat-transfer.port";
import {
  isCancellableWithdrawal,
  isDefinitiveWechatRejection,
  isNotFoundAfterCreate,
  isTerminalWithdrawalStatus,
  mapWechatTransferState,
  newOutBillNo,
  validateWithdrawAmount,
  WECHAT_REJECTED_ON_CREATE,
} from "./withdrawal.rules";

function newCuid(): string {
  return `c${randomBytes(12).toString("hex")}${Date.now().toString(36)}`.slice(
    0,
    25,
  );
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);
  private readonly appId: string;
  private readonly mchId: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WECHAT_TRANSFER_PORT)
    private readonly transferPort: WechatTransferPort,
    config: ConfigService,
  ) {
    this.appId = config.get<string>("WECHAT_PAY_APP_ID") ?? "";
    this.mchId = config.get<string>("WECHAT_PAY_MCH_ID") ?? "";
  }

  async create(
    userId: string,
    input: { amountCents: number; requestId: string },
    now = new Date(),
  ): Promise<WithdrawalItem> {
    // 未开通微信商家转账时在扣款前拒绝，避免余额被扣而无法付款
    if (!this.transferPort.enabled) {
      throw new ServiceUnavailableException(WithdrawalErrorCode.Disabled);
    }
    const amountError = validateWithdrawAmount(input.amountCents);
    if (amountError) {
      throw new BadRequestException(amountError);
    }

    const existing = await this.findByRequest(userId, input.requestId);
    if (existing) {
      return this.toItem(existing);
    }

    // 先确认能付款到微信，避免给无法收款的用户扣减余额
    const identity = await this.prisma.userIdentity.findFirst({
      where: { userId, provider: IdentityProvider.weixin },
      select: { openId: true },
    });
    if (!identity) {
      throw new BadRequestException(WithdrawalErrorCode.NeedWechatLogin);
    }

    // ADR-0023：手续费从提现金额中扣除；余额扣 amount，微信转账 payout
    const feeCents = withdrawFeeCents(input.amountCents);
    const payoutCents = withdrawPayoutCents(input.amountCents);

    const id = newCuid();
    const outBillNo = newOutBillNo();
    try {
      await this.prisma.$transaction(async (tx) => {
        const account = await this.lockAccount(tx, userId, now);
        if (account.availableCents < input.amountCents) {
          throw new ConflictException(WithdrawalErrorCode.InsufficientBalance);
        }
        const availableAfterCents = account.availableCents - input.amountCents;

        await tx.withdrawal.create({
          data: {
            id,
            userId,
            requestId: input.requestId,
            outBillNo,
            amountCents: input.amountCents,
            feeCents,
            payoutCents,
            status: WithdrawalStatus.creating,
            createdAt: now,
          },
        });
        await tx.ledgerEntry.create({
          data: {
            id: newCuid(),
            accountId: account.id,
            type: LedgerEntryType.withdrawal_debit,
            availableDeltaCents: -input.amountCents,
            availableAfterCents,
            idempotencyKey: `withdraw:debit:${id}`,
            refType: "withdrawal",
            refId: id,
            createdAt: now,
          },
        });
        await tx.walletAccount.update({
          where: { id: account.id },
          data: { availableCents: availableAfterCents },
        });
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const again = await this.findByRequest(userId, input.requestId);
        if (again) return this.toItem(again);
      }
      throw error;
    }

    const row = await this.prisma.withdrawal.findUniqueOrThrow({
      where: { id },
    });
    await this.submitBill(row, identity.openId, now);
    const latest = await this.prisma.withdrawal.findUniqueOrThrow({
      where: { id },
    });
    return this.toItem(latest);
  }

  /** 事务外调用微信。失败时保持 creating，由扫描器按商户单号查单 */
  private async submitBill(
    row: Withdrawal,
    openid: string,
    now: Date,
  ): Promise<void> {
    try {
      const created = await this.transferPort.createBill({
        outBillNo: row.outBillNo,
        openid,
        // 到账金额：手续费已在发起时扣除
        amountCents: row.payoutCents,
        remark: "活动收入提现",
      });
      await this.applyWechatState(
        row.id,
        {
          transferBillNo: created.transferBillNo,
          state: created.state,
          failReason: null,
          packageInfo: created.packageInfo,
        },
        now,
      );
    } catch (error) {
      this.logger.warn(
        `withdrawal createBill not confirmed, keep creating outBillNo=${row.outBillNo}`,
        error instanceof Error ? error.stack : String(error),
      );
      if (isDefinitiveWechatRejection(error)) {
        await this.settleRejectedCreate(row, now);
      }
    }
  }

  /**
   * 微信明确拒绝创建（HTTP 4xx）：立即按商户单号查单一次。
   * 查不到即失败并退款；查到则以查单结果为准；查单本身失败（如白名单仍未放行）保持 creating，交给扫描器。
   */
  private async settleRejectedCreate(row: Withdrawal, now: Date): Promise<void> {
    let query: QueryTransferBillResult;
    try {
      query = await this.transferPort.queryByOutBillNo(row.outBillNo);
    } catch (error) {
      this.logger.warn(
        `withdrawal rejected on create but query failed, keep creating outBillNo=${row.outBillNo}`,
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    if (!query.found) {
      this.logger.warn(
        `withdrawal rejected by wechat on create outBillNo=${row.outBillNo}, refunding`,
      );
      await this.finish(
        row.id,
        "failed",
        { failReason: WECHAT_REJECTED_ON_CREATE },
        now,
        [WithdrawalStatus.creating],
      );
      return;
    }
    await this.applyWechatState(
      row.id,
      {
        transferBillNo: query.transferBillNo,
        state: query.state,
        failReason: query.failReason,
      },
      now,
    );
  }

  /** 锁定（不存在则创建）用户钱包行，返回当前余额 */
  private async lockAccount(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
  ): Promise<{ id: string; availableCents: number }> {
    await tx.$executeRaw`
      INSERT INTO "WalletAccount" (id, "userId", "availableCents", "createdAt", "updatedAt")
      VALUES (${newCuid()}, ${userId}, 0, ${now}, ${now})
      ON CONFLICT ("userId") DO NOTHING
    `;
    const rows = await tx.$queryRaw<
      Array<{ id: string; availableCents: number }>
    >`
      SELECT id, "availableCents" FROM "WalletAccount"
      WHERE "userId" = ${userId}
      FOR UPDATE
    `;
    const account = rows[0];
    if (!account) {
      throw new Error("wallet account missing after upsert");
    }
    return account;
  }

  private findByRequest(userId: string, requestId: string) {
    return this.prisma.withdrawal.findUnique({
      where: { userId_requestId: { userId, requestId } },
    });
  }

  /** 把微信快照写入提现单。终态迁移（含退款）由 finish 处理 */
  async applyWechatState(
    id: string,
    snapshot: {
      transferBillNo: string;
      state: string;
      failReason: string | null;
      packageInfo?: string | null;
    },
    now: Date,
  ): Promise<void> {
    const target = mapWechatTransferState(snapshot.state);
    if (target === "transferring") {
      await this.prisma.withdrawal.updateMany({
        where: {
          id,
          status: {
            in: [WithdrawalStatus.creating, WithdrawalStatus.transferring],
          },
        },
        data: {
          status: WithdrawalStatus.transferring,
          transferBillNo: snapshot.transferBillNo,
          wechatState: snapshot.state,
          ...(snapshot.packageInfo !== undefined
            ? { packageInfo: snapshot.packageInfo }
            : {}),
        },
      });
      return;
    }
    await this.finish(
      id,
      target,
      {
        transferBillNo: snapshot.transferBillNo,
        wechatState: snapshot.state,
        failReason: snapshot.failReason,
      },
      now,
    );
  }

  /**
   * 终态迁移。条件更新保证只有一次能从非终态迁入终态；
   * 迁入 failed 时在同一事务内、持有钱包行锁退回余额（withdrawal_refund）。
   * succeeded 不改动余额（提现时已扣减）。
   * fromStatuses 限定允许迁出的来源状态：NOT_FOUND_AFTER_CREATE 只能从 creating 失败，
   * 避免并发回调刚把单据推进到 transferring 后又被「查不到单」误失败并退款。
   */
  async finish(
    id: string,
    target: "succeeded" | "failed",
    extra: {
      transferBillNo?: string;
      wechatState?: string;
      failReason?: string | null;
    },
    now: Date,
    fromStatuses: WithdrawalStatus[] = [
      WithdrawalStatus.creating,
      WithdrawalStatus.transferring,
    ],
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.withdrawal.updateMany({
        where: {
          id,
          status: { in: fromStatuses },
        },
        data: {
          status:
            target === "succeeded"
              ? WithdrawalStatus.succeeded
              : WithdrawalStatus.failed,
          finishedAt: now,
          transferBillNo: extra.transferBillNo,
          wechatState: extra.wechatState,
          failReason: extra.failReason,
        },
      });
      // count===0：已是终态（重复通知/乱序查询），不得再次退款
      if (moved.count === 0 || target === "succeeded") {
        return;
      }

      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      const account = await this.lockAccount(tx, row.userId, now);
      const availableAfterCents = account.availableCents + row.amountCents;
      await tx.ledgerEntry.create({
        data: {
          id: newCuid(),
          accountId: account.id,
          type: LedgerEntryType.withdrawal_refund,
          availableDeltaCents: row.amountCents,
          availableAfterCents,
          idempotencyKey: `withdraw:refund:${id}`,
          refType: "withdrawal",
          refId: id,
          createdAt: now,
        },
      });
      await tx.walletAccount.update({
        where: { id: account.id },
        data: { availableCents: availableAfterCents },
      });
    });
  }

  /** 按商户单号同步（微信回调入口：回调只提供单号，状态以查单为准） */
  async syncByOutBillNo(outBillNo: string, now = new Date()): Promise<void> {
    const row = await this.prisma.withdrawal.findUnique({
      where: { outBillNo },
      select: { id: true },
    });
    if (!row) {
      this.logger.warn(`transfer notify for unknown outBillNo=${outBillNo}`);
      return;
    }
    await this.syncOne(row.id, now);
  }

  /** 查单并同步一条非终态提现单 */
  async syncOne(id: string, now = new Date()): Promise<void> {
    const row = await this.prisma.withdrawal.findUnique({ where: { id } });
    if (!row || isTerminalWithdrawalStatus(row.status)) {
      return;
    }

    const query = await this.transferPort.queryByOutBillNo(row.outBillNo);
    if (!query.found) {
      if (
        row.status === WithdrawalStatus.creating &&
        isNotFoundAfterCreate(row.createdAt, now)
      ) {
        this.logger.error(
          `withdrawal not found on wechat after window outBillNo=${row.outBillNo}`,
        );
        await this.finish(
          row.id,
          "failed",
          { failReason: "NOT_FOUND_AFTER_CREATE" },
          now,
          [WithdrawalStatus.creating],
        );
      }
      return;
    }

    await this.applyWechatState(
      row.id,
      {
        transferBillNo: query.transferBillNo,
        state: query.state,
        failReason: query.failReason,
      },
      now,
    );
  }

  /**
   * 本人提现记录，按创建时间倒序。纯读：状态同步由扫描器/回调负责。
   * MVP 不做分页：个人提现频次低，取最近 50 条即可。
   */
  async listForUser(userId: string): Promise<WithdrawalItem[]> {
    const rows = await this.prisma.withdrawal.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return rows.map((row) => this.toItem(row));
  }

  /** 他人的单据与不存在一致返回 NotFound，不泄露其存在性 */
  async getForUser(userId: string, id: string): Promise<WithdrawalItem> {
    const row = await this.prisma.withdrawal.findFirst({
      where: { id, userId },
    });
    if (!row) {
      throw new NotFoundException(WithdrawalErrorCode.NotFound);
    }
    return this.toItem(row);
  }

  /**
   * 用户撤销待确认收款（ADR-0024）。
   * 只有微信仍为 WAIT_USER_CONFIRM 时可撤销；撤销受理后保持 transferring（CANCELING），
   * 退款只在微信确认 CANCELLED 后经 applyWechatState → finish 发生。
   */
  async cancelConfirm(
    userId: string,
    id: string,
    now = new Date(),
  ): Promise<WithdrawalItem> {
    const row = await this.prisma.withdrawal.findFirst({ where: { id, userId } });
    if (!row) {
      throw new NotFoundException(WithdrawalErrorCode.NotFound);
    }
    if (!isCancellableWithdrawal(row)) {
      throw new ConflictException(WithdrawalErrorCode.CancelNotAllowed);
    }

    let result: { transferBillNo: string; state: string };
    try {
      result = await this.transferPort.cancelByOutBillNo(row.outBillNo);
    } catch (error) {
      if (isDefinitiveWechatRejection(error)) {
        // 微信明确拒绝（如已确认收款或超过有效期）：以查单为准，不改余额
        await this.syncOne(row.id, now);
        throw new ConflictException(WithdrawalErrorCode.CancelRejected);
      }
      // 超时 / 网络 / 5xx：结果未知，保持现状，交给查单补偿
      this.logger.warn(
        `withdrawal cancel not confirmed, keep state outBillNo=${row.outBillNo}`,
        error instanceof Error ? error.stack : String(error),
      );
      return this.toItem(await this.prisma.withdrawal.findUniqueOrThrow({ where: { id } }));
    }

    await this.applyWechatState(
      row.id,
      {
        transferBillNo: row.transferBillNo ?? result.transferBillNo,
        state: result.state,
        failReason: null,
      },
      now,
    );
    return this.toItem(await this.prisma.withdrawal.findUniqueOrThrow({ where: { id } }));
  }

  private toItem(row: Withdrawal): WithdrawalItem {
    const showPackage =
      row.status === WithdrawalStatus.transferring &&
      row.packageInfo !== null &&
      row.wechatState === "WAIT_USER_CONFIRM";
    return {
      id: row.id,
      amountCents: row.amountCents,
      feeCents: row.feeCents,
      payoutCents: row.payoutCents,
      status: row.status as WithdrawalStatusValue,
      failReason: row.failReason,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      cancelling:
        row.status === WithdrawalStatus.transferring &&
        row.wechatState === "CANCELING",
      package: showPackage
        ? {
            appId: this.appId,
            mchId: this.mchId,
            package: row.packageInfo!,
          }
        : null,
    };
  }
}
