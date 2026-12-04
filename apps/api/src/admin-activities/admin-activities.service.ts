import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  ActivityLifecycle,
  RefundReason,
  RefundStatus,
  RegistrationStatus,
  type Activity,
} from "@prisma/client";
import { isActivityTimeEnded } from "../activities/activity-ended";
import {
  REGISTRATION_CANCEL_HOOK,
  type RegistrationCancelHook,
} from "../activities/registration-cancel.hook";
import { unfinishedCloseOrders } from "../payments/unfinished-close-orders";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";
import type { RemoveActivityDto } from "./dto/remove-activity.dto";

@Injectable()
export class AdminActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REGISTRATION_CANCEL_HOOK)
    private readonly registrationCancel: RegistrationCancelHook,
    private readonly subscribeMessageJobs: SubscribeMessageJobs,
  ) {}

  async list(lifecycle?: ActivityLifecycle) {
    const rows = await this.prisma.activity.findMany({
      where: lifecycle ? { lifecycle } : undefined,
      orderBy: { updatedAt: "desc" },
      take: 100,
      include: { owner: { select: { id: true, nickname: true } } },
    });

    const closingIds = rows
      .filter((row) => row.lifecycle === ActivityLifecycle.closing)
      .map((row) => row.id);
    const unfinishedByActivity = new Map<string, number>();
    if (closingIds.length > 0) {
      const orders = await this.prisma.paymentOrder.findMany({
        where: unfinishedCloseOrders({ in: closingIds }),
        select: { registration: { select: { activityId: true } } },
      });
      for (const order of orders) {
        const activityId = order.registration.activityId;
        unfinishedByActivity.set(
          activityId,
          (unfinishedByActivity.get(activityId) ?? 0) + 1,
        );
      }
    }

    return rows.map((row) => ({
      ...row,
      pendingRefundCount:
        row.lifecycle === ActivityLifecycle.closing
          ? (unfinishedByActivity.get(row.id) ?? 0)
          : null,
    }));
  }

  async remove(
    id: string,
    adminId: string,
    dto: RemoveActivityDto,
  ): Promise<Activity> {
    const activity = await this.prisma.activity.findUnique({ where: { id } });
    if (!activity) throw new NotFoundException("Activity not found");
    if (activity.lifecycle !== ActivityLifecycle.published) {
      throw new ConflictException("Only published activities can be removed");
    }
    // 已到 endAt 的活动（读时计算的 ended）：照常下架与审计，但参加完的用户不应收到取消通知（ADR-0025）。
    const notifyRecipients = !isActivityTimeEnded(activity);
    // closeActivity 成功后报名已被取消，须在此之前记下收件人（ADR-0025）：
    // 1) 此刻仍 confirmed 的报名；
    // 2) 已 cancelled 且带有本发布周期内 activity_closed 退款成功记录的报名——
    //    收费活动首次下架时部分退款成功、部分失败（409，活动仍 published），
    //    运营重试时前者已不是 confirmed，不纳入会漏通知。publishedAt 下限用于排除
    //    上一个「退回草稿 → 重新发布」周期里已退款且未重报的旧报名。
    // 已知取舍（ADR-0019 决策 9）：下架是不进 closing 的同步关单，采集快照与落 removed
    // 之间存在毫秒级残余窗口，窗口内的新报名/退报会有误差，不再额外加锁。
    const recipients = notifyRecipients
      ? await this.prisma.registration.findMany({
          where: {
            activityId: id,
            OR: [
              { status: RegistrationStatus.confirmed },
              {
                status: RegistrationStatus.cancelled,
                paymentOrders: {
                  some: {
                    refund: {
                      reason: RefundReason.activity_closed,
                      status: RefundStatus.succeeded,
                      ...(activity.publishedAt
                        ? { createdAt: { gte: activity.publishedAt } }
                        : {}),
                    },
                  },
                },
              },
            ],
          },
          select: { id: true },
        })
      : [];
    await this.registrationCancel.closeActivity(id);

    return this.prisma.$transaction(async (tx) => {
      // Guard against a concurrent closing/draft/cancelled transition (ADR-0019).
      const moved = await tx.activity.updateMany({
        where: { id, lifecycle: ActivityLifecycle.published },
        data: {
          lifecycle: ActivityLifecycle.removed,
          removeReason: dto.reason,
        },
      });
      if (moved.count === 0) {
        throw new ConflictException("Only published activities can be removed");
      }
      if (notifyRecipients) {
        await this.subscribeMessageJobs.enqueueActivityCancelledForIds(tx, {
          activityId: id,
          registrationIds: recipients.map((row) => row.id),
          now: new Date(),
        });
      }
      const updated = await tx.activity.findUniqueOrThrow({ where: { id } });
      await tx.auditLog.create({
        data: {
          actorType: "admin",
          actorId: adminId,
          action: "remove",
          targetType: "activity",
          targetId: id,
          reason: dto.reason,
        },
      });
      return updated;
    });
  }
}
