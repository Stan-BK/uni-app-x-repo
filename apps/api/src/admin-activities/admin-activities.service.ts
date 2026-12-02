import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ActivityLifecycle, type Activity } from "@prisma/client";
import {
  REGISTRATION_CANCEL_HOOK,
  type RegistrationCancelHook,
} from "../activities/registration-cancel.hook";
import { unfinishedCloseOrders } from "../payments/unfinished-close-orders";
import { PrismaService } from "../prisma/prisma.service";
import type { RemoveActivityDto } from "./dto/remove-activity.dto";

@Injectable()
export class AdminActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REGISTRATION_CANCEL_HOOK)
    private readonly registrationCancel: RegistrationCancelHook,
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
