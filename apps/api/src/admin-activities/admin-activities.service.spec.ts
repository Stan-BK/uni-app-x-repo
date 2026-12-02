import { ConflictException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ActivityLifecycle } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { REGISTRATION_CANCEL_HOOK } from "../activities/registration-cancel.hook";
import { PrismaService } from "../prisma/prisma.service";
import { AdminActivitiesService } from "./admin-activities.service";

describe("AdminActivitiesService", () => {
  let service: AdminActivitiesService;
  const prisma = {
    activity: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
    },
    paymentOrder: { findMany: vi.fn() },
    $transaction: vi.fn(),
  };
  const cancelHook = {
    cancelAllForActivity: vi.fn(),
    closeActivity: vi.fn(),
    tryCloseActivity: vi.fn(),
  };

  const auditCreate = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(async (fn) =>
      fn({
        activity: prisma.activity,
        auditLog: { create: auditCreate },
      }),
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminActivitiesService,
        { provide: PrismaService, useValue: prisma },
        { provide: REGISTRATION_CANCEL_HOOK, useValue: cancelHook },
      ],
    }).compile();
    service = moduleRef.get(AdminActivitiesService);
  });

  it("remove sets removed and audits", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.removed,
      removeReason: "违规",
    });

    const result = await service.remove("act-1", "admin-1", {
      reason: "违规",
    });
    expect(cancelHook.closeActivity).toHaveBeenCalledWith("act-1");
    expect(prisma.activity.updateMany).toHaveBeenCalledWith({
      where: { id: "act-1", lifecycle: ActivityLifecycle.published },
      data: { lifecycle: ActivityLifecycle.removed, removeReason: "违规" },
    });
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(result.lifecycle).toBe(ActivityLifecycle.removed);
  });

  it("remove rejects without audit when activity left published concurrently", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.remove("act-1", "admin-1", { reason: "违规" }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(auditCreate).not.toHaveBeenCalled();
    expect(prisma.activity.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("remove rejects non-published", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.draft,
    });
    await expect(
      service.remove("act-1", "admin-1", { reason: "x" }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("list returns null pendingRefundCount when no activity is closing", async () => {
    prisma.activity.findMany.mockResolvedValue([
      { id: "a1", lifecycle: ActivityLifecycle.published },
    ]);

    const rows = await service.list();

    expect(rows).toEqual([
      { id: "a1", lifecycle: ActivityLifecycle.published, pendingRefundCount: null },
    ]);
    expect(prisma.paymentOrder.findMany).not.toHaveBeenCalled();
  });

  it("list counts unfinished orders per closing activity", async () => {
    prisma.activity.findMany.mockResolvedValue([
      { id: "a1", lifecycle: ActivityLifecycle.closing },
      { id: "a2", lifecycle: ActivityLifecycle.closing },
      { id: "a3", lifecycle: ActivityLifecycle.published },
    ]);
    prisma.paymentOrder.findMany.mockResolvedValue([
      { registration: { activityId: "a1" } },
      { registration: { activityId: "a1" } },
    ]);

    const rows = await service.list();

    expect(prisma.paymentOrder.findMany).toHaveBeenCalledWith({
      where: {
        registration: { activityId: { in: ["a1", "a2"] } },
        OR: [
          { status: "pending" },
          {
            status: "paid",
            OR: [
              { refund: null },
              { refund: { status: { not: "succeeded" } } },
            ],
          },
        ],
      },
      select: { registration: { select: { activityId: true } } },
    });
    expect(rows.map((row) => row.pendingRefundCount)).toEqual([2, 0, null]);
  });
});
