import { BusinessEvent } from "@activity/shared";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  ActivityCloseTarget,
  ActivityLifecycle,
  FeeType,
  type Activity,
} from "@prisma/client";
import { logBusinessEvent } from "../common/log-business-event";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";
import { isActivityCategory } from "./activity-categories";
import type { UpsertActivityDto } from "./dto/upsert-activity.dto";
import {
  REGISTRATION_CANCEL_HOOK,
  type RegistrationCancelHook,
} from "./registration-cancel.hook";

function truncateToMinute(value: string): Date {
  const date = new Date(value);
  date.setUTCSeconds(0, 0);
  return date;
}

@Injectable()
export class ActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REGISTRATION_CANCEL_HOOK)
    private readonly registrationCancel: RegistrationCancelHook,
    private readonly subscribeMessageJobs: SubscribeMessageJobs,
  ) {}

  private async requireUser(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new ForbiddenException("用户不存在");
    return user;
  }

  private async requireCanPublish(userId: string) {
    const user = await this.requireUser(userId);
    if (!user.canPublish) throw new ForbiddenException("发布权限已关闭");
    return user;
  }

  private async requireOwnedActivity(userId: string, activityId: string) {
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, ownerUserId: userId },
    });
    if (!activity) throw new NotFoundException("Activity not found");
    return { activity };
  }

  private static readonly publishFieldLabels: Record<string, string> = {
    title: "标题",
    coverUrl: "封面",
    category: "分类",
    rules: "活动须知",
    place: "地点",
    startAt: "开始时间",
    endAt: "结束时间",
    capacity: "名额",
  };

  private assertPublishable(a: Activity) {
    const missing: string[] = [];
    if (!a.title?.trim()) missing.push("title");
    if (!a.coverUrl?.trim()) missing.push("coverUrl");
    if (!a.category?.trim()) missing.push("category");
    if (!a.rules?.trim()) missing.push("rules");
    if (!a.place?.trim()) missing.push("place");
    if (!a.startAt) missing.push("startAt");
    if (!a.endAt) missing.push("endAt");
    if (!a.capacity || a.capacity < 1) missing.push("capacity");
    if (missing.length) {
      const labels = missing.map(
        (key) => ActivitiesService.publishFieldLabels[key] ?? key,
      );
      throw new BadRequestException({
        message: `发布失败，请填写：${labels.join("、")}`,
        fields: missing,
      });
    }
    if (!isActivityCategory(a.category.trim())) {
      throw new BadRequestException("分类不在可选列表中");
    }
    if (a.endAt! <= a.startAt!) {
      throw new BadRequestException("结束时间必须晚于开始时间");
    }
    const deadline = a.registrationDeadlineAt ?? a.endAt!;
    if (deadline > a.endAt!) {
      throw new BadRequestException("报名截止时间不能晚于活动结束时间");
    }
    if (a.feeType === FeeType.free && a.feeCents !== 0) {
      throw new BadRequestException("免费活动费用须为 0");
    }
    if (a.feeType === FeeType.paid && a.feeCents <= 0) {
      throw new BadRequestException("收费活动请填写大于 0 的费用（单位：分）");
    }
  }

  private mapDto(dto: UpsertActivityDto) {
    return {
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.coverUrl !== undefined ? { coverUrl: dto.coverUrl.trim() } : {}),
      ...(dto.category !== undefined ? { category: dto.category.trim() } : {}),
      ...(dto.description !== undefined
        ? { description: dto.description }
        : {}),
      ...(dto.rules !== undefined ? { rules: dto.rules } : {}),
      ...(dto.startAt !== undefined
        ? { startAt: truncateToMinute(dto.startAt) }
        : {}),
      ...(dto.endAt !== undefined
        ? { endAt: truncateToMinute(dto.endAt) }
        : {}),
      ...(dto.registrationDeadlineAt !== undefined
        ? {
            registrationDeadlineAt: truncateToMinute(
              dto.registrationDeadlineAt,
            ),
          }
        : {}),
      ...(dto.allowUserCancel !== undefined
        ? { allowUserCancel: dto.allowUserCancel }
        : {}),
      ...(dto.refundable !== undefined ? { refundable: dto.refundable } : {}),
      ...(dto.place !== undefined ? { place: dto.place.trim() } : {}),
      ...(dto.placeLat !== undefined ? { placeLat: dto.placeLat } : {}),
      ...(dto.placeLng !== undefined ? { placeLng: dto.placeLng } : {}),
      ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
      ...(dto.feeType !== undefined ? { feeType: dto.feeType } : {}),
      ...(dto.feeCents !== undefined ? { feeCents: dto.feeCents } : {}),
      ...(dto.feeNote !== undefined ? { feeNote: dto.feeNote } : {}),
    };
  }

  /** 发布时若未设截止，默认等于 endAt */
  private withDefaultDeadline(activity: Activity): Partial<Activity> {
    if (activity.registrationDeadlineAt || !activity.endAt) return {};
    return { registrationDeadlineAt: activity.endAt };
  }

  /** ADR-0005：published 且 now >= endAt 视为已结束（读时计算） */
  private isTimeEnded(
    activity: Pick<Activity, "lifecycle" | "endAt">,
    now = new Date(),
  ): boolean {
    if (activity.lifecycle === ActivityLifecycle.ended) return true;
    if (activity.lifecycle !== ActivityLifecycle.published) return false;
    if (!activity.endAt) return false;
    return now >= activity.endAt;
  }

  private assertNotEnded(activity: Pick<Activity, "lifecycle" | "endAt">) {
    if (this.isTimeEnded(activity)) {
      throw new ConflictException("Cannot modify ended activity");
    }
  }

  async create(userId: string, dto: UpsertActivityDto): Promise<Activity> {
    await this.requireCanPublish(userId);
    if (!dto.title?.trim()) {
      throw new BadRequestException("title is required");
    }
    const data = {
      ownerUserId: userId,
      title: dto.title.trim(),
      ...this.mapDto({ ...dto, title: undefined }),
      lifecycle: ActivityLifecycle.draft,
    };
    const created = await this.prisma.activity.create({ data });
    if (dto.publish) {
      return this.publish(userId, created.id);
    }
    return created;
  }

  async update(
    userId: string,
    id: string,
    dto: UpsertActivityDto,
  ): Promise<Activity> {
    const { activity } = await this.requireOwnedActivity(userId, id);
    if (dto.publish) {
      await this.requireCanPublish(userId);
    }
    if (activity.lifecycle === ActivityLifecycle.closing) {
      throw new ConflictException("Cannot edit closing activity");
    }
    if (activity.lifecycle === ActivityLifecycle.published) {
      throw new ConflictException("Cannot edit published activity");
    }
    if (
      activity.lifecycle === ActivityLifecycle.cancelled ||
      activity.lifecycle === ActivityLifecycle.removed ||
      activity.lifecycle === ActivityLifecycle.ended
    ) {
      throw new ConflictException("Cannot edit activity in terminal state");
    }
    const updated = await this.prisma.activity.update({
      where: { id },
      data: this.mapDto(dto),
    });
    if (dto.publish) {
      return this.publish(userId, id);
    }
    return updated;
  }

  async publish(userId: string, id: string): Promise<Activity> {
    const { activity } = await this.requireOwnedActivity(userId, id);
    await this.requireCanPublish(userId);
    if (activity.lifecycle !== ActivityLifecycle.draft) {
      throw new ConflictException("Only draft can be published");
    }
    const defaults = this.withDefaultDeadline(activity);
    const toPublish = { ...activity, ...defaults };
    this.assertPublishable(toPublish);
    const published = await this.prisma.activity.update({
      where: { id },
      data: {
        ...defaults,
        lifecycle: ActivityLifecycle.published,
        publishedAt: new Date(),
      },
    });
    logBusinessEvent({
      event: BusinessEvent.ActivityPublish,
      actorId: userId,
      targetId: published.id,
    });
    return published;
  }

  async unpublish(userId: string, id: string): Promise<Activity> {
    const { activity } = await this.requireOwnedActivity(userId, id);
    if (activity.lifecycle !== ActivityLifecycle.published) {
      throw new ConflictException("Only published can unpublish to draft");
    }
    this.assertNotEnded(activity);
    await this.enterPublishedClosing(
      id,
      {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      },
      "Only published can unpublish to draft",
    );
    return this.finishClosing(id);
  }

  /**
   * published → closing，并在同一事务里为此刻 confirmed 的报名写入
   * activity_cancelled 任务（ADR-0025）。finishClosing 的重试不得再入队。
   */
  private async enterPublishedClosing(
    id: string,
    data: {
      lifecycle: ActivityLifecycle;
      closeTarget: ActivityCloseTarget;
      cancelReason?: string | null;
    },
    conflictMessage: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const entered = await tx.activity.updateMany({
        where: { id, lifecycle: ActivityLifecycle.published },
        data,
      });
      if (entered.count === 0) {
        throw new ConflictException(conflictMessage);
      }
      await this.subscribeMessageJobs.enqueueActivityCancelledForConfirmed(tx, {
        activityId: id,
        now: new Date(),
      });
    });
  }

  async cancel(
    userId: string,
    id: string,
    reason?: string,
  ): Promise<Activity> {
    const { activity } = await this.requireOwnedActivity(userId, id);
    if (
      activity.lifecycle !== ActivityLifecycle.draft &&
      activity.lifecycle !== ActivityLifecycle.published
    ) {
      throw new ConflictException("Cannot cancel from current state");
    }
    this.assertNotEnded(activity);
    const cancelReason = reason ?? null;

    if (activity.lifecycle === ActivityLifecycle.draft) {
      await this.prisma.$transaction(async (tx) => {
        const done = await tx.activity.updateMany({
          where: { id, lifecycle: ActivityLifecycle.draft },
          data: { lifecycle: ActivityLifecycle.cancelled, cancelReason },
        });
        if (done.count === 0) {
          throw new ConflictException("Cannot cancel from current state");
        }
        await this.subscribeMessageJobs.enqueueActivityCancelledForConfirmed(
          tx,
          { activityId: id, now: new Date() },
        );
      });
      return this.prisma.activity.findUniqueOrThrow({ where: { id } });
    }

    await this.enterPublishedClosing(
      id,
      {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
        cancelReason,
      },
      "Cannot cancel from current state",
    );
    return this.finishClosing(id);
  }

  /**
   * 对 closing 活动执行一轮关单；全部完成则落到 closeTarget。
   * 请求内与扫描器共用（ADR-0019）。非 closing 时原样返回。
   */
  async finishClosing(id: string): Promise<Activity> {
    const activity = await this.prisma.activity.findUniqueOrThrow({
      where: { id },
    });
    if (activity.lifecycle !== ActivityLifecycle.closing) {
      return activity;
    }
    const { complete } = await this.registrationCancel.tryCloseActivity(id);
    if (!complete) {
      return activity;
    }
    const target =
      activity.closeTarget === ActivityCloseTarget.cancelled
        ? ActivityLifecycle.cancelled
        : ActivityLifecycle.draft;
    await this.prisma.activity.updateMany({
      where: { id, lifecycle: ActivityLifecycle.closing },
      data: { lifecycle: target, closeTarget: null },
    });
    return this.prisma.activity.findUniqueOrThrow({ where: { id } });
  }

  async listMine(
    userId: string,
    opts: { lifecycle?: ActivityLifecycle; skip?: number; take?: number },
  ) {
    const where = {
      ownerUserId: userId,
      ...(opts.lifecycle ? { lifecycle: opts.lifecycle } : {}),
    };
    const take = Math.min(opts.take ?? 20, 50);
    const skip = opts.skip ?? 0;
    const [items, total] = await Promise.all([
      this.prisma.activity.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        skip,
        take,
      }),
      this.prisma.activity.count({ where }),
    ]);
    return { items, total, skip, take };
  }

  async getMine(userId: string, id: string): Promise<Activity> {
    const { activity } = await this.requireOwnedActivity(userId, id);
    return activity;
  }
}
