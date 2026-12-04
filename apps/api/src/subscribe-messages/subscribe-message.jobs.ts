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
      registrationIds: rows.map((row) => row.id),
      now: input.now,
    });
  }

  async enqueueActivityCancelledForIds(
    tx: Prisma.TransactionClient,
    input: { registrationIds: string[]; now: Date },
  ): Promise<void> {
    for (const registrationId of input.registrationIds) {
      await this.upsertKind(tx, {
        registrationId,
        kind: SubscribeMessageKind.ActivityCancelled,
        dueAt: input.now,
      });
    }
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
