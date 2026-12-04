import { NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { WithdrawalErrorCode } from "@activity/shared";
import {
  IdentityProvider,
  LedgerEntryType,
  WithdrawalStatus,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

  it("debits the withdrawal amount, transfers payout and stores fee (ADR-0023)", async () => {
    const user = await newUser(20000);
    const spy = vi.spyOn(transfer, "createBill");

    const item = await service.create(
      user.id,
      { amountCents: 10000, requestId: randomUUID() },
      now,
    );

    expect(item).toMatchObject({
      amountCents: 10000,
      feeCents: 60,
      payoutCents: 9940,
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 9940 }),
    );
    spy.mockRestore();

    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(10000);
    const entry = await prisma.ledgerEntry.findFirstOrThrow({
      where: { refType: "withdrawal", refId: item.id },
    });
    expect(entry.availableDeltaCents).toBe(-10000);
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

  it("rejects create when wechat transfer is disabled, before debiting", async () => {
    const user = await newUser(5000);
    const disabled = {
      enabled: false,
      createBill: async () => {
        throw new Error("should not be called");
      },
      queryByOutBillNo: async () => {
        throw new Error("should not be called");
      },
    };
    const svc = new WithdrawalsService(prisma, disabled, {
      get: () => undefined,
    } as unknown as ConfigService);

    await expect(
      svc.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
    ).rejects.toThrow(WithdrawalErrorCode.Disabled);
    expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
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

  /** 模拟微信对创建请求返回明确的 HTTP 错误；storeBill 为真时微信其实已受理 */
  function rejectingCreatePort(
    status: number,
    { storeBill = false }: { storeBill?: boolean } = {},
  ) {
    const port = new FakeWechatTransfer();
    port.createBill = async () => {
      throw Object.assign(new Error("INVALID_REQUEST: 参数错误"), {
        wechatCode: "INVALID_REQUEST",
        wechatHttpStatus: status,
      });
    };
    if (storeBill) {
      // 微信其实已受理：查单可查到单。单号须唯一（transferBillNo 有唯一约束，
      // FakeWechatTransfer 的单号按实例递增，跨用例会冲突）
      port.queryByOutBillNo = async () => ({
        found: true,
        transferBillNo: `tb-${randomUUID()}`,
        state: "WAIT_USER_CONFIRM",
        failReason: null,
      });
    }
    return port;
  }

  it("fails and refunds at once when WeChat rejects create with 4xx and query finds nothing", async () => {
    const user = await newUser(5000);
    const svc = serviceWith(rejectingCreatePort(400));

    const item = await svc.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe(WithdrawalStatus.failed);
    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(after.failReason).toBe("WECHAT_REJECTED_ON_CREATE");
    expect(after.finishedAt).toEqual(now);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(item.id) })).toBe(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
  });

  it("follows the query result when WeChat reports 4xx but the bill exists", async () => {
    const user = await newUser(5000);
    const svc = serviceWith(rejectingCreatePort(400, { storeBill: true }));

    const item = await svc.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe(WithdrawalStatus.transferring);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(item.id) })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  it("keeps creating when the follow-up query also fails (e.g. IP still not allowed)", async () => {
    const user = await newUser(5000);
    const port = rejectingCreatePort(400);
    port.queryByOutBillNo = async () => {
      throw Object.assign(new Error("INVALID_REQUEST: 此IP地址不允许调用接口"), {
        wechatHttpStatus: 400,
      });
    };

    const item = await serviceWith(port).create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe(WithdrawalStatus.creating);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(item.id) })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  it.each([500, 408])(
    "does not query or fail fast on ambiguous create HTTP %s",
    async (status) => {
      const user = await newUser(5000);
      const port = rejectingCreatePort(status);
      let queried = false;
      port.queryByOutBillNo = async () => {
        queried = true;
        return { found: false };
      };

      const item = await serviceWith(port).create(
        user.id,
        { amountCents: 1000, requestId: randomUUID() },
        now,
      );

      expect(item.status).toBe(WithdrawalStatus.creating);
      expect(queried).toBe(false);
      const account = await prisma.walletAccount.findUniqueOrThrow({
        where: { userId: user.id },
      });
      expect(account.availableCents).toBe(4000);
    },
  );

  async function createWaiting(userBalance = 5000, amountCents = 1000) {
    const user = await newUser(userBalance);
    const created = await service.create(
      user.id,
      { amountCents, requestId: randomUUID() },
      now,
    );
    const row = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    return { user, created, row };
  }

  function refundWhere(id: string) {
    return {
      refType: "withdrawal",
      refId: id,
      type: LedgerEntryType.withdrawal_refund,
    };
  }

  function serviceWith(port: FakeWechatTransfer) {
    return new WithdrawalsService(prisma, port, {
      get: () => undefined,
    } as unknown as ConfigService);
  }

  function brokenCreatePort() {
    const broken = new FakeWechatTransfer();
    broken.createBill = async () => {
      throw new Error("WECHAT_HTTP_500");
    };
    return broken;
  }

  it("refunds exactly once when WeChat reports FAIL", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "FAIL", "银行卡异常");

    await service.syncOne(created.id, now);
    await service.syncOne(created.id, now);

    expect(await prisma.ledgerEntry.findMany({ where: refundWhere(created.id) }))
      .toHaveLength(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.failed);
    expect(after.failReason).toBe("银行卡异常");
    expect(after.wechatState).toBe("FAIL");
    expect(after.transferBillNo).toBe(row.transferBillNo);
    expect(after.finishedAt).toEqual(now);
  });

  it("writes a withdrawal_refund ledger row with the exact delta and idempotency key", async () => {
    const { user, created, row } = await createWaiting(5000, 1234);
    transfer.setState(row.outBillNo, "FAIL", "x");

    await service.syncOne(created.id, now);

    const entry = await prisma.ledgerEntry.findFirstOrThrow({
      where: refundWhere(created.id),
    });
    expect(entry.availableDeltaCents).toBe(1234);
    expect(entry.availableAfterCents).toBe(5000);
    expect(entry.idempotencyKey).toBe(`withdraw:refund:${created.id}`);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
    expect(entry.accountId).toBe(account.id);
  });

  it("refunds only once when finish(failed) is called twice or concurrently", async () => {
    const { user, created } = await createWaiting();

    await service.finish(created.id, "failed", { failReason: "a" }, now);
    await service.finish(created.id, "failed", { failReason: "b" }, now);
    await Promise.all([
      service.finish(created.id, "failed", { failReason: "c" }, now),
      service.finish(created.id, "failed", { failReason: "d" }, now),
    ]);

    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.failReason).toBe("a");
  });

  it("refunds once under concurrent failing syncs", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "FAIL", "boom");

    await Promise.all([
      service.syncOne(created.id, now),
      service.syncOne(created.id, now),
      service.syncByOutBillNo(row.outBillNo, now),
    ]);

    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
  });

  it("treats CANCELLED as failed and refunds", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "CANCELLED");

    await service.syncOne(created.id, now);

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.failed);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
  });

  it("does not refund on SUCCESS and leaves balances untouched", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "SUCCESS");

    await service.syncOne(created.id, now);

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.succeeded);
    expect(after.finishedAt).toEqual(now);
    expect(after.wechatState).toBe("SUCCESS");
    expect(after.transferBillNo).toBe(row.transferBillNo);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
    expect(
      await prisma.ledgerEntry.count({ where: { accountId: account.id } }),
    ).toBe(1);
  });

  it("does not move a succeeded withdrawal to failed (no refund)", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "SUCCESS");
    await service.syncOne(created.id, now);

    transfer.setState(row.outBillNo, "FAIL");
    await service.syncOne(created.id, now);
    await service.finish(created.id, "failed", { failReason: "late" }, now);

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.succeeded);
    expect(after.failReason).toBeNull();
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  it("does not move a failed withdrawal back to transferring or succeeded", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "FAIL", "bad");
    await service.syncOne(created.id, now);

    transfer.setState(row.outBillNo, "SUCCESS");
    await service.syncOne(created.id, now);
    await service.applyWechatState(
      created.id,
      { transferBillNo: "x", state: "WAIT_USER_CONFIRM", failReason: null },
      now,
    );
    await service.applyWechatState(
      created.id,
      { transferBillNo: "x", state: "SUCCESS", failReason: null },
      now,
    );

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.failed);
    expect(after.failReason).toBe("bad");
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
  });

  it("syncByOutBillNo syncs by merchant bill number and ignores unknown numbers", async () => {
    const { user, created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "FAIL", "n");

    await service.syncByOutBillNo("WD-does-not-exist", now);
    await service.syncByOutBillNo(row.outBillNo, now);

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.failed);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
  });

  it.each([
    ["SUCCESS", WithdrawalStatus.succeeded, 4000],
    ["FAIL", WithdrawalStatus.failed, 5000],
  ] as const)(
    "createBill returning %s immediately reaches the terminal state",
    async (state, expectedStatus, expectedBalance) => {
      const immediateBillNo = `immediate-tb-${randomUUID()}`;
      const immediate = new FakeWechatTransfer();
      immediate.createBill = async (input) => {
        immediate.setState(input.outBillNo, "WAIT_USER_CONFIRM");
        return {
          transferBillNo: immediateBillNo,
          state,
          packageInfo: null,
        };
      };
      const svc = serviceWith(immediate);
      const user = await newUser(5000);

      const item = await svc.create(
        user.id,
        { amountCents: 1000, requestId: randomUUID() },
        now,
      );

      expect(item.status).toBe(expectedStatus);
      expect(item.package).toBeNull();
      const row = await prisma.withdrawal.findUniqueOrThrow({
        where: { id: item.id },
      });
      expect(row.status).toBe(expectedStatus);
      expect(row.transferBillNo).toBe(immediateBillNo);
      expect(row.wechatState).toBe(state);
      expect(row.finishedAt).toEqual(now);
      const account = await prisma.walletAccount.findUniqueOrThrow({
        where: { userId: user.id },
      });
      expect(account.availableCents).toBe(expectedBalance);
      expect(await prisma.ledgerEntry.count({ where: refundWhere(item.id) })).toBe(
        state === "FAIL" ? 1 : 0,
      );
    },
  );

  it("fails and refunds a creating row not found after one hour", async () => {
    const user = await newUser(5000);
    const flaky = serviceWith(brokenCreatePort());
    const created = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    const later = new Date(now.getTime() + 61 * 60 * 1000);

    await flaky.syncOne(created.id, later);

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.failed);
    expect(after.failReason).toBe("NOT_FOUND_AFTER_CREATE");
    expect(after.finishedAt).toEqual(later);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(5000);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(1);

    await flaky.syncOne(created.id, later);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(1);
  });

  it("keeps a creating row when not found within the window", async () => {
    const user = await newUser(5000);
    const flaky = serviceWith(brokenCreatePort());
    const created = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    await flaky.syncOne(created.id, new Date(now.getTime() + 60 * 1000));

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.creating);
    expect(after.finishedAt).toBeNull();
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
  });

  it("never fails a transferring row just because query says not found", async () => {
    const { user, created } = await createWaiting();
    const empty = serviceWith(new FakeWechatTransfer());
    const later = new Date(now.getTime() + 5 * 60 * 60 * 1000);

    await empty.syncOne(created.id, later);

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.transferring);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  it("writes createdAt from the injected now on withdrawal and debit ledger", async () => {
    const { created } = await createWaiting();

    const row = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.createdAt).toEqual(now);
    const debit = await prisma.ledgerEntry.findFirstOrThrow({
      where: { refType: "withdrawal", refId: created.id },
    });
    expect(debit.createdAt).toEqual(now);
  });

  it("writes createdAt from the injected now on the refund ledger", async () => {
    const { created, row } = await createWaiting();
    transfer.setState(row.outBillNo, "FAIL", "x");
    const later = new Date(now.getTime() + 10 * 60 * 1000);

    await service.syncOne(created.id, later);

    const refund = await prisma.ledgerEntry.findFirstOrThrow({
      where: refundWhere(created.id),
    });
    expect(refund.createdAt).toEqual(later);
  });

  it("finish restricted to [creating] does not fail a row already moved to transferring", async () => {
    // 模拟：扫描器读到 creating 行 → 并发回调把它推进到 transferring → 扫描器按 NOT_FOUND 调 finish
    const user = await newUser(5000);
    const flaky = serviceWith(brokenCreatePort());
    const created = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    await flaky.applyWechatState(
      created.id,
      {
        transferBillNo: "tb-race",
        state: "WAIT_USER_CONFIRM",
        failReason: null,
      },
      now,
    );

    await flaky.finish(
      created.id,
      "failed",
      { failReason: "NOT_FOUND_AFTER_CREATE" },
      now,
      [WithdrawalStatus.creating],
    );

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.transferring);
    expect(after.failReason).toBeNull();
    expect(after.finishedAt).toBeNull();
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  it("syncOne not-found path never fails a row moved to transferring between read and finish", async () => {
    const user = await newUser(5000);
    const flaky = serviceWith(brokenCreatePort());
    const created = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    // 查单返回 not found 的同时，并发回调把单据推进到 transferring
    const racing = new FakeWechatTransfer();
    racing.queryByOutBillNo = async () => {
      await prisma.withdrawal.update({
        where: { id: created.id },
        data: {
          status: WithdrawalStatus.transferring,
          transferBillNo: "tb-race2",
          wechatState: "PROCESSING",
        },
      });
      return { found: false };
    };
    const svc = serviceWith(racing);

    await svc.syncOne(created.id, new Date(now.getTime() + 61 * 60 * 1000));

    const after = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.status).toBe(WithdrawalStatus.transferring);
    expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  describe("listForUser / getForUser", () => {
    it("lists only own withdrawals ordered by createdAt desc", async () => {
      const user = await newUser(10000);
      const other = await newUser(10000);
      const t1 = new Date("2030-07-01T10:00:00.000Z");
      const t2 = new Date("2030-07-01T11:00:00.000Z");
      const t3 = new Date("2030-07-01T12:00:00.000Z");
      const oldest = await service.create(
        user.id,
        { amountCents: 1000, requestId: randomUUID() },
        t1,
      );
      const newest = await service.create(
        user.id,
        { amountCents: 1200, requestId: randomUUID() },
        t3,
      );
      const middle = await service.create(
        user.id,
        { amountCents: 1100, requestId: randomUUID() },
        t2,
      );
      const foreign = await service.create(
        other.id,
        { amountCents: 1300, requestId: randomUUID() },
        t2,
      );

      const items = await service.listForUser(user.id);

      expect(items.map((i) => i.id)).toEqual([newest.id, middle.id, oldest.id]);
      expect(items.map((i) => i.id)).not.toContain(foreign.id);
      expect(items[0]).toMatchObject({ amountCents: 1200 });
    });

    it("returns an empty list for a user without withdrawals", async () => {
      const user = await newUser(0);
      expect(await service.listForUser(user.id)).toEqual([]);
    });

    it("gets own withdrawal via toItem (with package while waiting confirm)", async () => {
      const user = await newUser(5000);
      const created = await service.create(
        user.id,
        { amountCents: 1000, requestId: randomUUID() },
        now,
      );

      const item = await service.getForUser(user.id, created.id);

      expect(item).toEqual(created);
      expect(item.package).toMatchObject({ appId: "wx8888888888888888" });
    });

    it("throws NotFound for another user's withdrawal id and for unknown id", async () => {
      const owner = await newUser(5000);
      const stranger = await newUser(5000);
      const created = await service.create(
        owner.id,
        { amountCents: 1000, requestId: randomUUID() },
        now,
      );

      const err = await service
        .getForUser(stranger.id, created.id)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NotFoundException);
      expect((err as NotFoundException).message).toBe(WithdrawalErrorCode.NotFound);

      await expect(
        service.getForUser(owner.id, "does-not-exist"),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("cancelConfirm (ADR-0024)", () => {
    it("accepts cancel while waiting for user confirm; balance stays debited until CANCELLED", async () => {
      const { user, created, row } = await createWaiting(5000, 1000);

      const item = await service.cancelConfirm(user.id, created.id, now);

      expect(item).toMatchObject({ status: WithdrawalStatus.transferring, cancelling: true, package: null });
      const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.wechatState).toBe("CANCELING");
      const account = await prisma.walletAccount.findUniqueOrThrow({ where: { userId: user.id } });
      expect(account.availableCents).toBe(4000);
      expect(row.outBillNo).toBe(after.outBillNo);
    });

    it("refunds exactly once after WeChat reports CANCELLED", async () => {
      const { user, created, row } = await createWaiting(5000, 1000);
      await service.cancelConfirm(user.id, created.id, now);
      transfer.setState(row.outBillNo, "CANCELLED", null);

      await service.syncOne(created.id, now);
      await service.syncOne(created.id, now);

      expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(1);
      const account = await prisma.walletAccount.findUniqueOrThrow({ where: { userId: user.id } });
      expect(account.availableCents).toBe(5000);
      const final = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
      expect(final.status).toBe(WithdrawalStatus.failed);
    });

    it("rejects a second cancel while CANCELING without calling WeChat again", async () => {
      const { user, created } = await createWaiting();
      await service.cancelConfirm(user.id, created.id, now);

      await expect(service.cancelConfirm(user.id, created.id, now)).rejects.toThrow(
        WithdrawalErrorCode.CancelNotAllowed,
      );
    });

    it("rejects cancel once WeChat state is no longer WAIT_USER_CONFIRM (e.g. SUCCESS)", async () => {
      const { user, created, row } = await createWaiting();
      transfer.setState(row.outBillNo, "SUCCESS", null);
      await service.syncOne(created.id, now);

      await expect(service.cancelConfirm(user.id, created.id, now)).rejects.toThrow(
        WithdrawalErrorCode.CancelNotAllowed,
      );
    });

    it("keeps balance and reports rejection when WeChat refuses cancel with 4xx", async () => {
      const { user, created } = await createWaiting(5000, 1000);
      const port = new FakeWechatTransfer();
      port.cancelByOutBillNo = async () => {
        throw Object.assign(new Error("PARAM_ERROR"), {
          wechatCode: "PARAM_ERROR",
          wechatHttpStatus: 400,
        });
      };
      const svc = serviceWith(port);
      // 让本地单据可撤销，但撤销请求被微信拒绝
      await prisma.withdrawal.update({
        where: { id: created.id },
        data: { wechatState: "WAIT_USER_CONFIRM" },
      });

      await expect(svc.cancelConfirm(user.id, created.id, now)).rejects.toThrow(
        WithdrawalErrorCode.CancelRejected,
      );
      const account = await prisma.walletAccount.findUniqueOrThrow({ where: { userId: user.id } });
      expect(account.availableCents).toBe(4000);
      expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
    });

    it("leaves status unchanged on ambiguous WeChat error (5xx)", async () => {
      const { user, created } = await createWaiting(5000, 1000);
      const port = new FakeWechatTransfer();
      port.cancelByOutBillNo = async () => {
        throw Object.assign(new Error("SYSTEM_ERROR"), { wechatHttpStatus: 500 });
      };
      const svc = serviceWith(port);

      const item = await svc.cancelConfirm(user.id, created.id, now);

      expect(item.cancelling).toBe(false);
      const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
      expect(after.wechatState).toBe("WAIT_USER_CONFIRM");
      expect(await prisma.ledgerEntry.count({ where: refundWhere(created.id) })).toBe(0);
    });

    it("throws NotFound for another user's withdrawal", async () => {
      const { created } = await createWaiting();
      const stranger = await newUser(0);

      await expect(service.cancelConfirm(stranger.id, created.id, now)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
