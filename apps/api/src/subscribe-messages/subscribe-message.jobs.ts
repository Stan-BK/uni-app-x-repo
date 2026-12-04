import { Injectable } from "@nestjs/common";
import { SubscribeMessageKind } from "@activity/shared";
import {
  Prisma,
  RegistrationStatus,
  SubscribeMessageJobStatus,
  SubscribeMessageKind as PrismaSubscribeKind,
} from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { computeJobDueAt } from "./subscribe-message.schedule";

@Injectable()
export class SubscribeMessageJobs {
  constructor(private readonly prisma: PrismaService) {}

  async enqueueForConfirmed(
    tx: Prisma.TransactionClient,
    input: { registrationId: string; startAt: Date | null; now: Date },
  ): Promise<void> {
    await this.upsertKind(tx, {
      registrationId: input.registrationId,
      kind: SubscribeMessageKind.RegistrationConfirmed,
      dueAt: computeJobDueAt({
        kind: SubscribeMessageKind.RegistrationConfirmed,
        now: input.now,
        startAt: input.startAt,
      }),
    });
    const reminderDue = computeJobDueAt({
      kind: SubscribeMessageKind.ActivityStarting,
      now: input.now,
      startAt: input.startAt,
    });
    if (!reminderDue) {
      return;
    }
    await this.upsertKind(tx, {
      registrationId: input.registrationId,
      kind: SubscribeMessageKind.ActivityStarting,
      dueAt: reminderDue,
    });
  }

  async cancelPendingForRegistration(
    tx: Prisma.TransactionClient,
    registrationId: string,
  ): Promise<void> {
    await tx.subscribeMessageJob.updateMany({
      where: {
        registrationId,
        status: SubscribeMessageJobStatus.pending,
        kind: { not: PrismaSubscribeKind.activity_cancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
  }

  async cancelPendingForActivity(
    tx: Prisma.TransactionClient,
    activityId: string,
  ): Promise<void> {
    await tx.subscribeMessageJob.updateMany({
      where: {
        status: SubscribeMessageJobStatus.pending,
        registration: { activityId },
        kind: { not: PrismaSubscribeKind.activity_cancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
  }

  async cancelPendingForActivityId(activityId: string): Promise<void> {
    await this.prisma.subscribeMessageJob.updateMany({
      where: {
        status: SubscribeMessageJobStatus.pending,
        registration: { activityId },
        kind: { not: PrismaSubscribeKind.activity_cancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
  }

  async enqueueActivityCancelledForConfirmed(
    tx: Prisma.TransactionClient,
    input: { activityId: string; now: Date },
  ): Promise<void> {
    const rows = await tx.registration.findMany({
      where: {
        activityId: input.activityId,
        status: RegistrationStatus.confirmed,
      },
      select: { id: true },
    });
    await this.enqueueActivityCancelledForIds(tx, {
      activityId: input.activityId,
      registrationIds: rows.map((row) => row.id),
      now: input.now,
    });
  }

  /**
   * 关单快照（ADR-0025）：同一 tx 内批量写入，避免 O(N) 串行 upsert 撑破交互式事务超时。
   * 1) 先收回该活动名单外仍 pending 的取消任务（上一轮「退回草稿」遗留、本次已不在 confirmed 的报名），
   *    防止扫描器在 60s 间隔内从未见过 published 时把旧任务串发；ids 为空即收回全部 pending。
   * 2) 再 createMany(skipDuplicates) + updateMany 重置，语义与 upsertKind 的 update 分支一致。
   */
  async enqueueActivityCancelledForIds(
    tx: Prisma.TransactionClient,
    input: { activityId: string; registrationIds: string[]; now: Date },
  ): Promise<void> {
    const { activityId, registrationIds, now } = input;
    await tx.subscribeMessageJob.updateMany({
      where: {
        status: SubscribeMessageJobStatus.pending,
        kind: PrismaSubscribeKind.activity_cancelled,
        registration: { activityId },
        registrationId: { notIn: registrationIds },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
    if (registrationIds.length === 0) {
      return;
    }
    await tx.subscribeMessageJob.createMany({
      data: registrationIds.map((registrationId) => ({
        registrationId,
        kind: PrismaSubscribeKind.activity_cancelled,
        dueAt: now,
        status: SubscribeMessageJobStatus.pending,
      })),
      skipDuplicates: true,
    });
    await tx.subscribeMessageJob.updateMany({
      where: {
        registrationId: { in: registrationIds },
        kind: PrismaSubscribeKind.activity_cancelled,
      },
      data: {
        dueAt: now,
        status: SubscribeMessageJobStatus.pending,
        attemptCount: 0,
        lastError: null,
        sentAt: null,
      },
    });
  }

  private async upsertKind(
    tx: Prisma.TransactionClient,
    input: {
      registrationId: string;
      kind: (typeof SubscribeMessageKind)[keyof typeof SubscribeMessageKind];
      dueAt: Date | null;
    },
  ): Promise<void> {
    if (!input.dueAt) {
      return;
    }
    await tx.subscribeMessageJob.upsert({
      where: {
        registrationId_kind: {
          registrationId: input.registrationId,
          kind: input.kind as PrismaSubscribeKind,
        },
      },
      create: {
        registrationId: input.registrationId,
        kind: input.kind as PrismaSubscribeKind,
        dueAt: input.dueAt,
        status: SubscribeMessageJobStatus.pending,
        attemptCount: 0,
        lastError: null,
        sentAt: null,
      },
      update: {
        dueAt: input.dueAt,
        status: SubscribeMessageJobStatus.pending,
        attemptCount: 0,
        lastError: null,
        sentAt: null,
      },
    });
  }
}
