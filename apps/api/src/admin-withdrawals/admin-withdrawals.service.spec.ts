import { WithdrawalStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../prisma/prisma.service";
import { AdminWithdrawalsService } from "./admin-withdrawals.service";

const DATABASE_URL = process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("AdminWithdrawalsService", () => {
  let prisma: PrismaService;
  let service: AdminWithdrawalsService;
  const userIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AdminWithdrawalsService(prisma);
  });

  afterAll(async () => {
    if (userIds.length > 0) {
      await prisma.withdrawal.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  async function newUser(nickname: string | null) {
    const user = await prisma.user.create({ data: { nickname } });
    userIds.push(user.id);
    return user;
  }

  async function newWithdrawal(
    userId: string,
    status: WithdrawalStatus,
    createdAt: Date,
    extra: Partial<{
      failReason: string;
      transferBillNo: string;
      wechatState: string;
      finishedAt: Date;
    }> = {},
  ) {
    return prisma.withdrawal.create({
      data: {
        userId,
        requestId: randomUUID(),
        outBillNo: `adm${randomUUID().replace(/-/g, "").slice(0, 24)}`,
        amountCents: 2000,
        feeCents: 120,
        payoutCents: 1880,
        status,
        createdAt,
        ...extra,
      },
    });
  }

  it("returns rows with nickname and wechat fields, newest first, within {items}", async () => {
    const user = await newUser("提现人");
    const older = await newWithdrawal(
      user.id,
      WithdrawalStatus.succeeded,
      new Date("2031-01-01T00:00:00.000Z"),
      {
        transferBillNo: `tb-${randomUUID()}`,
        wechatState: "SUCCESS",
        finishedAt: new Date("2031-01-01T01:00:00.000Z"),
      },
    );
    const newer = await newWithdrawal(
      user.id,
      WithdrawalStatus.failed,
      new Date("2031-01-02T00:00:00.000Z"),
      { failReason: "用户未确认收款", wechatState: "CANCELLED" },
    );

    const result = await service.list({ limit: 100 });
    const mine = result.items.filter((row) => row.userId === user.id);

    expect(Object.keys(result)).toEqual(["items"]);
    expect(mine.map((row) => row.id)).toEqual([newer.id, older.id]);
    expect(mine[0]).toMatchObject({
      userId: user.id,
      nickname: "提现人",
      amountCents: 2000,
      feeCents: 120,
      payoutCents: 1880,
      status: "failed",
      failReason: "用户未确认收款",
      wechatState: "CANCELLED",
      transferBillNo: null,
      createdAt: "2031-01-02T00:00:00.000Z",
      finishedAt: null,
    });
    expect(mine[0]!.outBillNo).toBe(newer.outBillNo);
    expect(mine[1]).toMatchObject({
      status: "succeeded",
      wechatState: "SUCCESS",
      transferBillNo: older.transferBillNo,
      finishedAt: "2031-01-01T01:00:00.000Z",
    });
  });

  it("returns null nickname when user has none", async () => {
    const user = await newUser(null);
    await newWithdrawal(
      user.id,
      WithdrawalStatus.creating,
      new Date("2031-02-01T00:00:00.000Z"),
    );

    const result = await service.list();
    const row = result.items.find((r) => r.userId === user.id);
    expect(row?.nickname).toBeNull();
  });

  it("filters by status", async () => {
    const user = await newUser("筛选");
    await newWithdrawal(
      user.id,
      WithdrawalStatus.transferring,
      new Date("2031-03-01T00:00:00.000Z"),
    );
    await newWithdrawal(
      user.id,
      WithdrawalStatus.failed,
      new Date("2031-03-02T00:00:00.000Z"),
    );

    const result = await service.list({ status: "transferring" });
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((r) => r.status === "transferring")).toBe(true);
    expect(result.items.some((r) => r.userId === user.id)).toBe(true);
  });

  it("caps rows by limit and clamps to 100", async () => {
    const user = await newUser("限量");
    for (let i = 0; i < 3; i += 1) {
      await newWithdrawal(
        user.id,
        WithdrawalStatus.failed,
        new Date(`2032-01-0${i + 1}T00:00:00.000Z`),
      );
    }

    expect((await service.list({ limit: 2 })).items).toHaveLength(2);
    expect((await service.list({ limit: 9999 })).items.length).toBeLessThanOrEqual(
      100,
    );
    expect((await service.list({ limit: 0 })).items.length).toBeLessThanOrEqual(
      100,
    );
  });
});
