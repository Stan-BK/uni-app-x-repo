import { Test } from "@nestjs/testing";
import {
  FeeType,
  PaymentOrderStatus,
  RefundStatus,
  RegistrationStatus,
} from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentsService } from "../payments/payments.service";
import { PrismaService } from "../prisma/prisma.service";
import { SubscribeMessageJobs } from "../subscribe-messages/subscribe-message.jobs";
import { PrismaRegistrationCancelHook } from "./prisma-registration-cancel.hook";

describe("PrismaRegistrationCancelHook", () => {
  let hook: PrismaRegistrationCancelHook;
  const paymentsService = {
    closeUnpaidForActivity: vi.fn(),
    refundPaid: vi.fn(),
  };
  const subscribeMessageJobs = {
    cancelPendingForActivityId: vi.fn(),
  };
  const prisma = {
    registration: { updateMany: vi.fn() },
    paymentOrder: { findMany: vi.fn(), count: vi.fn() },
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PrismaRegistrationCancelHook,
        { provide: PrismaService, useValue: prisma },
        { provide: PaymentsService, useValue: paymentsService },
        { provide: SubscribeMessageJobs, useValue: subscribeMessageJobs },
      ],
    }).compile();
    hook = moduleRef.get(PrismaRegistrationCancelHook);
  });

  it("cancels only free confirmed registrations for activity", async () => {
    prisma.registration.updateMany.mockResolvedValue({ count: 2 });

    await hook.cancelAllForActivity("act-1");

    expect(prisma.registration.updateMany).toHaveBeenCalledOnce();
    const [args] = prisma.registration.updateMany.mock.calls[0] as [
      {
        where: { activityId: string; status: RegistrationStatus };
        data: { status: RegistrationStatus; cancelledAt: Date };
      },
    ];
    expect(args.where).toEqual({
      activityId: "act-1",
      status: RegistrationStatus.confirmed,
      activity: { feeType: FeeType.free },
    });
    expect(args.data.status).toBe(RegistrationStatus.cancelled);
    expect(args.data.cancelledAt).toBeInstanceOf(Date);
    expect(subscribeMessageJobs.cancelPendingForActivityId).toHaveBeenCalledWith(
      "act-1",
    );
  });

  it("tryCloseActivity closes unpaid, refunds paid, cancels free confirmed and reports complete", async () => {
    paymentsService.closeUnpaidForActivity.mockResolvedValue(undefined);
    prisma.paymentOrder.findMany.mockResolvedValue([
      { id: "pay-1" },
      { id: "pay-2" },
    ]);
    paymentsService.refundPaid.mockResolvedValue(undefined);
    prisma.paymentOrder.count.mockResolvedValue(0);
    prisma.registration.updateMany.mockResolvedValue({ count: 1 });

    const result = await hook.tryCloseActivity("act-1");

    expect(result).toEqual({ complete: true });
    expect(paymentsService.closeUnpaidForActivity).toHaveBeenCalledWith(
      "act-1",
    );
    expect(prisma.paymentOrder.findMany).toHaveBeenCalledWith({
      where: {
        status: PaymentOrderStatus.paid,
        registration: { activityId: "act-1" },
        OR: [
          { refund: null },
          { refund: { status: { not: RefundStatus.succeeded } } },
        ],
      },
    });
    expect(paymentsService.refundPaid).toHaveBeenCalledTimes(2);
    expect(paymentsService.refundPaid).toHaveBeenCalledWith(
      "pay-1",
      "activity_closed",
    );
    expect(paymentsService.refundPaid).toHaveBeenCalledWith(
      "pay-2",
      "activity_closed",
    );
    expect(prisma.paymentOrder.count).toHaveBeenCalledWith({
      where: {
        registration: { activityId: "act-1" },
        OR: [
          { status: PaymentOrderStatus.pending },
          {
            status: PaymentOrderStatus.paid,
            OR: [
              { refund: null },
              { refund: { status: { not: RefundStatus.succeeded } } },
            ],
          },
        ],
      },
    });
    expect(prisma.registration.updateMany).toHaveBeenCalledWith({
      where: {
        activityId: "act-1",
        status: RegistrationStatus.confirmed,
        activity: { feeType: FeeType.free },
      },
      data: {
        status: RegistrationStatus.cancelled,
        cancelledAt: expect.any(Date),
      },
    });
    expect(subscribeMessageJobs.cancelPendingForActivityId).toHaveBeenCalledWith(
      "act-1",
    );
  });

  it("tryCloseActivity reports incomplete and skips free cancel while orders are unfinished", async () => {
    paymentsService.closeUnpaidForActivity.mockResolvedValue(undefined);
    prisma.paymentOrder.findMany.mockResolvedValue([{ id: "pay-1" }]);
    paymentsService.refundPaid.mockResolvedValue(undefined);
    prisma.paymentOrder.count.mockResolvedValue(1);

    const result = await hook.tryCloseActivity("act-1");

    expect(result).toEqual({ complete: false });
    expect(prisma.registration.updateMany).not.toHaveBeenCalled();
    expect(
      subscribeMessageJobs.cancelPendingForActivityId,
    ).not.toHaveBeenCalled();
  });

  it("tryCloseActivity keeps refunding other orders when one refund throws", async () => {
    paymentsService.closeUnpaidForActivity.mockResolvedValue(undefined);
    prisma.paymentOrder.findMany.mockResolvedValue([
      { id: "pay-1" },
      { id: "pay-2" },
    ]);
    paymentsService.refundPaid
      .mockRejectedValueOnce(new Error("wechat down"))
      .mockResolvedValueOnce(undefined);
    prisma.paymentOrder.count.mockResolvedValue(1);

    const result = await hook.tryCloseActivity("act-1");

    expect(result).toEqual({ complete: false });
    expect(paymentsService.refundPaid).toHaveBeenCalledTimes(2);
    expect(prisma.registration.updateMany).not.toHaveBeenCalled();
  });

  it("tryCloseActivity does not throw when closing unpaid orders fails and still refunds paid ones", async () => {
    paymentsService.closeUnpaidForActivity.mockRejectedValue(
      new Error("wechat query failed"),
    );
    prisma.paymentOrder.findMany.mockResolvedValue([{ id: "pay-1" }]);
    paymentsService.refundPaid.mockResolvedValue(undefined);
    prisma.paymentOrder.count.mockResolvedValue(1);

    const result = await hook.tryCloseActivity("act-1");

    expect(result).toEqual({ complete: false });
    expect(paymentsService.refundPaid).toHaveBeenCalledWith(
      "pay-1",
      "activity_closed",
    );
    expect(prisma.registration.updateMany).not.toHaveBeenCalled();
  });

  it("closeActivity resolves when close is complete", async () => {
    paymentsService.closeUnpaidForActivity.mockResolvedValue(undefined);
    prisma.paymentOrder.findMany.mockResolvedValue([]);
    prisma.paymentOrder.count.mockResolvedValue(0);
    prisma.registration.updateMany.mockResolvedValue({ count: 0 });

    await expect(hook.closeActivity("act-1")).resolves.toBeUndefined();
  });

  it("closeActivity throws when close is incomplete", async () => {
    paymentsService.closeUnpaidForActivity.mockResolvedValue(undefined);
    prisma.paymentOrder.findMany.mockResolvedValue([{ id: "pay-1" }]);
    paymentsService.refundPaid.mockResolvedValue(undefined);
    prisma.paymentOrder.count.mockResolvedValue(1);

    await expect(hook.closeActivity("act-1")).rejects.toMatchObject({
      response: { message: "退款未完成，请稍后重试" },
    });
    expect(prisma.registration.updateMany).not.toHaveBeenCalled();
    expect(
      subscribeMessageJobs.cancelPendingForActivityId,
    ).not.toHaveBeenCalled();
  });
});
