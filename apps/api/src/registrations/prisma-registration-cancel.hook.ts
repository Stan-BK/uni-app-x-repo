import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { FeeType, RegistrationStatus } from "@prisma/client";
import {
  type CloseActivityResult,
  type RegistrationCancelHook,
} from "../activities/registration-cancel.hook";
import { PaymentsService } from "../payments/payments.service";
import {
  paidWithoutSucceededRefund,
  unfinishedCloseOrders,
} from "../payments/unfinished-close-orders";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";

const REFUND_INCOMPLETE_MESSAGE = "退款未完成，请稍后重试";

@Injectable()
export class PrismaRegistrationCancelHook implements RegistrationCancelHook {
  private readonly logger = new Logger(PrismaRegistrationCancelHook.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentsService: PaymentsService,
    private readonly subscribeMessageJobs: SubscribeMessageJobs,
  ) {}

  async cancelAllForActivity(activityId: string): Promise<void> {
    await this.prisma.registration.updateMany({
      where: {
        activityId,
        status: RegistrationStatus.confirmed,
        activity: { feeType: FeeType.free },
      },
      data: { status: RegistrationStatus.cancelled, cancelledAt: new Date() },
    });
    await this.subscribeMessageJobs.cancelPendingForActivityId(activityId);
  }

  async tryCloseActivity(activityId: string): Promise<CloseActivityResult> {
    try {
      await this.paymentsService.closeUnpaidForActivity(activityId);
    } catch (error) {
      // 微信查单/关单失败：pending 单保持原状，下方 unfinished 计数会返回 complete:false，下一轮重试
      this.logger.warn(
        `close unpaid orders failed for activity ${activityId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const paidOrders = await this.prisma.paymentOrder.findMany({
      where: paidWithoutSucceededRefund(activityId),
    });
    for (const order of paidOrders) {
      try {
        await this.paymentsService.refundPaid(order.id, "activity_closed");
      } catch (error) {
        // 单笔失败不阻断其余订单；退款单保持 processing/failed，下一轮用同一 outRefundNo 重试
        this.logger.warn(
          `refund failed for order ${order.id} of activity ${activityId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const unfinished = await this.prisma.paymentOrder.count({
      where: unfinishedCloseOrders(activityId),
    });
    if (unfinished > 0) {
      return { complete: false };
    }

    await this.cancelAllForActivity(activityId);
    return { complete: true };
  }

  async closeActivity(activityId: string): Promise<void> {
    const { complete } = await this.tryCloseActivity(activityId);
    if (!complete) {
      throw new ConflictException({ message: REFUND_INCOMPLETE_MESSAGE });
    }
  }
}
