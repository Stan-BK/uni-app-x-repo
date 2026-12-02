import { WithdrawalStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WithdrawalsScanner } from "./withdrawals.scanner";

type FindManyArgs = {
  where: { status: WithdrawalStatus };
  orderBy: { createdAt: "asc" };
  take: number;
};

describe("WithdrawalsScanner", () => {
  const prisma = { withdrawal: { findMany: vi.fn() } };
  const service = { syncOne: vi.fn() };
  let scanner: WithdrawalsScanner;
  const now = new Date("2030-07-01T00:00:00.000Z");

  function rowsByStatus(rows: {
    creating?: string[];
    transferring?: string[];
  }) {
    prisma.withdrawal.findMany.mockImplementation(
      async (args: FindManyArgs) => {
        const ids =
          args.where.status === WithdrawalStatus.creating
            ? (rows.creating ?? [])
            : (rows.transferring ?? []);
        return ids.map((id) => ({ id }));
      },
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    service.syncOne.mockResolvedValue(undefined);
    scanner = new WithdrawalsScanner(prisma as never, service as never);
  });

  it("queries creating and transferring separately, each capped at 50", async () => {
    rowsByStatus({ creating: ["c1"], transferring: ["t1"] });

    await scanner.scan(now);

    const calls = prisma.withdrawal.findMany.mock.calls as [FindManyArgs][];
    expect(calls.map(([args]) => args.where.status)).toEqual([
      WithdrawalStatus.creating,
      WithdrawalStatus.transferring,
    ]);
    for (const [args] of calls) {
      expect(args.take).toBe(50);
      expect(args.orderBy).toEqual({ createdAt: "asc" });
    }
  });

  it("syncs creating rows before transferring rows", async () => {
    rowsByStatus({ creating: ["c1", "c2"], transferring: ["t1"] });

    await scanner.scan(now);

    expect(service.syncOne.mock.calls.map((c) => c[0])).toEqual([
      "c1",
      "c2",
      "t1",
    ]);
    expect(service.syncOne).toHaveBeenCalledWith("c1", now);
  });

  it("a full transferring backlog does not starve creating rows", async () => {
    const backlog = Array.from({ length: 50 }, (_, i) => `t${i}`);
    rowsByStatus({ creating: ["c1"], transferring: backlog });

    await scanner.scan(now);

    const ids = service.syncOne.mock.calls.map((c) => c[0]);
    expect(ids).toContain("c1");
    expect(ids).toHaveLength(51);
  });

  it("continues after one row fails", async () => {
    rowsByStatus({ creating: ["c1", "c2"], transferring: ["t1"] });
    service.syncOne.mockRejectedValueOnce(new Error("boom"));

    await scanner.scan(now);

    expect(service.syncOne).toHaveBeenCalledTimes(3);
  });

  it("still scans transferring rows when the creating query fails", async () => {
    prisma.withdrawal.findMany
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce([{ id: "t1" }]);

    await scanner.scan(now);

    expect(service.syncOne).toHaveBeenCalledTimes(1);
    expect(service.syncOne).toHaveBeenCalledWith("t1", now);
  });

  it("skips a tick while the previous scan is still running", async () => {
    rowsByStatus({ creating: ["c1"] });
    let release!: () => void;
    service.syncOne.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const first = scanner.tick(now);
    await vi.waitFor(() => expect(service.syncOne).toHaveBeenCalledTimes(1));
    await scanner.tick(now);
    // 第一轮卡在 creating 阶段（已查 1 次）；被跳过的第二轮不应再查库
    expect(prisma.withdrawal.findMany).toHaveBeenCalledTimes(1);

    release();
    await first;
    expect(prisma.withdrawal.findMany).toHaveBeenCalledTimes(2);

    await scanner.tick(now);
    expect(prisma.withdrawal.findMany).toHaveBeenCalledTimes(4);
  });

  it("releases the guard even if the scan throws", async () => {
    prisma.withdrawal.findMany.mockRejectedValue(new Error("db down"));

    await scanner.tick(now);
    await scanner.tick(now);

    expect(prisma.withdrawal.findMany).toHaveBeenCalledTimes(4);
  });
});
