import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  WithdrawalErrorCode,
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
  type WechatTransferPort,
} from "./wechat-transfer.port";
import {
  mapWechatTransferState,
  newOutBillNo,
  validateWithdrawAmount,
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
            status: WithdrawalStatus.creating,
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
        amountCents: row.amountCents,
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
    }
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

  /** 把微信快照写入提现单。终态迁移在 finish 中处理（Task 6） */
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

  /** PLACEHOLDER：Task 6 替换为终态迁移与退款的完整实现 */
  async finish(
    id: string,
    target: "succeeded" | "failed",
    extra: {
      transferBillNo?: string;
      wechatState?: string;
      failReason?: string | null;
    },
    now: Date,
  ): Promise<void> {
    void id;
    void target;
    void extra;
    void now;
    throw new Error("finish() implemented in Task 6");
  }

  private toItem(row: Withdrawal): WithdrawalItem {
    const showPackage =
      row.status === WithdrawalStatus.transferring &&
      row.packageInfo !== null &&
      row.wechatState === "WAIT_USER_CONFIRM";
    return {
      id: row.id,
      amountCents: row.amountCents,
      status: row.status as WithdrawalStatusValue,
      failReason: row.failReason,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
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
