import { ActivityLifecycle } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettlementScanner } from "./settlement.scanner";

describe("SettlementScanner", () => {
  const prisma = { activity: { findMany: vi.fn() } };
  const settlementService = { settleActivity: vi.fn() };
  let scanner: SettlementScanner;

  beforeEach(() => {
    vi.clearAllMocks();
    scanner = new SettlementScanner(
      prisma as never,
      settlementService as never,
    );
  });

  it("excludes draft and closing activities from the scan", async () => {
    prisma.activity.findMany.mockResolvedValue([]);

    await scanner.scan(new Date("2030-07-01T00:00:00.000Z"));

    const [args] = prisma.activity.findMany.mock.calls[0] as [
      { where: { lifecycle: unknown } },
    ];
    expect(args.where.lifecycle).toEqual({
      notIn: [ActivityLifecycle.draft, ActivityLifecycle.closing],
    });
  });
});
