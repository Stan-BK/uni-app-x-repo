import { ConflictException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  ActivityLifecycle,
  RefundReason,
  RefundStatus,
  RegistrationStatus,
} from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { REGISTRATION_CANCEL_HOOK } from "../activities/registration-cancel.hook";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";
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
    registration: { findMany: vi.fn() },
    $transaction: vi.fn(),
  };
  const cancelHook = {
    cancelAllForActivity: vi.fn(),
    closeActivity: vi.fn(),
    tryCloseActivity: vi.fn(),
  };

  const subscribeMessageJobs = {
    enqueueActivityCancelledForIds: vi.fn(),
  };

  const auditCreate = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    // clearAllMocks 不重置实现；显式复位，避免「close fails」用例的 reject 泄漏到后续用例。
    cancelHook.closeActivity.mockResolvedValue(undefined);
    prisma.registration.findMany.mockResolvedValue([{ id: "reg-1" }]);
    subscribeMessageJobs.enqueueActivityCancelledForIds.mockResolvedValue(undefined);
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
        { provide: SubscribeMessageJobs, useValue: subscribeMessageJobs },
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
    expect(prisma.registration.findMany).toHaveBeenCalledWith({
      where: {
        activityId: "act-1",
        OR: [
          { status: RegistrationStatus.confirmed },
          {
            status: RegistrationStatus.cancelled,
            paymentOrders: {
              some: {
                refund: {
                  reason: RefundReason.activity_closed,
                  status: RefundStatus.succeeded,
                },
              },
            },
          },
        ],
      },
      select: { id: true },
    });
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        activityId: "act-1",
        registrationIds: ["reg-1"],
      }),
    );
    expect(prisma.registration.findMany.mock.invocationCallOrder[0]).toBeLessThan(
      cancelHook.closeActivity.mock.invocationCallOrder[0],
    );
    expect(cancelHook.closeActivity.mock.invocationCallOrder[0]).toBeLessThan(
      subscribeMessageJobs.enqueueActivityCancelledForIds.mock.invocationCallOrder[0],
    );
  });

  it("remove collects registrations already refunded by an earlier failed attempt, scoped to publishedAt", async () => {
    const publishedAt = new Date("2030-05-01T00:00:00.000Z");
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
      publishedAt,
      endAt: new Date(Date.now() + 86_400_000),
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.removed,
    });
    // reg-a：首轮退款成功已 cancelled；reg-b：仍 confirmed（首轮退款失败）
    prisma.registration.findMany.mockResolvedValue([
      { id: "reg-a" },
      { id: "reg-b" },
    ]);

    await service.remove("act-1", "admin-1", { reason: "违规" });

    expect(prisma.registration.findMany).toHaveBeenCalledWith({
      where: {
        activityId: "act-1",
        OR: [
          { status: RegistrationStatus.confirmed },
          {
            status: RegistrationStatus.cancelled,
            paymentOrders: {
              some: {
                refund: {
                  reason: RefundReason.activity_closed,
                  status: RefundStatus.succeeded,
                  createdAt: { gte: publishedAt },
                },
              },
            },
          },
        ],
      },
      select: { id: true },
    });
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        activityId: "act-1",
        registrationIds: ["reg-a", "reg-b"],
      }),
    );
  });

  it("remove of an already ended activity still removes and audits but sends no notification", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
      publishedAt: new Date("2030-01-01T00:00:00.000Z"),
      endAt: new Date(Date.now() - 1000),
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.removed,
    });

    const result = await service.remove("act-1", "admin-1", { reason: "违规" });

    expect(result.lifecycle).toBe(ActivityLifecycle.removed);
    expect(cancelHook.closeActivity).toHaveBeenCalledWith("act-1");
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(prisma.registration.findMany).not.toHaveBeenCalled();
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
  });

  it("remove of a not yet ended activity enqueues", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
      publishedAt: null,
      endAt: new Date(Date.now() + 86_400_000),
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.removed,
    });

    await service.remove("act-1", "admin-1", { reason: "违规" });

    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).toHaveBeenCalledTimes(1);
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
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
  });

  it("does not enqueue activity_cancelled when close fails", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
    });
    cancelHook.closeActivity.mockRejectedValue(
      new ConflictException("退款未完成，请稍后重试"),
    );

    await expect(
      service.remove("act-1", "admin-1", { reason: "违规" }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
  });

  it("does not enqueue activity_cancelled when remove loses the race", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.remove("act-1", "admin-1", { reason: "违规" }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(cancelHook.closeActivity).toHaveBeenCalledWith("act-1");
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
  });

  it("remove rejects non-published", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.draft,
    });
    await expect(
      service.remove("act-1", "admin-1", { reason: "x" }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.registration.findMany).not.toHaveBeenCalled();
    expect(cancelHook.closeActivity).not.toHaveBeenCalled();
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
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
