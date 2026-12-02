import { ActivityLifecycle, FeeType } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PaymentsService } from "../payments/payments.service";
import type { PrismaService } from "../prisma/prisma.service";
import { SettlementService } from "./settlement.service";

describe("SettlementService pending rows (mock)", () => {
  function build() {
    const prisma = {
      walletAccount: { findUnique: vi.fn().mockResolvedValue(null) },
      activity: { findMany: vi.fn().mockResolvedValue([]) },
      paymentOrder: { findMany: vi.fn().mockResolvedValue([]) },
      refund: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new SettlementService(
      prisma as unknown as PrismaService,
      {} as PaymentsService,
    );
    return { prisma, service };
  }

  it("excludes closing activities from wallet pending query", async () => {
    const { prisma, service } = build();

    await service.getWallet("owner1");

    expect(prisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ownerUserId: "owner1",
          feeType: FeeType.paid,
          settlement: { is: null },
          lifecycle: { notIn: [ActivityLifecycle.closing] },
        },
      }),
    );
  });

  it("excludes closing activities from pending list query", async () => {
    const { prisma, service } = build();

    await service.listPending("owner1", {});

    expect(prisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          lifecycle: { notIn: [ActivityLifecycle.closing] },
        }),
      }),
    );
  });
});
