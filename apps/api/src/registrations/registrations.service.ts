import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  BusinessEvent,
  CheckInErrorCode,
  PHONE_PATTERN,
  REAL_NAME_MAX_LENGTH,
  RegistrationErrorCode,
} from "@activity/shared";
import {
  ActivityLifecycle,
  FeeType,
  IdentityProvider,
  PaymentOrderStatus,
  Prisma,
  RegistrationStatus,
  type Activity,
  type Registration,
} from "@prisma/client";
import { logBusinessEvent } from "../common/log-business-event";
import { computeDisplayStatus } from "../public-activities/public-activity.mapper";
import { PAYMENT_HOLD_MS } from "../payments/payment.constants";
import { PaymentsService } from "../payments/payments.service";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";
import {
  toRegistrationDto,
  type CreateRegistrationDto,
} from "./registration.mapper";

export type CreateRegistrationInput = {
  activityId: string;
  name?: string;
  phone: string;
};

export type ListMineQuery = {
  page?: number;
  pageSize?: number;
  status?: string;
  activityId?: string;
  /** 仅 listForOwner 使用："true" | "false" */
  checkedIn?: string;
};

type LockedActivity = Pick<
  Activity,
  | "id"
  | "lifecycle"
  | "feeType"
  | "feeCents"
  | "title"
  | "capacity"
  | "startAt"
  | "endAt"
  | "registrationDeadlineAt"
  | "allowUserCancel"
>;

type PaidPreparePayload = {
  registrationId: string;
  amountCents: number;
  description: string;
  payerOpenId: string;
  dto: CreateRegistrationDto;
};

type CreateTxResult =
  | { kind: "return"; dto: CreateRegistrationDto }
  | { kind: "paid_prepare"; payload: PaidPreparePayload };

function newPaymentOutTradeNo(): string {
  return `PO${randomBytes(12).toString("hex")}`;
}

