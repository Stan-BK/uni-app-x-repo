import { BusinessEvent } from "@activity/shared";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ActivityCloseTarget, ActivityLifecycle, FeeType } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";
import { ActivitiesService } from "./activities.service";
import { REGISTRATION_CANCEL_HOOK } from "./registration-cancel.hook";

describe("ActivitiesService", () => {
  let service: ActivitiesService;
  const prisma = {
    $transaction: vi.fn(),
    user: { findUnique: vi.fn() },
    activity: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
  };
  const cancelHook = {
    cancelAllForActivity: vi.fn(),
    tryCloseActivity: vi.fn(),
    closeActivity: vi.fn(),
  };

  const subscribeMessageJobs = {
    enqueueActivityCancelledForConfirmed: vi.fn(),
  };

  // 独立于外层 prisma 的事务客户端：断言 enqueue 收到的是 tx 而不是 this.prisma。
  const tx = { activity: prisma.activity };

  beforeEach(async () => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(
      async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    );
    subscribeMessageJobs.enqueueActivityCancelledForConfirmed.mockResolvedValue(
      undefined,
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        ActivitiesService,
        { provide: PrismaService, useValue: prisma },
        { provide: REGISTRATION_CANCEL_HOOK, useValue: cancelHook },
        { provide: SubscribeMessageJobs, useValue: subscribeMessageJobs },
      ],
    }).compile();
    service = moduleRef.get(ActivitiesService);
  });

  it("create draft with minimal title", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    const row = {
      id: "act-1",
      ownerUserId: "user-1",
      title: "徒步",
      lifecycle: ActivityLifecycle.draft,
    };
    prisma.activity.create.mockResolvedValue(row);

    const result = await service.create("user-1", { title: "徒步" });
    const createData = prisma.activity.create.mock.calls[0][0].data;
    expect(createData.ownerUserId).toBe("user-1");
    expect(createData).not.toHaveProperty("organizerId");
    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
  });

  it("create throws ForbiddenException when canPublish is false", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: false });

    await expect(
      service.create("user-1", { title: "徒步" }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.activity.create).not.toHaveBeenCalled();
  });

  it("publish rejects when endAt <= startAt", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      title: "徒步",
      coverUrl: "https://example.com/c.jpg",
      category: "徒步",
      rules: "规则",
      place: "公园",
      capacity: 10,
      feeType: FeeType.free,
      feeCents: 0,
      startAt: new Date("2026-11-02T10:00:00Z"),
      endAt: new Date("2026-11-02T09:00:00Z"),
      lifecycle: ActivityLifecycle.draft,
    });

    await expect(service.publish("user-1", "act-1")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  const publishableDraft = {
    id: "act-1",
    ownerUserId: "user-1",
    title: "徒步",
    coverUrl: "https://example.com/c.jpg",
    category: "观赛",
    rules: "规则",
    place: "公园",
    capacity: 10,
    feeType: FeeType.free,
    feeCents: 0,
    startAt: new Date("2026-11-02T10:00:00Z"),
    endAt: new Date("2026-11-02T12:00:00Z"),
    registrationDeadlineAt: null,
    lifecycle: ActivityLifecycle.draft,
  };

  it("publish rejects when registration deadline is after endAt", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.findFirst.mockResolvedValue({
      ...publishableDraft,
      registrationDeadlineAt: new Date("2026-11-02T13:00:00Z"),
    });

    await expect(service.publish("user-1", "act-1")).rejects.toThrow(
      "报名截止时间不能晚于活动结束时间",
    );
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });

  it("publish accepts registration deadline equal to endAt", async () => {
    const deadline = new Date("2026-11-02T12:00:00Z");
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.findFirst.mockResolvedValue({
      ...publishableDraft,
      registrationDeadlineAt: deadline,
    });
    prisma.activity.update.mockResolvedValue({
      ...publishableDraft,
      registrationDeadlineAt: deadline,
      lifecycle: ActivityLifecycle.published,
    });

    await service.publish("user-1", "act-1");

    expect(prisma.activity.update).toHaveBeenCalledWith({
      where: { id: "act-1" },
      data: expect.objectContaining({
        lifecycle: ActivityLifecycle.published,
      }),
    });
    expect(
      prisma.activity.update.mock.calls[0]?.[0].data.registrationDeadlineAt,
    ).toBeUndefined();
  });

  it("publish stores endAt when registration deadline is null", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.findFirst.mockResolvedValue(publishableDraft);
    prisma.activity.update.mockResolvedValue({
      ...publishableDraft,
      registrationDeadlineAt: publishableDraft.endAt,
      lifecycle: ActivityLifecycle.published,
    });

    await service.publish("user-1", "act-1");

    expect(prisma.activity.update).toHaveBeenCalledWith({
      where: { id: "act-1" },
      data: expect.objectContaining({
        registrationDeadlineAt: publishableDraft.endAt,
        lifecycle: ActivityLifecycle.published,
      }),
    });
  });

  it("create stores activity times at the start of the minute", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.create.mockResolvedValue({ id: "act-1" });

    await service.create("user-1", {
      title: "徒步",
      startAt: "2026-12-03T10:30:45.123Z",
      endAt: "2026-12-03T12:15:59.999Z",
      registrationDeadlineAt: "2026-12-03T11:00:30.500Z",
    });

    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        startAt: new Date("2026-12-03T10:30:00.000Z"),
        endAt: new Date("2026-12-03T12:15:00.000Z"),
        registrationDeadlineAt: new Date("2026-12-03T11:00:00.000Z"),
      }),
    });
  });

  it("update stores activity times at the start of the minute", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      lifecycle: ActivityLifecycle.draft,
    });
    prisma.activity.update.mockResolvedValue({ id: "act-1" });

    await service.update("user-1", "act-1", {
      startAt: "2026-12-03T10:30:45.123Z",
      endAt: "2026-12-03T12:15:59.999Z",
      registrationDeadlineAt: "2026-12-03T11:00:30.500Z",
    });

    expect(prisma.activity.update).toHaveBeenCalledWith({
      where: { id: "act-1" },
      data: expect.objectContaining({
        startAt: new Date("2026-12-03T10:30:00.000Z"),
        endAt: new Date("2026-12-03T12:15:00.000Z"),
        registrationDeadlineAt: new Date("2026-12-03T11:00:00.000Z"),
      }),
    });
  });

  it("update leaves activity times unchanged when omitted", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      lifecycle: ActivityLifecycle.draft,
      startAt: new Date("2026-12-03T10:30:45.000Z"),
      endAt: new Date("2026-12-03T12:15:59.000Z"),
      registrationDeadlineAt: new Date("2026-12-03T11:00:30.000Z"),
    });
    prisma.activity.update.mockResolvedValue({ id: "act-1" });

    await service.update("user-1", "act-1", { title: "改标题" });

    const data = prisma.activity.update.mock.calls[0][0].data;
    expect(data.title).toBe("改标题");
    expect(data).not.toHaveProperty("startAt");
    expect(data).not.toHaveProperty("endAt");
    expect(data).not.toHaveProperty("registrationDeadlineAt");
  });

  it("publish rejects when start and end fall in the same minute", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.update.mockResolvedValue({ id: "act-1" });
    prisma.activity.findFirst.mockImplementation(async () => {
      const written = prisma.activity.update.mock.calls.at(-1)?.[0]?.data;
      if (!written) {
        return {
          id: "act-1",
          ownerUserId: "user-1",
          lifecycle: ActivityLifecycle.draft,
        };
      }
      return {
        ...publishableDraft,
        ...written,
        lifecycle: ActivityLifecycle.draft,
      };
    });

    await expect(
      service.update("user-1", "act-1", {
        startAt: "2026-11-02T10:30:10.000Z",
        endAt: "2026-11-02T10:30:50.000Z",
        publish: true,
      }),
    ).rejects.toThrow("结束时间必须晚于开始时间");

    const written = prisma.activity.update.mock.calls[0][0].data;
    expect(written.startAt).toEqual(new Date("2026-11-02T10:30:00.000Z"));
    expect(written.endAt).toEqual(new Date("2026-11-02T10:30:00.000Z"));
  });

  it("publish logs activity.publish", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.findFirst.mockResolvedValue(publishableDraft);
    prisma.activity.update.mockResolvedValue({
      ...publishableDraft,
      lifecycle: ActivityLifecycle.published,
    });
    const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    try {
      await service.publish("user-1", "act-1");
      const payload = JSON.parse(String(spy.mock.calls.at(-1)?.[0]));
      expect(payload.event).toBe(BusinessEvent.ActivityPublish);
      expect(payload.actorId).toBe("user-1");
      expect(payload.targetId).toBe("act-1");
    } finally {
      spy.mockRestore();
    }
  });

  it("update rejects when activity is published", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      lifecycle: ActivityLifecycle.published,
    });

    await expect(
      service.update("user-1", "act-1", { title: "改标题" }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.update("user-1", "act-1", { title: "改标题" }),
    ).rejects.toThrow("Cannot edit published activity");
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });

  it("update with publish throws ForbiddenException when canPublish is false", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: false });
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      lifecycle: ActivityLifecycle.draft,
    });

    await expect(
      service.update("user-1", "act-1", { publish: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });

  const publishedRow = {
    id: "act-1",
    ownerUserId: "user-1",
    lifecycle: ActivityLifecycle.published,
    closeTarget: null,
    endAt: new Date("2030-01-02T12:00:00Z"),
  };

  it("update rejects when activity is closing", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });

    await expect(
      service.update("user-1", "act-1", { title: "改标题" }),
    ).rejects.toThrow("Cannot edit closing activity");
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });

  /** 成功路径：只入队一次，且第 1 个参数必须是事务内的 tx（而非外层 prisma） */
  function expectEnqueuedOnceInTransaction() {
    expect(
      subscribeMessageJobs.enqueueActivityCancelledForConfirmed,
    ).toHaveBeenCalledTimes(1);
    expect(
      subscribeMessageJobs.enqueueActivityCancelledForConfirmed,
    ).toHaveBeenCalledWith(tx, expect.objectContaining({ activityId: "act-1" }));
    expect(
      subscribeMessageJobs.enqueueActivityCancelledForConfirmed.mock.calls[0][0],
    ).toBe(tx);
  }

  function expectNotEnqueued() {
    expect(
      subscribeMessageJobs.enqueueActivityCancelledForConfirmed,
    ).not.toHaveBeenCalled();
  }

  it("unpublish enters closing(draft) then lands on draft when refunds complete", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.draft,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });

    const result = await service.unpublish("user-1", "act-1");

    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.published },
      data: {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      },
    });
    expect(cancelHook.tryCloseActivity).toHaveBeenCalledWith("act-1");
    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.closing },
      data: { lifecycle: ActivityLifecycle.draft, closeTarget: null },
    });
    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
    expectEnqueuedOnceInTransaction();
  });

  it("unpublish stays closing when refunds are incomplete", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: false });

    const result = await service.unpublish("user-1", "act-1");

    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(result.lifecycle).toBe(ActivityLifecycle.closing);
    expect(result.closeTarget).toBe(ActivityCloseTarget.draft);
    expectEnqueuedOnceInTransaction();
  });

  it("unpublish succeeds when canPublish is false but user still owns the activity", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: false });
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.draft,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });

    const result = await service.unpublish("user-1", "act-1");
    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
  });

  it("unpublish rejects when activity is not published", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });

    await expect(service.unpublish("user-1", "act-1")).rejects.toThrow(
      "Only published can unpublish to draft",
    );
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("unpublish rejects with 409 when another request already left published", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    const attempt = service.unpublish("user-1", "act-1");
    await expect(attempt).rejects.toBeInstanceOf(ConflictException);
    await expect(attempt).rejects.toThrow(
      "Only published can unpublish to draft",
    );
    // 条件更新确实发生过（经事务），只是没抢到，因此不入队、不关单
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("unpublish rejects when published activity endAt has passed", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      endAt: new Date("2020-01-02T12:00:00Z"),
    });

    await expect(service.unpublish("user-1", "act-1")).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.unpublish("user-1", "act-1")).rejects.toThrow(
      "Cannot modify ended activity",
    );
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("cancel published enters closing(cancelled) with reason then lands on cancelled", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.cancelled,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });

    const result = await service.cancel("user-1", "act-1", "天气原因");

    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.published },
      data: {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
        cancelReason: "天气原因",
      },
    });
    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.closing },
      data: { lifecycle: ActivityLifecycle.cancelled, closeTarget: null },
    });
    expect(result.lifecycle).toBe(ActivityLifecycle.cancelled);
    expectEnqueuedOnceInTransaction();
  });

  it("cancel published stays closing when refunds are incomplete", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.cancelled,
    });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: false });

    const result = await service.cancel("user-1", "act-1");

    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(result.lifecycle).toBe(ActivityLifecycle.closing);
    expectEnqueuedOnceInTransaction();
  });

  it("cancel draft goes straight to cancelled without closing", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.draft,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.cancelled,
    });

    const result = await service.cancel("user-1", "act-1", "不办了");

    expect(prisma.activity.updateMany).toHaveBeenCalledWith({
      where: { id: "act-1", lifecycle: ActivityLifecycle.draft },
      data: { lifecycle: ActivityLifecycle.cancelled, cancelReason: "不办了" },
    });
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(result.lifecycle).toBe(ActivityLifecycle.cancelled);
    expectEnqueuedOnceInTransaction();
  });

  it("cancel rejects closing activity", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });

    await expect(service.cancel("user-1", "act-1")).rejects.toThrow(
      "Cannot cancel from current state",
    );
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("cancel rejects when published activity endAt has passed", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      endAt: new Date("2020-01-02T12:00:00Z"),
    });

    await expect(service.cancel("user-1", "act-1")).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.cancel("user-1", "act-1")).rejects.toThrow(
      "Cannot modify ended activity",
    );
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("cancel published rejects with 409 when another request already left published", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancel("user-1", "act-1")).rejects.toThrow(
      "Cannot cancel from current state",
    );
    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("cancel draft rejects with 409 and does not enqueue when another request already left draft", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.draft,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancel("user-1", "act-1")).rejects.toThrow(
      "Cannot cancel from current state",
    );
    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expectNotEnqueued();
  });

  it("finishClosing is a no-op when activity is not closing", async () => {
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.draft,
    });

    const result = await service.finishClosing("act-1");

    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expectNotEnqueued();
  });

  it("finishClosing does not enqueue activity_cancelled", async () => {
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.draft,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.finishClosing("act-1");

    // 确认 finishClosing 确实走完了关单落地，而不是提前返回
    expect(cancelHook.tryCloseActivity).toHaveBeenCalledWith("act-1");
    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
    expectNotEnqueued();
  });
});
