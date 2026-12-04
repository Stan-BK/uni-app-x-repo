import { SubscribeMessageKind } from "@activity/shared";
import { RegistrationStatus, SubscribeMessageJobStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubscribeMessageJobs } from "./subscribe-message.jobs";

describe("SubscribeMessageJobs", () => {
  const tx = {
    subscribeMessageJob: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    registration: { findMany: vi.fn() },
  };
  const prismaMock = {
    subscribeMessageJob: {
      updateMany: vi.fn(),
    },
  };
  const jobs = new SubscribeMessageJobs(prismaMock as never);
  const now = new Date("2030-06-01T12:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    tx.subscribeMessageJob.upsert.mockResolvedValue({});
    tx.subscribeMessageJob.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.subscribeMessageJob.updateMany.mockResolvedValue({ count: 1 });
    tx.registration.findMany.mockResolvedValue([]);
  });

  it("enqueues confirmed and starting when startAt exists", async () => {
    await jobs.enqueueForConfirmed(tx as never, {
      registrationId: "r1",
      startAt: new Date("2030-06-02T12:00:00.000Z"),
      now,
    });
    expect(tx.subscribeMessageJob.upsert).toHaveBeenCalledTimes(2);
    const kinds = tx.subscribeMessageJob.upsert.mock.calls.map(
      (call) => (call[0] as { create: { kind: string } }).create.kind,
    );
    expect(kinds).toEqual([
      SubscribeMessageKind.RegistrationConfirmed,
      SubscribeMessageKind.ActivityStarting,
    ]);
  });

  it("skips activity_starting without startAt", async () => {
    await jobs.enqueueForConfirmed(tx as never, {
      registrationId: "r1",
      startAt: null,
      now,
    });
    expect(tx.subscribeMessageJob.upsert).toHaveBeenCalledTimes(1);
    expect(
      (tx.subscribeMessageJob.upsert.mock.calls[0][0] as { create: { kind: string } })
        .create.kind,
    ).toBe(SubscribeMessageKind.RegistrationConfirmed);
  });

  it("cancels pending jobs for a registration", async () => {
    await jobs.cancelPendingForRegistration(tx as never, "r1");
    expect(tx.subscribeMessageJob.updateMany).toHaveBeenCalledWith({
      where: {
        registrationId: "r1",
        status: SubscribeMessageJobStatus.pending,
        kind: { not: SubscribeMessageKind.ActivityCancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
  });

  it("cancels pending jobs for an activity", async () => {
    await jobs.cancelPendingForActivity(tx as never, "act1");
    expect(tx.subscribeMessageJob.updateMany).toHaveBeenCalledWith({
      where: {
        status: SubscribeMessageJobStatus.pending,
        registration: { activityId: "act1" },
        kind: { not: SubscribeMessageKind.ActivityCancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
  });

  it("cancels pending jobs for an activity id without tx", async () => {
    await jobs.cancelPendingForActivityId("act1");
    expect(prismaMock.subscribeMessageJob.updateMany).toHaveBeenCalledWith({
      where: {
        status: SubscribeMessageJobStatus.pending,
        registration: { activityId: "act1" },
        kind: { not: SubscribeMessageKind.ActivityCancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
  });

  it("upserts activity_cancelled only for confirmed registrations", async () => {
    tx.registration.findMany.mockResolvedValue([{ id: "r-confirmed" }]);
    await jobs.enqueueActivityCancelledForConfirmed(tx as never, {
      activityId: "act1",
      now,
    });
    expect(tx.registration.findMany).toHaveBeenCalledWith({
      where: { activityId: "act1", status: RegistrationStatus.confirmed },
      select: { id: true },
    });
    expect(tx.subscribeMessageJob.upsert).toHaveBeenCalledTimes(1);
    const arg = tx.subscribeMessageJob.upsert.mock.calls[0][0] as {
      create: { registrationId: string; kind: string; dueAt: Date; status: string };
      update: { dueAt: Date; status: string; attemptCount: number; lastError: null; sentAt: null };
    };
    expect(arg.create).toMatchObject({
      registrationId: "r-confirmed",
      kind: SubscribeMessageKind.ActivityCancelled,
      dueAt: now,
      status: SubscribeMessageJobStatus.pending,
    });
    expect(arg.update).toEqual({
      dueAt: now,
      status: SubscribeMessageJobStatus.pending,
      attemptCount: 0,
      lastError: null,
      sentAt: null,
    });
  });

  it("does not upsert when nobody is confirmed", async () => {
    tx.registration.findMany.mockResolvedValue([]);
    await jobs.enqueueActivityCancelledForConfirmed(tx as never, {
      activityId: "act1",
      now,
    });
    expect(tx.subscribeMessageJob.upsert).not.toHaveBeenCalled();
  });

  it("upserts activity_cancelled for an already captured id list", async () => {
    await jobs.enqueueActivityCancelledForIds(tx as never, {
      registrationIds: ["r1", "r2"],
      now,
    });
    expect(tx.registration.findMany).not.toHaveBeenCalled();
    expect(tx.subscribeMessageJob.upsert).toHaveBeenCalledTimes(2);
  });
});
