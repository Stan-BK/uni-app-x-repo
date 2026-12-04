import { SubscribeMessageKind } from "@activity/shared";
import {
  ActivityLifecycle,
  RegistrationStatus,
  SubscribeMessageJobStatus,
} from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWeixinSubscribe } from "./fake-weixin-subscribe";
import { WeixinSubscribeSendError } from "./subscribe-message.port";
import { SubscribeMessageService } from "./subscribe-message.service";

type JobRow = ReturnType<typeof makeJob>;

function makeJob(
  overrides: {
    id?: string;
    openId?: string | null;
    kind?: string;
    attemptCount?: number;
    registrationStatus?: RegistrationStatus;
    lifecycle?: ActivityLifecycle;
    endAt?: Date | null;
    startAt?: Date | null;
  } = {},
) {
  const openId = overrides.openId === undefined ? "oid-1" : overrides.openId;
  return {
    id: overrides.id ?? "job-1",
    registrationId: "reg-1",
    kind: overrides.kind ?? SubscribeMessageKind.RegistrationConfirmed,
    dueAt: new Date("2030-06-01T11:00:00.000Z"),
    status: SubscribeMessageJobStatus.pending,
    attemptCount: overrides.attemptCount ?? 0,
    lastError: null,
    sentAt: null,
    registration: {
      id: "reg-1",
      status: overrides.registrationStatus ?? RegistrationStatus.confirmed,
      activity: {
        id: "act-1",
        title: "周末羽毛球",
        startAt:
          overrides.startAt === undefined
            ? new Date("2030-06-02T12:00:00.000Z")
            : overrides.startAt,
        endAt: overrides.endAt === undefined ? null : overrides.endAt,
        place: "体育馆",
        lifecycle: overrides.lifecycle ?? ActivityLifecycle.published,
      },
      user: {
        identities:
          openId === null
            ? []
            : [{ provider: "weixin", openId }],
      },
    },
  };
}

