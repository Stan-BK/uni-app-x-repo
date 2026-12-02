import { ConfigService } from "@nestjs/config";
import { WithdrawalErrorCode } from "@activity/shared";
import {
  IdentityProvider,
  LedgerEntryType,
  WithdrawalStatus,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../prisma/prisma.service";
import { FakeWechatTransfer } from "./fake-wechat-transfer";
import { WithdrawalsService } from "./withdrawals.service";

const DATABASE_URL = process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const now = new Date("2030-07-01T12:00:00.000Z");

describeDb("WithdrawalsService", () => {
  let prisma: PrismaService;
  let transfer: FakeWechatTransfer;
  let service: WithdrawalsService;
  const userIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    transfer = new FakeWechatTransfer();
    const config = {
      get: (key: string) => {
        if (key === "WECHAT_PAY_APP_ID") return "wx8888888888888888";
        if (key === "WECHAT_PAY_MCH_ID") return "1900000109";
        return undefined;
      },
    };
    service = new WithdrawalsService(
      prisma,
      transfer,
      config as unknown as ConfigService,
    );
  });

  afterAll(async () => {
    if (userIds.length > 0) {
      await prisma.ledgerEntry.deleteMany({
        where: { account: { userId: { in: userIds } } },
      });
      await prisma.withdrawal.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.walletAccount.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.userIdentity.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  async function newUser(balanceCents: number, withIdentity = true) {
    const user = await prisma.user.create({ data: { nickname: "owner" } });
    userIds.push(user.id);
    if (withIdentity) {
      await prisma.userIdentity.create({
        data: {
          userId: user.id,
          provider: IdentityProvider.weixin,
          openId: `openid-${user.id}`,
        },
      });
    }
    await prisma.walletAccount.create({
      data: { userId: user.id, availableCents: balanceCents },
    });
    return user;
  }

  it("debits balance, writes withdrawal_debit and returns package", async () => {
    const user = await newUser(5000);

    const item = await service.create(
      user.id,
      { amountCents: 2000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe("transferring");
    expect(item.package).toMatchObject({ appId: "wx8888888888888888" });

    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(3000);

    const entry = await prisma.ledgerEntry.findFirstOrThrow({
      where: { refType: "withdrawal", refId: item.id },
    });
    expect(entry).toMatchObject({
      type: LedgerEntryType.withdrawal_debit,
      availableDeltaCents: -2000,
      availableAfterCents: 3000,
    });
  });

  it("returns the same item for a repeated requestId without a second debit", async () => {
    const user = await newUser(5000);
    const requestId = randomUUID();

    const first = await service.create(user.id, { amountCents: 1000, requestId }, now);
    const second = await service.create(user.id, { amountCents: 1000, requestId }, now);

    expect(second.id).toBe(first.id);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
    expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(1);
  });

  it("rejects amount above balance without any ledger row", async () => {
    const user = await newUser(500);

    await expect(
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
    ).rejects.toThrow(WithdrawalErrorCode.InsufficientBalance);
    expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(500);
    expect(
      await prisma.ledgerEntry.count({ where: { accountId: account.id } }),
    ).toBe(0);
  });

  it("rejects a user without weixin identity before debiting anything", async () => {
    const user = await newUser(5000, false);

    await expect(
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
    ).rejects.toThrow(WithdrawalErrorCode.NeedWechatLogin);

    expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
    expect(
      await prisma.ledgerEntry.count({ where: { accountId: account.id } }),
    ).toBe(0);
  });

  it("never lets two concurrent withdrawals overdraw the balance", async () => {
    const user = await newUser(1500);

    const results = await Promise.allSettled([
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].reason)).toContain(
      WithdrawalErrorCode.InsufficientBalance,
    );
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(500);
    expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(1);
  });

  it("keeps creating status when WeChat create call throws", async () => {
    const user = await newUser(5000);
    const broken = new FakeWechatTransfer();
    broken.createBill = async () => {
      throw new Error("WECHAT_HTTP_500");
    };
    const flaky = new WithdrawalsService(prisma, broken, {
      get: () => undefined,
    } as unknown as ConfigService);

    const item = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe(WithdrawalStatus.creating);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });
});