@Injectable()
export class RegistrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentsService: PaymentsService,
    private readonly subscribeMessageJobs: SubscribeMessageJobs,
  ) {}

  async create(userId: string, input: CreateRegistrationInput) {
    const name = input.name?.trim() ?? "";
    if (name.length > REAL_NAME_MAX_LENGTH) {
      throw new BadRequestException("姓名最长 32 个字符");
    }
    const phone = input.phone?.trim() ?? "";
    if (!PHONE_PATTERN.test(phone)) {
      throw new BadRequestException("手机号格式不正确");
    }
    const { activityId } = input;
    const now = new Date();

    // Light pre-check (ADR-0019): reconcile below runs before the activity
    // lock and would otherwise bypass ACTIVITY_CLOSING. Missing activity is
    // left to the locked path (404).
    const lifecycleRow = await this.prisma.activity.findUnique({
      where: { id: activityId },
      select: { lifecycle: true },
    });
    if (lifecycleRow?.lifecycle === ActivityLifecycle.closing) {
      throw new ConflictException({
        message: "活动正在关闭，暂不可报名",
        code: RegistrationErrorCode.ActivityClosing,
      });
    }

    const confirmedAfterClose =
      await this.reconcileExpiredPendingPayment(userId, activityId, now);
    if (confirmedAfterClose) {
      return confirmedAfterClose;
    }

    const txResult = await this.prisma.$transaction(async (tx) => {
      const activity = await this.lockActivity(tx, activityId);
      if (!activity) {
        throw new NotFoundException("活动不存在");
      }
      this.assertActivityOpenable(activity, now);

      let existing = await tx.registration.findUnique({
        where: { userId_activityId: { userId, activityId } },
      });

      if (existing?.status === RegistrationStatus.confirmed) {
        return {
          kind: "return",
          dto: this.toCreateDto(existing, {
            alreadyRegistered: true,
            pay: null,
            paymentStatus: null,
          }),
        } satisfies CreateTxResult;
      }

      if (existing?.status === RegistrationStatus.pending_payment) {
        const pendingOrder = await tx.paymentOrder.findFirst({
          where: {
            registrationId: existing.id,
            status: PaymentOrderStatus.pending,
          },
        });
        if (pendingOrder && pendingOrder.expireAt > now) {
          if (activity.feeType !== FeeType.paid) {
            throw new ConflictException({
              message: "当前状态不可继续报名",
              code: RegistrationErrorCode.NotCancellable,
            });
          }
          const identity = await tx.userIdentity.findFirst({
            where: { userId, provider: IdentityProvider.weixin },
          });
          if (!identity) {
            throw new BadRequestException("请使用微信登录后再支付");
          }
          return {
            kind: "paid_prepare",
            payload: {
              registrationId: existing.id,
              amountCents: activity.feeCents,
              description: activity.title,
              payerOpenId: identity.openId,
              dto: this.toCreateDto(existing, {
                alreadyRegistered: false,
              }),
            },
          } satisfies CreateTxResult;
        }
        if (pendingOrder && pendingOrder.expireAt <= now) {
          throw new ConflictException({
            message: "支付关单未完成，请稍后重试",
          });
        }
      }

      const occupiedCount = await tx.registration.count({
        where: {
          activityId,
          status: {
            in: [
              RegistrationStatus.confirmed,
              RegistrationStatus.pending_payment,
            ],
          },
        },
      });
      if (occupiedCount >= activity.capacity) {
        throw new ConflictException({
          message: "名额已满",
          code: RegistrationErrorCode.ActivityFull,
        });
      }

      if (activity.feeType === FeeType.free) {
        return {
          kind: "return",
          dto: await this.confirmFreeRegistration(
            tx,
            userId,
            activityId,
            name,
            phone,
            existing,
            activity.startAt,
          ),
        } satisfies CreateTxResult;
      }

      const identity = await tx.userIdentity.findFirst({
        where: { userId, provider: IdentityProvider.weixin },
      });
      if (!identity) {
        throw new BadRequestException("请使用微信登录后再支付");
      }

      let registration: Registration;
      if (existing?.status === RegistrationStatus.cancelled) {
        registration = await tx.registration.update({
          where: { id: existing.id },
          data: {
            status: RegistrationStatus.pending_payment,
            name,
            phone,
            cancelledAt: null,
            // ADR-0017 修订：复用已取消报名行时清掉上一轮签到
            checkedInAt: null,
            checkedInByUserId: null,
          },
        });
      } else {
        registration = await tx.registration.create({
          data: {
            activityId,
            userId,
            name,
            phone,
            status: RegistrationStatus.pending_payment,
          },
        });
        logBusinessEvent({
          event: BusinessEvent.RegistrationCreate,
          actorId: userId,
          targetId: registration.id,
        });
      }

      const expireAt = new Date(now.getTime() + PAYMENT_HOLD_MS);
      await tx.paymentOrder.create({
        data: {
          registrationId: registration.id,
          outTradeNo: newPaymentOutTradeNo(),
          amountCents: activity.feeCents,
          status: PaymentOrderStatus.pending,
          expireAt,
        },
      });

      return {
        kind: "paid_prepare",
        payload: {
          registrationId: registration.id,
          amountCents: activity.feeCents,
          description: activity.title,
          payerOpenId: identity.openId,
          dto: this.toCreateDto(registration, { alreadyRegistered: false }),
        },
      } satisfies CreateTxResult;
    });

    if (txResult.kind === "return") {
      return txResult.dto;
    }

    return this.finishPaidPrepare(txResult.payload);
  }

  async cancel(userId: string, id: string) {
    const row = await this.prisma.registration.findUnique({
      where: { id },
      include: {
        activity: {
          select: {
            id: true,
            lifecycle: true,
            feeType: true,
            capacity: true,
            startAt: true,
            endAt: true,
            registrationDeadlineAt: true,
            allowUserCancel: true,
            refundable: true,
          },
        },
      },
    });
    if (!row) {
      throw new NotFoundException("报名不存在");
    }
    if (row.userId !== userId) {
      throw new ForbiddenException("无权取消该报名");
    }
    if (row.status === RegistrationStatus.cancelled) {
      return toRegistrationDto(row);
    }
    if (this.isEnded(row.activity.endAt)) {
      throw new ConflictException({
        message: "活动已结束，无法取消报名",
        code: RegistrationErrorCode.ActivityEnded,
      });
    }
    if (!row.activity.allowUserCancel) {
      throw new ConflictException({
        message: "该活动不允许取消报名",
        code: RegistrationErrorCode.CancelNotAllowed,
      });
    }
    if (row.status !== RegistrationStatus.confirmed) {
      throw new ConflictException({
        message: "当前状态不可取消",
        code: RegistrationErrorCode.NotCancellable,
      });
    }
    if (row.checkedInAt != null) {
      throw new ConflictException({
        message: "已签到，无法取消报名",
        code: CheckInErrorCode.CancelNotAllowed,
      });
    }

    if (row.activity.lifecycle === ActivityLifecycle.closing) {
      throw new ConflictException({
        message: "活动正在关闭，暂不可取消",
        code: RegistrationErrorCode.NotCancellable,
      });
    }

    if (row.activity.feeType === FeeType.paid) {
      if (row.activity.lifecycle !== ActivityLifecycle.published) {
        throw new ConflictException({
          message: "当前状态不可取消",
          code: RegistrationErrorCode.NotCancellable,
        });
      }
      if (!row.activity.refundable) {
        throw new ConflictException({
          message: "该活动不支持退款",
          code: RegistrationErrorCode.RefundNotAllowed,
        });
      }
      const paidOrder = await this.prisma.paymentOrder.findFirst({
        where: {
          registrationId: id,
          status: PaymentOrderStatus.paid,
        },
      });
      if (!paidOrder) {
        throw new ConflictException({
          message: "当前状态不可取消",
          code: RegistrationErrorCode.NotCancellable,
        });
      }
      await this.paymentsService.refundPaid(paidOrder.id, "user_cancel");
      const refreshed = await this.prisma.registration.findUniqueOrThrow({
        where: { id },
      });
      if (refreshed.status === RegistrationStatus.confirmed) {
        throw new ConflictException({
          message: "退款未完成，请稍后重试",
        });
      }
      return toRegistrationDto(refreshed);
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockActivity(tx, row.activityId);
      const updated = await tx.registration.update({
        where: { id },
        data: {
          status: RegistrationStatus.cancelled,
          cancelledAt: new Date(),
        },
      });
      await this.subscribeMessageJobs.cancelPendingForRegistration(tx, id);
      return toRegistrationDto(updated);
    });
  }

  async syncPayment(userId: string, registrationId: string) {
    const row = await this.prisma.registration.findUnique({
      where: { id: registrationId },
    });
    if (!row) {
      throw new NotFoundException("报名不存在");
    }
    if (row.userId !== userId) {
      throw new ForbiddenException("无权同步该报名支付");
    }

    const synced =
      await this.paymentsService.syncRegistrationPayment(registrationId);
    const refreshed = await this.prisma.registration.findUniqueOrThrow({
      where: { id: registrationId },
    });

    return {
      ...toRegistrationDto(refreshed),
      paymentStatus: synced.paymentStatus,
    };
  }

  async listMine(userId: string, query: ListMineQuery) {
    const now = new Date();
    await this.closeExpiredPendingOrdersForUser(userId, now);

    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));
    const where: Prisma.RegistrationWhereInput = {
      userId,
      ...(query.status
        ? { status: query.status as RegistrationStatus }
        : {}),
      ...(query.activityId ? { activityId: query.activityId } : {}),
    };
    const skip = (page - 1) * pageSize;
    const [rows, total] = await Promise.all([
      this.prisma.registration.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: pageSize,
        include: {
          activity: {
            select: {
              id: true,
              lifecycle: true,
              title: true,
              coverUrl: true,
              startAt: true,
              endAt: true,
              place: true,
              capacity: true,
              allowUserCancel: true,
              registrationDeadlineAt: true,
              refundable: true,
            },
          },
        },
      }),
      this.prisma.registration.count({ where }),
    ]);

    const activityIds = [...new Set(rows.map((row) => row.activity.id))];
    const confirmedByActivity =
      activityIds.length === 0
        ? new Map<string, number>()
        : new Map(
            (
              await this.prisma.registration.groupBy({
                by: ["activityId"],
                where: {
                  activityId: { in: activityIds },
                  status: RegistrationStatus.confirmed,
                },
                _count: { _all: true },
              })
            ).map((g) => [g.activityId, g._count._all]),
          );

    return {
      items: rows.map((row) => ({
        ...toRegistrationDto(row),
        activity: {
          id: row.activity.id,
          lifecycle: row.activity.lifecycle,
          title: row.activity.title,
          coverUrl: row.activity.coverUrl,
          startAt: row.activity.startAt?.toISOString() ?? null,
          endAt: row.activity.endAt?.toISOString() ?? null,
          place: row.activity.place,
          allowUserCancel: row.activity.allowUserCancel,
          refundable: row.activity.refundable,
          registrationDeadlineAt:
            (
              row.activity.registrationDeadlineAt ?? row.activity.endAt
            )?.toISOString() ?? null,
          displayStatus: computeDisplayStatus(
            row.activity.startAt,
            row.activity.endAt,
            confirmedByActivity.get(row.activity.id) ?? 0,
            row.activity.capacity,
            now,
            row.activity.registrationDeadlineAt,
          ),
        },
      })),
      total,
      page,
      pageSize,
    };
  }

  async listForOwner(
    userId: string,
    activityId: string,
    query: ListMineQuery,
  ) {
    const activity = await this.prisma.activity.findUnique({
      where: { id: activityId },
    });
    if (!activity) {
      throw new NotFoundException("活动不存在");
    }
    if (activity.ownerUserId !== userId) {
      throw new ForbiddenException("无权查看该活动报名名单");
    }

    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));
    const checkedInFilter: Prisma.RegistrationWhereInput =
      query.checkedIn === "true"
        ? { checkedInAt: { not: null } }
        : query.checkedIn === "false"
          ? { checkedInAt: null }
          : {};
    const where: Prisma.RegistrationWhereInput = {
      activityId,
      ...(query.status
        ? { status: query.status as RegistrationStatus }
        : {}),
      ...checkedInFilter,
    };
    // 签到计数口径：始终为该活动 confirmed 总体，不随 status / checkedIn 筛选变化
    const confirmedWhere: Prisma.RegistrationWhereInput = {
      activityId,
      status: RegistrationStatus.confirmed,
    };
    const skip = (page - 1) * pageSize;
    const [rows, total, checkedInCount, confirmedTotal] = await Promise.all([
      this.prisma.registration.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: pageSize,
        include: { user: { select: { nickname: true, avatarUrl: true } } },
      }),
      this.prisma.registration.count({ where }),
      this.prisma.registration.count({
        where: { ...confirmedWhere, checkedInAt: { not: null } },
      }),
      this.prisma.registration.count({ where: confirmedWhere }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        name: row.name,
        phone: row.phone,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        cancelledAt: row.cancelledAt?.toISOString() ?? null,
        checkedInAt: row.checkedInAt?.toISOString() ?? null,
        checkedInByUserId: row.checkedInByUserId ?? null,
        nickname: row.user.nickname?.trim() || "用户",
        avatarUrl: row.user.avatarUrl,
      })),
      total,
      page,
      pageSize,
      checkedInCount,
      notCheckedInCount: confirmedTotal - checkedInCount,
    };
  }

  private async closeExpiredPendingOrdersForUser(
    userId: string,
    now: Date,
  ): Promise<void> {
    const expiredOrders = await this.prisma.paymentOrder.findMany({
      where: {
        status: PaymentOrderStatus.pending,
        expireAt: { lte: now },
        registration: { userId },
      },
      select: { id: true },
    });
    for (const order of expiredOrders) {
      await this.paymentsService.closeIfExpired(order.id, now);
    }
  }

  private async reconcileExpiredPendingPayment(
    userId: string,
    activityId: string,
    now: Date,
  ): Promise<CreateRegistrationDto | null> {
    const existing = await this.prisma.registration.findUnique({
      where: { userId_activityId: { userId, activityId } },
    });
    if (existing?.status !== RegistrationStatus.pending_payment) {
      return null;
    }

    const pendingOrder = await this.prisma.paymentOrder.findFirst({
      where: {
        registrationId: existing.id,
        status: PaymentOrderStatus.pending,
      },
    });
    if (!pendingOrder || pendingOrder.expireAt > now) {
      return null;
    }

    await this.paymentsService.closeIfExpired(pendingOrder.id, now);

    const refreshed = await this.prisma.registration.findUnique({
      where: { userId_activityId: { userId, activityId } },
    });
    if (refreshed?.status === RegistrationStatus.confirmed) {
      return this.toCreateDto(refreshed, {
        alreadyRegistered: true,
        pay: null,
        paymentStatus: "paid",
      });
    }
    if (refreshed?.status === RegistrationStatus.pending_payment) {
      const stillPendingOrder = await this.prisma.paymentOrder.findFirst({
        where: {
          registrationId: refreshed.id,
          status: PaymentOrderStatus.pending,
        },
      });
      if (stillPendingOrder && stillPendingOrder.expireAt <= now) {
        throw new ConflictException({
          message: "支付关单未完成，请稍后重试",
        });
      }
    }
    return null;
  }

  private async confirmFreeRegistration(
    tx: Prisma.TransactionClient,
    userId: string,
    activityId: string,
    name: string,
    phone: string,
    existing: Registration | null,
    startAt: Date | null,
  ): Promise<CreateRegistrationDto> {
    if (existing?.status === RegistrationStatus.cancelled) {
      const updated = await tx.registration.update({
        where: { id: existing.id },
        data: {
          status: RegistrationStatus.confirmed,
          name,
          phone,
          cancelledAt: null,
          // ADR-0017 修订：复用已取消报名行时清掉上一轮签到
          checkedInAt: null,
          checkedInByUserId: null,
        },
      });
      await this.subscribeMessageJobs.enqueueForConfirmed(tx, {
        registrationId: updated.id,
        startAt,
        now: new Date(),
      });
      return this.toCreateDto(updated, {
        alreadyRegistered: false,
        pay: null,
        paymentStatus: null,
      });
    }

    const created = await tx.registration.create({
      data: {
        activityId,
        userId,
        name,
        phone,
        status: RegistrationStatus.confirmed,
      },
    });
    logBusinessEvent({
      event: BusinessEvent.RegistrationCreate,
      actorId: userId,
      targetId: created.id,
    });
    await this.subscribeMessageJobs.enqueueForConfirmed(tx, {
      registrationId: created.id,
      startAt,
      now: new Date(),
    });
    return this.toCreateDto(created, {
      alreadyRegistered: false,
      pay: null,
      paymentStatus: null,
    });
  }

  private async finishPaidPrepare(
    payload: PaidPreparePayload,
  ): Promise<CreateRegistrationDto> {
    if (!this.paymentsService.isWechatPayConfigured()) {
      await this.releasePendingPaidRegistration(payload.registrationId);
      throw new ServiceUnavailableException({
        message: "支付未配置",
        code: RegistrationErrorCode.PaymentUnavailable,
      });
    }

    const prepared = await this.paymentsService.prepare(
      payload.registrationId,
      {
        amountCents: payload.amountCents,
        description: payload.description,
        payerOpenId: payload.payerOpenId,
      },
    );

    return {
      ...payload.dto,
      pay: prepared.pay,
      paymentStatus: prepared.status,
    };
  }

  private async releasePendingPaidRegistration(
    registrationId: string,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.paymentOrder.findFirst({
        where: {
          registrationId,
          status: PaymentOrderStatus.pending,
        },
      });
      if (order) {
        await tx.paymentOrder.update({
          where: { id: order.id },
          data: {
            status: PaymentOrderStatus.closed,
            closedAt: now,
          },
        });
      }
      await tx.registration.update({
        where: { id: registrationId },
        data: {
          status: RegistrationStatus.cancelled,
          cancelledAt: now,
        },
      });
    });
  }

  private toCreateDto(
    row: Registration,
    extra: Pick<CreateRegistrationDto, "alreadyRegistered"> &
      Partial<Pick<CreateRegistrationDto, "pay" | "paymentStatus">>,
  ): CreateRegistrationDto {
    return {
      ...toRegistrationDto(row),
      ...extra,
    };
  }

  private async lockActivity(
    tx: Prisma.TransactionClient,
    activityId: string,
  ): Promise<LockedActivity | null> {
    const rows = await tx.$queryRaw<LockedActivity[]>`
      SELECT id, lifecycle, "feeType", "feeCents", title, capacity, "startAt", "endAt",
             "registrationDeadlineAt", "allowUserCancel"
      FROM "Activity"
      WHERE id = ${activityId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private assertActivityOpenable(activity: LockedActivity, now: Date) {
    if (activity.lifecycle === ActivityLifecycle.closing) {
      throw new ConflictException({
        message: "活动正在关闭，暂不可报名",
        code: RegistrationErrorCode.ActivityClosing,
      });
    }
    if (activity.lifecycle !== ActivityLifecycle.published) {
      throw new ConflictException({
        message: "活动当前不可报名",
        code: RegistrationErrorCode.ActivityNotOpenable,
      });
    }
    if (this.isEnded(activity.endAt, now)) {
      throw new ConflictException({
        message: "活动已结束",
        code: RegistrationErrorCode.ActivityEnded,
      });
    }
    const deadline = activity.registrationDeadlineAt ?? activity.endAt;
    if (deadline && now >= new Date(deadline)) {
      throw new ConflictException({
        message: "报名已截止",
        code: RegistrationErrorCode.RegistrationClosed,
      });
    }
  }

  private isEnded(endAt: Date | null | undefined, now = new Date()): boolean {
    if (!endAt) return false;
    return now >= new Date(endAt);
  }
}