describe("SubscribeMessageService", () => {
  const now = new Date("2030-06-01T12:00:00.000Z");
  const prisma = {
    subscribeMessageJob: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const defaultConfigGet = (key: string) => {
    const env: Record<string, string> = {
      WEIXIN_SUBSCRIBE_TMPL_REGISTRATION_CONFIRMED: "tmpl-confirmed",
      WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING: "tmpl-starting",
      WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED: "tmpl-cancelled",
      WEIXIN_SUBSCRIBE_MINIPROGRAM_STATE: "developer",
    };
    return env[key];
  };
  const config = {
    get: vi.fn(defaultConfigGet),
  };
  let weixin: FakeWeixinSubscribe;
  let service: SubscribeMessageService;

  function seed(jobs: JobRow[]) {
    prisma.subscribeMessageJob.findMany.mockResolvedValue(jobs);
  }

  /** 扫描开头有一次批量收回，按 id 过滤出针对单个任务的更新。 */
  function updatesForJob(id: string) {
    return prisma.subscribeMessageJob.updateMany.mock.calls.filter(
      (call) => (call[0] as { where: { id?: string } }).where.id === id,
    );
  }

  /** 读取某个任务唯一一次更新的 data；没有更新或多次更新都会让用例失败。 */
  function lastUpdateData(id = "job-1") {
    const jobCalls = updatesForJob(id);
    expect(jobCalls).toHaveLength(1);
    return (
      jobCalls[0][0] as {
        where: { id: string; status: string };
        data: Record<string, unknown>;
      }
    ).data;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    config.get.mockImplementation(defaultConfigGet);
    prisma.subscribeMessageJob.findMany.mockResolvedValue([]);
    prisma.subscribeMessageJob.updateMany.mockResolvedValue({ count: 1 });
    weixin = new FakeWeixinSubscribe();
    service = new SubscribeMessageService(prisma as never, weixin, config as never);
  });

  it("marks sent on success", async () => {
    seed([makeJob()]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(1);
    expect(weixin.sent[0]).toMatchObject({
      openId: "oid-1",
      templateId: "tmpl-confirmed",
      page: "pages/activity/detail?id=act-1",
      miniprogramState: "developer",
    });
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.sent,
      sentAt: now,
    });
  });

  it("skips 43101 without retry", async () => {
    seed([makeJob()]);
    weixin.nextError = new WeixinSubscribeSendError(43101);
    await service.scan(now);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.skipped,
    });
  });

  it("skips after 3 retryable failures", async () => {
    seed([makeJob({ attemptCount: 2 })]);
    weixin.nextError = new WeixinSubscribeSendError(43108);
    await service.scan(now);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.skipped,
      attemptCount: 3,
    });
  });

  it("keeps pending and increments attemptCount on retryable failure", async () => {
    seed([makeJob({ attemptCount: 0 })]);
    weixin.nextError = new WeixinSubscribeSendError(43108);
    await service.scan(now);
    const data = lastUpdateData();
    expect(data.status).toBeUndefined();
    expect(data).toMatchObject({ attemptCount: 1 });
    expect(String(data.lastError).length).toBeLessThanOrEqual(120);
  });

  it.each([ActivityLifecycle.closing, ActivityLifecycle.draft])(
    "cancels without sending when activity lifecycle is %s",
    async (lifecycle) => {
      seed([makeJob({ lifecycle })]);
      await service.scan(now);
      expect(weixin.sent).toHaveLength(0);
      expect(lastUpdateData()).toMatchObject({
        status: SubscribeMessageJobStatus.cancelled,
      });
    },
  );

  it("cancels activity_starting without sending when activity already started", async () => {
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityStarting,
        startAt: new Date("2030-06-01T11:00:00.000Z"),
        endAt: new Date("2030-06-01T14:00:00.000Z"),
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(0);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.cancelled,
    });
  });

  it("still sends registration_confirmed after activity started", async () => {
    seed([
      makeJob({
        startAt: new Date("2030-06-01T11:00:00.000Z"),
        endAt: new Date("2030-06-01T14:00:00.000Z"),
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(1);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.sent,
    });
  });

  it("cancels when registration not confirmed", async () => {
    seed([makeJob({ registrationStatus: RegistrationStatus.cancelled })]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(0);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.cancelled,
    });
  });

  it("skips when no weixin openId", async () => {
    seed([makeJob({ openId: null })]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(0);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.skipped,
    });
  });

  it("sends only one job per openId per tick", async () => {
    seed([
      makeJob({ id: "job-1" }),
      makeJob({ id: "job-2", kind: SubscribeMessageKind.ActivityStarting }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(1);
    expect(updatesForJob("job-1")).toHaveLength(1);
    expect(updatesForJob("job-2")).toHaveLength(0);
  });

  it("guards updates with status pending and tolerates 0 rows", async () => {
    seed([makeJob()]);
    prisma.subscribeMessageJob.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.scan(now)).resolves.toBeUndefined();
    expect(weixin.sent).toHaveLength(1);
    const arg = prisma.subscribeMessageJob.updateMany.mock.calls
      .map((call) => call[0] as { where: { id?: string; status: string } })
      .find((item) => item.where.id === "job-1");
    expect(arg?.where).toEqual({
      id: "job-1",
      status: SubscribeMessageJobStatus.pending,
    });
  });

  it("cancels due unsent activity_cancelled when the activity is published or ended before sending", async () => {
    seed([]);
    await service.scan(now);
    expect(prisma.subscribeMessageJob.updateMany).toHaveBeenCalledWith({
      where: {
        status: SubscribeMessageJobStatus.pending,
        dueAt: { lte: now },
        kind: SubscribeMessageKind.ActivityCancelled,
        registration: {
          activity: {
            lifecycle: {
              in: [ActivityLifecycle.published, ActivityLifecycle.ended],
            },
          },
        },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
    expect(weixin.sent).toHaveLength(0);
  });

  it("asks only for due jobs, excluding activity_cancelled still in closing", async () => {
    seed([]);
    await service.scan(now);
    expect(prisma.subscribeMessageJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: SubscribeMessageJobStatus.pending,
          dueAt: { lte: now },
          OR: [
            { kind: { not: SubscribeMessageKind.ActivityCancelled } },
            {
              kind: SubscribeMessageKind.ActivityCancelled,
              registration: {
                activity: {
                  lifecycle: {
                    in: [
                      ActivityLifecycle.draft,
                      ActivityLifecycle.cancelled,
                      ActivityLifecycle.removed,
                    ],
                  },
                },
              },
            },
          ],
        },
        take: 50,
      }),
    );
  });

  it("sends activity_cancelled after the activity is draft even if the registration is cancelled", async () => {
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.draft,
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toEqual([
      expect.objectContaining({
        openId: "oid-1",
        templateId: "tmpl-cancelled",
        page: "pages/mine/registrations",
      }),
    ]);
    expect(weixin.sent[0].data.thing1.value).toBe("周末羽毛球");
    expect(weixin.sent[0].data.thing3.value).toBe("体育馆");
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.sent,
      sentAt: now,
    });
  });

  it.each([ActivityLifecycle.cancelled, ActivityLifecycle.removed])(
    "sends activity_cancelled when lifecycle is %s",
    async (lifecycle) => {
      seed([
        makeJob({
          kind: SubscribeMessageKind.ActivityCancelled,
          registrationStatus: RegistrationStatus.cancelled,
          lifecycle,
        }),
      ]);
      await service.scan(now);
      expect(weixin.sent).toHaveLength(1);
      expect(lastUpdateData()).toMatchObject({
        status: SubscribeMessageJobStatus.sent,
      });
    },
  );

  it("leaves a closing activity_cancelled job pending when it is loaded anyway", async () => {
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.closing,
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(0);
    expect(updatesForJob("job-1")).toHaveLength(0);
  });

  it.each([ActivityLifecycle.published, ActivityLifecycle.ended])(
    "cancels activity_cancelled without sending when the loaded activity is %s",
    async (lifecycle) => {
      seed([
        makeJob({
          kind: SubscribeMessageKind.ActivityCancelled,
          registrationStatus: RegistrationStatus.cancelled,
          lifecycle,
        }),
      ]);
      await service.scan(now);
      expect(weixin.sent).toHaveLength(0);
      expect(lastUpdateData()).toMatchObject({
        status: SubscribeMessageJobStatus.cancelled,
      });
    },
  );

  it("skips activity_cancelled when the template id is blank", async () => {
    config.get.mockImplementation((key: string) =>
      key === "WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED"
        ? "  "
        : defaultConfigGet(key),
    );
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.removed,
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(0);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.skipped,
    });
  });

  it.each([40037, 47003])("skips errcode %s without retry", async (errcode) => {
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.removed,
      }),
    ]);
    weixin.nextError = new WeixinSubscribeSendError(errcode);
    await service.scan(now);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.skipped,
    });
  });

  it("holds activity_cancelled until the next tick when this openId already sent", async () => {
    seed([
      makeJob({ id: "job-1" }),
      makeJob({
        id: "job-2",
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.draft,
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(1);
    expect(weixin.sent[0].templateId).toBe("tmpl-confirmed");
    expect(updatesForJob("job-2")).toHaveLength(0);
  });

  it("sends activity_cancelled first and holds a later job of the same openId", async () => {
    seed([
      makeJob({
        id: "job-1",
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.draft,
      }),
      makeJob({ id: "job-2" }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(1);
    expect(weixin.sent[0].templateId).toBe("tmpl-cancelled");
    expect(lastUpdateData("job-1")).toMatchObject({
      status: SubscribeMessageJobStatus.sent,
    });
    expect(updatesForJob("job-2")).toHaveLength(0);
  });
});
