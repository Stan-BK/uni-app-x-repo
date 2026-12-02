# 活动关单中间态（退款中 `closing`）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 所有者「退回草稿 / 取消活动」先进入 `closing`（退款中），已支付订单全部退款成功后才落到 `draft` / `cancelled`；退款进行期间活动对外立即关闭。

**Architecture:** `Activity.lifecycle` 新增 `closing`，`Activity.closeTarget` 记录最终落点。`unpublish` / `cancel` 用条件 `updateMany` 进入 `closing`，在同一请求里调用 `tryCloseActivity` 尽力退一轮，全部完成则立即落最终态，否则返回 `closing`，由 `ActivityClosingScanner`（每分钟）继续。结算、报名、公开详情、小程序与运营后台都识别 `closing`。运营下架（`removed`）仍走同步 `closeActivity`。

**Tech Stack:** NestJS 11 + Prisma 6 + Vitest（`apps/api`）；uni-app Vue3（`apps/mp`）；Vue3 + Element Plus（`apps/admin`）；`packages/shared`。

**依据：** [ADR-0019](../../adr/0019-activity-closing-state.md)（Accepted）、[设计规格](../specs/2026-12-02-activity-closing-state-design.md)。

**约定：** 提交说明以中文为主，类型前缀用英文，涉及决策引用 ADR-0019。命令均在仓库根目录 `/Users/kkk/Repositories/uni-app-x-repo` 执行。依赖数据库的集成测试（`describeDb`）在没有 `DATABASE_URL` 时会被跳过，计划里标出哪些需要本机 DB。

---

## 文件结构

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `packages/shared/src/activity.ts` | 改 | `Closing` 生命周期、`ActivityCloseTarget`、两个 `ACTIVITY_CLOSING` 错误码 |
| `apps/api/prisma/schema.prisma` | 改 | 枚举 `closing`、`ActivityCloseTarget`、`Activity.closeTarget` |
| `apps/api/prisma/migrations/20261202120000_activity_closing_state/migration.sql` | 新 | 迁移 |
| `apps/api/src/payments/unfinished-close-orders.ts` | 新 | 关单未完成订单的 Prisma 条件（hook 与运营后台共用） |
| `apps/api/src/activities/registration-cancel.hook.ts` | 改 | 接口加 `tryCloseActivity`，Noop 实现 |
| `apps/api/src/registrations/prisma-registration-cancel.hook.ts` | 改 | `tryCloseActivity` 实现；`closeActivity` 复用它 |
| `apps/api/src/registrations/prisma-registration-cancel.hook.spec.ts` | 改 | 关单钩子测试 |
| `apps/api/src/activities/activities.service.ts` | 改 | `unpublish` / `cancel` / `finishClosing` / `update` 守卫 |
| `apps/api/src/activities/activities.service.spec.ts` | 改 | 对应测试 |
| `apps/api/src/activities/activity-closing.scanner.ts` | 新 | 每分钟推进 `closing` 活动 |
| `apps/api/src/activities/activity-closing.scanner.spec.ts` | 新 | 扫描器测试 |
| `apps/api/src/activities/activities.module.ts` | 改 | 注册扫描器 |
| `apps/api/src/registrations/registrations.service.ts` | 改 | `ACTIVITY_CLOSING`；`listMine` 返回活动 `lifecycle` |
| `apps/api/src/registrations/registrations.service.spec.ts` | 改 | 对应测试 |
| `apps/api/src/registrations/check-in.service.spec.ts` | 改 | `closing` 不可签到 |
| `apps/api/src/public-activities/public-activities.service.ts` | 改 | `closing` 无正文错误态 |
| `apps/api/src/public-activities/public-activities.service.spec.ts` | 改 | 对应测试 |
| `apps/api/src/settlement/settlement.service.ts` | 改 | 排除 `closing` |
| `apps/api/src/settlement/settlement.scanner.ts` | 改 | 排除 `closing` |
| `apps/api/src/settlement/settlement.scanner.spec.ts` | 新 | 扫描过滤条件测试 |
| `apps/api/src/settlement/settlement.service.spec.ts` | 改 | `closing` 不结算（DB 测试） |
| `apps/api/src/admin-activities/admin-activities.service.ts` | 改 | 列表返回 `pendingRefundCount` |
| `apps/api/src/admin-activities/admin-activities.service.spec.ts` | 改 | 对应测试 |
| `apps/admin/src/api/admin.ts`、`apps/admin/src/views/Activities.vue` | 改 | 「退款中」状态、筛选、进度列 |
| `apps/mp/src/api/activities.ts`、`apps/mp/src/api/registrations.ts` | 改 | 类型 |
| `apps/mp/src/pages/organizer/list.vue`、`detail.vue`、`create.vue` | 改 | 页签归类、标签、提示、文案 |
| `apps/mp/src/pages/mine/registrations.vue` | 改 | 「退款处理中」 |
| `apps/mp/src/pages/activity/detail.vue`、`register/index.vue` | 改 | `ACTIVITY_CLOSING` 文案 |
| `docs/adr/0019-*.md`、`docs/adr/README.md`、`docs/roadmap.md`、规格 | 改 | 收尾：状态改 Implemented、勾选 checklist |

---

### Task 1: shared 枚举与错误码、Prisma 迁移

**Files:**
- Modify: `packages/shared/src/activity.ts`
- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/20261202120000_activity_closing_state/migration.sql`

- [ ] **Step 1: 修改 shared**

在 `packages/shared/src/activity.ts` 把 `ActivityLifecycleStatus` 整段替换为：

```ts
export const ActivityLifecycleStatus = {
  Draft: "draft",
  Published: "published",
  /** 退回草稿 / 取消活动后等待全部退款成功的中间态（ADR-0019） */
  Closing: "closing",
  Cancelled: "cancelled",
  Removed: "removed",
  Ended: "ended",
} as const;
export type ActivityLifecycleStatus =
  (typeof ActivityLifecycleStatus)[keyof typeof ActivityLifecycleStatus];

/** `closing` 退款全部成功后的最终落点 */
export const ActivityCloseTarget = {
  Draft: "draft",
  Cancelled: "cancelled",
} as const;
export type ActivityCloseTarget =
  (typeof ActivityCloseTarget)[keyof typeof ActivityCloseTarget];
```

把 `PublicActivityErrorCode` 整段替换为：

```ts
export const PublicActivityErrorCode = {
  Cancelled: "ACTIVITY_CANCELLED",
  Removed: "ACTIVITY_REMOVED",
  Closing: "ACTIVITY_CLOSING",
} as const;
```

（保留其后的 `export type PublicActivityErrorCode = ...` 不变。）

在 `RegistrationErrorCode` 里 `ActivityNotOpenable: "ACTIVITY_NOT_OPENABLE",` 下面加一行：

```ts
  ActivityClosing: "ACTIVITY_CLOSING",
```

- [ ] **Step 2: 修改 Prisma schema**

在 `apps/api/prisma/schema.prisma` 把 `enum ActivityLifecycle` 替换为：

```prisma
enum ActivityLifecycle {
  draft
  published
  closing
  cancelled
  removed
  ended
}

enum ActivityCloseTarget {
  draft
  cancelled
}
```

在 `model Activity` 中 `lifecycle` 行下面加一行（保持与相邻字段对齐风格即可）：

```prisma
  closeTarget              ActivityCloseTarget?
```

- [ ] **Step 3: 写迁移**

创建 `apps/api/prisma/migrations/20261202120000_activity_closing_state/migration.sql`：

```sql
-- AlterEnum
ALTER TYPE "ActivityLifecycle" ADD VALUE 'closing' BEFORE 'cancelled';

-- CreateEnum
CREATE TYPE "ActivityCloseTarget" AS ENUM ('draft', 'cancelled');

-- AlterTable
ALTER TABLE "Activity" ADD COLUMN "closeTarget" "ActivityCloseTarget";
```

- [ ] **Step 4: 校验并生成客户端**

Run: `pnpm --filter @activity/api exec prisma validate`
Expected: `The schema at prisma/schema.prisma is valid 🚀`

Run: `pnpm --filter @activity/shared build && pnpm --filter @activity/api prisma:generate`
Expected: 两个命令都以 0 退出，generate 输出 `Generated Prisma Client`。

- [ ] **Step 5: 应用迁移（需要本机 DB）**

Run: `pnpm --filter @activity/api exec prisma migrate deploy`
Expected: `Applying migration `20261202120000_activity_closing_state`` 与 `All migrations have been successfully applied.`
没有可用 DB 时跳过，并在最终汇报里说明。

- [ ] **Step 6: 类型检查**

Run: `pnpm --filter @activity/api type-check`
Expected: 无错误（此时只新增了枚举值和可空字段，现有代码仍然通过）。

- [ ] **Step 7: Commit**

```bash
git add packages/shared/src/activity.ts apps/api/prisma/schema.prisma apps/api/prisma/migrations/20261202120000_activity_closing_state
git commit -m "feat(api): 新增活动 closing 生命周期与 closeTarget 字段

退回草稿/取消需等退款全部成功再落终态，见 ADR-0019。"
```

---

### Task 2: 关单钩子 `tryCloseActivity`

**Files:**
- Create: `apps/api/src/payments/unfinished-close-orders.ts`
- Modify: `apps/api/src/activities/registration-cancel.hook.ts`
- Modify: `apps/api/src/registrations/prisma-registration-cancel.hook.ts`
- Test: `apps/api/src/registrations/prisma-registration-cancel.hook.spec.ts`

- [ ] **Step 1: 先写失败的测试**

把 `apps/api/src/registrations/prisma-registration-cancel.hook.spec.ts` 里 `describe` 内的 `prisma` 对象和最后三个 `it`（从 `it("closeActivity closes unpaid, ...` 开始到文件末尾）替换如下。`cancelAllForActivity` 那个测试保持不变。

`prisma` 对象替换为：

```ts
  const prisma = {
    registration: { updateMany: vi.fn() },
    paymentOrder: { findMany: vi.fn(), count: vi.fn() },
  };
```

文件末尾（原 `closeActivity ...` 两个 `it` 与 `});` 收尾）替换为：

```ts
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/prisma-registration-cancel.hook.spec.ts`
Expected: FAIL，`hook.tryCloseActivity is not a function`（`cancelAllForActivity` 那个测试仍然通过）。

- [ ] **Step 3: 新建共用条件文件**

创建 `apps/api/src/payments/unfinished-close-orders.ts`：

```ts
import {
  PaymentOrderStatus,
  RefundStatus,
  type Prisma,
} from "@prisma/client";

export type ActivityIdFilter = string | { in: string[] };

const REFUND_NOT_SUCCEEDED: Prisma.PaymentOrderWhereInput["OR"] = [
  { refund: null },
  { refund: { status: { not: RefundStatus.succeeded } } },
];

/** 已支付，但没有退款单或退款单不是 succeeded */
export function paidWithoutSucceededRefund(
  activityId: ActivityIdFilter,
): Prisma.PaymentOrderWhereInput {
  return {
    status: PaymentOrderStatus.paid,
    registration: { activityId },
    OR: REFUND_NOT_SUCCEEDED,
  };
}

/** 关单未完成：仍有 pending 支付单，或已支付但退款未成功（ADR-0019 决策 5） */
export function unfinishedCloseOrders(
  activityId: ActivityIdFilter,
): Prisma.PaymentOrderWhereInput {
  return {
    registration: { activityId },
    OR: [
      { status: PaymentOrderStatus.pending },
      { status: PaymentOrderStatus.paid, OR: REFUND_NOT_SUCCEEDED },
    ],
  };
}
```

- [ ] **Step 4: 修改钩子接口**

把 `apps/api/src/activities/registration-cancel.hook.ts` 整个文件替换为：

```ts
import { Injectable } from "@nestjs/common";

export const REGISTRATION_CANCEL_HOOK = Symbol("REGISTRATION_CANCEL_HOOK");

export type CloseActivityResult = {
  /** 无 pending 支付单，且已支付订单全部退款成功 */
  complete: boolean;
};

export interface RegistrationCancelHook {
  /** 取消某活动下全部有效免费报名（已确认） */
  cancelAllForActivity(activityId: string): Promise<void>;
  /**
   * 活动关闭一轮：关未支付单、退已支付、全部完成后取消免费已确认报名。
   * 幂等；未完成时返回 `complete: false`，不抛错（ADR-0019）。
   */
  tryCloseActivity(activityId: string): Promise<CloseActivityResult>;
  /** 同步关单：未完成则抛 409。运营下架使用 */
  closeActivity(activityId: string): Promise<void>;
}

@Injectable()
export class NoopRegistrationCancelHook implements RegistrationCancelHook {
  async cancelAllForActivity(_activityId: string): Promise<void> {
    // P0-4 接入真实报名取消
  }

  async tryCloseActivity(_activityId: string): Promise<CloseActivityResult> {
    return { complete: true };
  }

  async closeActivity(_activityId: string): Promise<void> {
    // P0-4 接入真实报名取消
  }
}
```

- [ ] **Step 5: 实现钩子**

把 `apps/api/src/registrations/prisma-registration-cancel.hook.ts` 整个文件替换为：

```ts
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
    await this.paymentsService.closeUnpaidForActivity(activityId);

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
```

- [ ] **Step 6: 运行测试确认通过**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/prisma-registration-cancel.hook.spec.ts`
Expected: PASS（6 个测试）。

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/payments/unfinished-close-orders.ts apps/api/src/activities/registration-cancel.hook.ts apps/api/src/registrations/prisma-registration-cancel.hook.ts apps/api/src/registrations/prisma-registration-cancel.hook.spec.ts
git commit -m "feat(api): 关单钩子新增 tryCloseActivity，退款失败不再中断整轮

关单完成条件补上无 pending 支付单，closeActivity 复用它，运营下架行为不变。见 ADR-0019。"
```

---

### Task 3: `ActivitiesService` 的 unpublish / cancel / finishClosing

**Files:**
- Modify: `apps/api/src/activities/activities.service.ts`
- Test: `apps/api/src/activities/activities.service.spec.ts`

- [ ] **Step 1: 更新测试 mock 与替换 unpublish/cancel 测试**

在 `apps/api/src/activities/activities.service.spec.ts`：

1. 顶部 import 改为：

```ts
import { ActivityCloseTarget, ActivityLifecycle, FeeType } from "@prisma/client";
```

2. 把 `prisma` 的 `activity` 对象和 `cancelHook` 替换为：

```ts
  const prisma = {
    user: { findUnique: vi.fn() },
    activity: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
  };
  const cancelHook = {
    cancelAllForActivity: vi.fn(),
    tryCloseActivity: vi.fn(),
    closeActivity: vi.fn(),
  };
```

3. 删除原来从 `it("unpublish calls cancel hook and sets draft"` 开始到文件末尾（含最后的 `});`）的全部内容，替换为：

```ts
  const publishedRow = {
    id: "act-1",
    ownerUserId: "user-1",
    lifecycle: ActivityLifecycle.published,
    closeTarget: null,
    endAt: new Date("2030-01-02T12:00:00Z"),
  };

  it("update rejects when activity is closing", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });

    await expect(
      service.update("user-1", "act-1", { title: "改标题" }),
    ).rejects.toThrow("Cannot edit closing activity");
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });

  it("unpublish enters closing(draft) then lands on draft when refunds complete", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.draft,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });

    const result = await service.unpublish("user-1", "act-1");

    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.published },
      data: {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      },
    });
    expect(cancelHook.tryCloseActivity).toHaveBeenCalledWith("act-1");
    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.closing },
      data: { lifecycle: ActivityLifecycle.draft, closeTarget: null },
    });
    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
  });

  it("unpublish stays closing when refunds are incomplete", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: false });

    const result = await service.unpublish("user-1", "act-1");

    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(result.lifecycle).toBe(ActivityLifecycle.closing);
    expect(result.closeTarget).toBe(ActivityCloseTarget.draft);
  });

  it("unpublish succeeds when canPublish is false but user still owns the activity", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: false });
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.draft,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });

    const result = await service.unpublish("user-1", "act-1");
    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
  });

  it("unpublish rejects when activity is not published", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });

    await expect(service.unpublish("user-1", "act-1")).rejects.toThrow(
      "Only published can unpublish to draft",
    );
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
  });

  it("unpublish rejects with 409 when another request already left published", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.unpublish("user-1", "act-1")).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
  });

  it("unpublish rejects when published activity endAt has passed", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      endAt: new Date("2020-01-02T12:00:00Z"),
    });

    await expect(service.unpublish("user-1", "act-1")).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.unpublish("user-1", "act-1")).rejects.toThrow(
      "Cannot modify ended activity",
    );
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
  });

  it("cancel published enters closing(cancelled) with reason then lands on cancelled", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
      })
      .mockResolvedValueOnce({
        ...publishedRow,
        lifecycle: ActivityLifecycle.cancelled,
      });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });

    const result = await service.cancel("user-1", "act-1", "天气原因");

    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.published },
      data: {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
        cancelReason: "天气原因",
      },
    });
    expect(prisma.activity.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "act-1", lifecycle: ActivityLifecycle.closing },
      data: { lifecycle: ActivityLifecycle.cancelled, closeTarget: null },
    });
    expect(result.lifecycle).toBe(ActivityLifecycle.cancelled);
  });

  it("cancel published stays closing when refunds are incomplete", async () => {
    prisma.activity.findFirst.mockResolvedValue(publishedRow);
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.cancelled,
    });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: false });

    const result = await service.cancel("user-1", "act-1");

    expect(prisma.activity.updateMany).toHaveBeenCalledTimes(1);
    expect(result.lifecycle).toBe(ActivityLifecycle.closing);
  });

  it("cancel draft goes straight to cancelled without closing", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.draft,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.cancelled,
    });

    const result = await service.cancel("user-1", "act-1", "不办了");

    expect(prisma.activity.updateMany).toHaveBeenCalledWith({
      where: { id: "act-1", lifecycle: ActivityLifecycle.draft },
      data: { lifecycle: ActivityLifecycle.cancelled, cancelReason: "不办了" },
    });
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(result.lifecycle).toBe(ActivityLifecycle.cancelled);
  });

  it("cancel rejects closing activity", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });

    await expect(service.cancel("user-1", "act-1")).rejects.toThrow(
      "Cannot cancel from current state",
    );
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
  });

  it("cancel rejects when published activity endAt has passed", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      ...publishedRow,
      endAt: new Date("2020-01-02T12:00:00Z"),
    });

    await expect(service.cancel("user-1", "act-1")).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.cancel("user-1", "act-1")).rejects.toThrow(
      "Cannot modify ended activity",
    );
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
  });

  it("finishClosing is a no-op when activity is not closing", async () => {
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.draft,
    });

    const result = await service.finishClosing("act-1");

    expect(result.lifecycle).toBe(ActivityLifecycle.draft);
    expect(cancelHook.tryCloseActivity).not.toHaveBeenCalled();
    expect(prisma.activity.updateMany).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/activities/activities.service.spec.ts`
Expected: FAIL（`service.finishClosing is not a function`、`unpublish` 仍调用 `closeActivity` 等）。

- [ ] **Step 3: 修改服务**

在 `apps/api/src/activities/activities.service.ts`：

1. import 行改为：

```ts
import {
  ActivityCloseTarget,
  ActivityLifecycle,
  FeeType,
  type Activity,
} from "@prisma/client";
```

2. 在 `update` 方法里，`if (activity.lifecycle === ActivityLifecycle.published) {` 之前插入：

```ts
    if (activity.lifecycle === ActivityLifecycle.closing) {
      throw new ConflictException("Cannot edit closing activity");
    }
```

3. 把 `unpublish` 与 `cancel` 两个方法整段替换为下面三个方法（`finishClosing` 紧跟其后）：

```ts
  async unpublish(userId: string, id: string): Promise<Activity> {
    const { activity } = await this.requireOwnedActivity(userId, id);
    if (activity.lifecycle !== ActivityLifecycle.published) {
      throw new ConflictException("Only published can unpublish to draft");
    }
    this.assertNotEnded(activity);
    const entered = await this.prisma.activity.updateMany({
      where: { id, lifecycle: ActivityLifecycle.published },
      data: {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      },
    });
    if (entered.count === 0) {
      throw new ConflictException("Only published can unpublish to draft");
    }
    return this.finishClosing(id);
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
      const done = await this.prisma.activity.updateMany({
        where: { id, lifecycle: ActivityLifecycle.draft },
        data: { lifecycle: ActivityLifecycle.cancelled, cancelReason },
      });
      if (done.count === 0) {
        throw new ConflictException("Cannot cancel from current state");
      }
      return this.prisma.activity.findUniqueOrThrow({ where: { id } });
    }

    const entered = await this.prisma.activity.updateMany({
      where: { id, lifecycle: ActivityLifecycle.published },
      data: {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
        cancelReason,
      },
    });
    if (entered.count === 0) {
      throw new ConflictException("Cannot cancel from current state");
    }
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
```

注意：`closeTarget` 为空的异常 `closing` 行落到 `draft`，这是兜底，正常情况下不会出现。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @activity/api exec vitest run src/activities/activities.service.spec.ts`
Expected: PASS（含原有的 create / publish / update 测试）。

- [ ] **Step 5: 类型检查**

Run: `pnpm --filter @activity/api type-check`
Expected: 无错误。

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/activities/activities.service.ts apps/api/src/activities/activities.service.spec.ts
git commit -m "feat(api): 退回草稿与取消活动先进入 closing，退款完成后再落终态

条件 updateMany 保证并发只有一个请求进入 closing；closing 期间禁止编辑。见 ADR-0019。"
```

---

### Task 4: `ActivityClosingScanner`

**Files:**
- Create: `apps/api/src/activities/activity-closing.scanner.ts`
- Test: `apps/api/src/activities/activity-closing.scanner.spec.ts`
- Modify: `apps/api/src/activities/activities.module.ts`

- [ ] **Step 1: 先写失败的测试**

创建 `apps/api/src/activities/activity-closing.scanner.spec.ts`：

```ts
import { ActivityLifecycle } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityClosingScanner } from "./activity-closing.scanner";

describe("ActivityClosingScanner", () => {
  const prisma = { activity: { findMany: vi.fn() } };
  const activitiesService = { finishClosing: vi.fn() };
  let scanner: ActivityClosingScanner;

  beforeEach(() => {
    vi.clearAllMocks();
    scanner = new ActivityClosingScanner(
      prisma as never,
      activitiesService as never,
    );
  });

  it("finishes every closing activity", async () => {
    prisma.activity.findMany.mockResolvedValue([{ id: "a1" }, { id: "a2" }]);
    activitiesService.finishClosing.mockResolvedValue({});

    await scanner.scan();

    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: { lifecycle: ActivityLifecycle.closing },
      select: { id: true },
    });
    expect(activitiesService.finishClosing).toHaveBeenCalledWith("a1");
    expect(activitiesService.finishClosing).toHaveBeenCalledWith("a2");
  });

  it("continues with the remaining activities when one throws", async () => {
    prisma.activity.findMany.mockResolvedValue([{ id: "a1" }, { id: "a2" }]);
    activitiesService.finishClosing
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({});

    await expect(scanner.scan()).resolves.toBeUndefined();

    expect(activitiesService.finishClosing).toHaveBeenCalledTimes(2);
  });

  it("skips a scan while the previous one is still running", async () => {
    prisma.activity.findMany.mockResolvedValue([{ id: "a1" }]);
    let release: () => void = () => undefined;
    activitiesService.finishClosing.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    const first = scanner.scan();
    await scanner.scan();
    release();
    await first;

    expect(prisma.activity.findMany).toHaveBeenCalledTimes(1);
    expect(activitiesService.finishClosing).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/activities/activity-closing.scanner.spec.ts`
Expected: FAIL，找不到模块 `./activity-closing.scanner`。

- [ ] **Step 3: 实现扫描器**

创建 `apps/api/src/activities/activity-closing.scanner.ts`：

```ts
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ActivityLifecycle } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { ActivitiesService } from "./activities.service";

const SCAN_INTERVAL_MS = 60_000;

/** 每分钟推进 closing 活动：重试退款，全部成功后落到 closeTarget（ADR-0019） */
@Injectable()
export class ActivityClosingScanner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivityClosingScanner.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activitiesService: ActivitiesService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === "test" || process.env.VITEST) {
      return;
    }
    this.timer = setInterval(() => {
      void this.scan().catch((error: unknown) => {
        this.logger.error("activity closing scan tick failed", error);
      });
    }, SCAN_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async scan(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const activities = await this.prisma.activity.findMany({
        where: { lifecycle: ActivityLifecycle.closing },
        select: { id: true },
      });
      for (const activity of activities) {
        try {
          await this.activitiesService.finishClosing(activity.id);
        } catch (error) {
          this.logger.warn(
            `finish closing failed for activity ${activity.id}`,
            error,
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
```

- [ ] **Step 4: 注册到模块**

在 `apps/api/src/activities/activities.module.ts`：

import 区加一行：

```ts
import { ActivityClosingScanner } from "./activity-closing.scanner";
```

`providers` 数组里 `ActivitiesService,` 后面加 `ActivityClosingScanner,`：

```ts
  providers: [
    ActivitiesService,
    ActivityClosingScanner,
    CanPublishGuard,
```

- [ ] **Step 5: 运行测试与类型检查**

Run: `pnpm --filter @activity/api exec vitest run src/activities/activity-closing.scanner.spec.ts && pnpm --filter @activity/api type-check`
Expected: 3 个测试 PASS，类型检查无错误。

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/activities/activity-closing.scanner.ts apps/api/src/activities/activity-closing.scanner.spec.ts apps/api/src/activities/activities.module.ts
git commit -m "feat(api): 新增 closing 活动扫描器，每分钟重试退款并落终态

与结算扫描同风格，进程内定时，不引入 Redis/MQ。见 ADR-0019。"
```

---

### Task 5: `closing` 期间的拦截（报名、公开详情、签到、结算）

**Files:**
- Modify: `apps/api/src/registrations/registrations.service.ts`
- Modify: `apps/api/src/registrations/registrations.service.spec.ts`
- Modify: `apps/api/src/registrations/check-in.service.spec.ts`
- Modify: `apps/api/src/public-activities/public-activities.service.ts`
- Modify: `apps/api/src/public-activities/public-activities.service.spec.ts`
- Modify: `apps/api/src/settlement/settlement.service.ts`
- Modify: `apps/api/src/settlement/settlement.scanner.ts`
- Create: `apps/api/src/settlement/settlement.scanner.spec.ts`
- Modify: `apps/api/src/settlement/settlement.service.spec.ts`

- [ ] **Step 1: 先写失败的测试**

**(a)** `registrations.service.spec.ts`：在 `it("create rejects when full", ...` 之前插入：

```ts
  it("create rejects with ACTIVITY_CLOSING when activity is closing", async () => {
    tx.$queryRaw.mockResolvedValue([
      { ...publishedFree, lifecycle: ActivityLifecycle.closing },
    ]);
    await expect(
      service.create("u1", {
        activityId: "act1",
        name: "张三",
        phone: "13800138000",
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: RegistrationErrorCode.ActivityClosing,
      }),
    });
  });
```

在 `listMine returns paginated items with activity summary` 测试里：mock 的 `activity` 对象在 `capacity: 10,` 后加 `lifecycle: ActivityLifecycle.closing,`；期望里的 `activity: expect.objectContaining({` 中 `displayStatus: "open",` 后加 `lifecycle: "closing",`。

**(b)** `check-in.service.spec.ts`：在 `it.each([` 的数组里，`"活动未发布"` 那一项后面追加：

```ts
      [
        "活动退款中",
        {
          activity: {
            ...regRow().activity,
            lifecycle: ActivityLifecycle.closing,
          },
        },
      ],
```

**(c)** `public-activities.service.spec.ts`：在 `it("get throws removed with code", ...` 之后插入：

```ts
  it("get throws closing with code", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "a1",
      lifecycle: ActivityLifecycle.closing,
      owner: { nickname: "x" },
    });
    try {
      await service.getById("a1");
      expect.fail("should throw");
    } catch (e) {
      expect(e).toBeInstanceOf(NotFoundException);
      const body = (e as NotFoundException).getResponse() as { code?: string };
      expect(body.code).toBe("ACTIVITY_CLOSING");
    }
  });
```

**(d)** 创建 `apps/api/src/settlement/settlement.scanner.spec.ts`：

```ts
import { ActivityLifecycle } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettlementScanner } from "./settlement.scanner";

describe("SettlementScanner", () => {
  const prisma = { activity: { findMany: vi.fn() } };
  const settlementService = { settleActivity: vi.fn() };
  let scanner: SettlementScanner;

  beforeEach(() => {
    vi.clearAllMocks();
    scanner = new SettlementScanner(
      prisma as never,
      settlementService as never,
    );
  });

  it("excludes draft and closing activities from the scan", async () => {
    prisma.activity.findMany.mockResolvedValue([]);

    await scanner.scan(new Date("2030-07-01T00:00:00.000Z"));

    const [args] = prisma.activity.findMany.mock.calls[0] as [
      { where: { lifecycle: unknown } },
    ];
    expect(args.where.lifecycle).toEqual({
      notIn: [ActivityLifecycle.draft, ActivityLifecycle.closing],
    });
  });
});
```

**(e)** `settlement.service.spec.ts`（需要本机 DB，无 `DATABASE_URL` 时被跳过）：在 `it("does not settle draft activities even when endAt has passed", ...` 之后插入：

```ts
  it("does not settle closing activities even when endAt has passed", async () => {
    const owner = await createOwner();
    const guest = await createParticipant();
    const activity = await createPaidActivity(owner.id, {
      lifecycle: ActivityLifecycle.closing,
    });
    await createPaidOrder(activity.id, guest.id, 500);

    const result = await settlementService.settleActivity(activity.id, now);
    expect(result.settled).toBe(false);
    expect(
      await prisma.activitySettlement.findUnique({
        where: { activityId: activity.id },
      }),
    ).toBeNull();
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/registrations src/public-activities src/settlement/settlement.scanner.spec.ts`
Expected: FAIL：
- `create rejects with ACTIVITY_CLOSING` 得到 `ACTIVITY_NOT_OPENABLE`；
- `listMine` 缺少 `lifecycle`；
- `get throws closing with code` 得到无 code 的 404；
- scanner 的 `where.lifecycle` 是 `{ not: "draft" }`；
- `check-in` 的 `活动退款中` 用例应已通过（`!== published` 已覆盖），属于回归保护。

- [ ] **Step 3: 报名服务**

在 `apps/api/src/registrations/registrations.service.ts` 的 `assertActivityOpenable` 里，`if (activity.lifecycle !== ActivityLifecycle.published) {` 之前插入：

```ts
    if (activity.lifecycle === ActivityLifecycle.closing) {
      throw new ConflictException({
        message: "活动正在关闭，暂不可报名",
        code: RegistrationErrorCode.ActivityClosing,
      });
    }
```

在 `listMine` 的 `activity: { select: { ... } }` 里，`id: true,` 下面加 `lifecycle: true,`；在返回的 `activity: { id: row.activity.id, ... }` 里，`id: row.activity.id,` 下面加：

```ts
          lifecycle: row.activity.lifecycle,
```

- [ ] **Step 4: 公开详情**

在 `apps/api/src/public-activities/public-activities.service.ts` 的 `getById` 里，`removed` 分支之后、`if (row.lifecycle !== ActivityLifecycle.published) {` 之前插入：

```ts
    if (row.lifecycle === ActivityLifecycle.closing) {
      throw new NotFoundException({
        message: "活动已关闭",
        code: PublicActivityErrorCode.Closing,
      });
    }
```

- [ ] **Step 5: 结算**

`apps/api/src/settlement/settlement.service.ts`：把

```ts
        if (activity.lifecycle === ActivityLifecycle.draft) {
          return { settled: false };
        }
```

替换为：

```ts
        if (
          activity.lifecycle === ActivityLifecycle.draft ||
          activity.lifecycle === ActivityLifecycle.closing
        ) {
          return { settled: false };
        }
```

`apps/api/src/settlement/settlement.scanner.ts`：把 `lifecycle: { not: ActivityLifecycle.draft },` 替换为：

```ts
        lifecycle: {
          notIn: [ActivityLifecycle.draft, ActivityLifecycle.closing],
        },
```

- [ ] **Step 6: 运行测试确认通过**

Run: `pnpm --filter @activity/api exec vitest run src/registrations src/public-activities src/settlement src/activities`
Expected: PASS；`settlement.service.spec.ts` 在没有 `DATABASE_URL` 时显示 skipped。有 DB 时应包含新增的 `does not settle closing activities` 通过。

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/registrations apps/api/src/public-activities apps/api/src/settlement
git commit -m "feat(api): closing 期间拒绝报名、公开详情返回 ACTIVITY_CLOSING、结算跳过

避免 endAt 已过的 closing(draft) 被误结算；我的报名活动摘要带 lifecycle。见 ADR-0019。"
```

---

### Task 6: 运营后台列表

**Files:**
- Modify: `apps/api/src/admin-activities/admin-activities.service.ts`
- Test: `apps/api/src/admin-activities/admin-activities.service.spec.ts`
- Modify: `apps/admin/src/api/admin.ts`
- Modify: `apps/admin/src/views/Activities.vue`

- [ ] **Step 1: 先写失败的测试**

在 `admin-activities.service.spec.ts`：

1. `prisma` 对象里加 `paymentOrder`：

```ts
  const prisma = {
    activity: {
      findUnique: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    paymentOrder: { findMany: vi.fn() },
    $transaction: vi.fn(),
  };
```

2. `cancelHook` 加 `tryCloseActivity: vi.fn(),`。

3. 在文件最后的 `});` 之前追加：

```ts
  it("list returns null pendingRefundCount when no activity is closing", async () => {
    prisma.activity.findMany.mockResolvedValue([
      { id: "a1", lifecycle: ActivityLifecycle.published },
    ]);

    const rows = await service.list();

    expect(rows).toEqual([
      { id: "a1", lifecycle: ActivityLifecycle.published, pendingRefundCount: null },
    ]);
    expect(prisma.paymentOrder.findMany).not.toHaveBeenCalled();
  });

  it("list counts unfinished orders per closing activity", async () => {
    prisma.activity.findMany.mockResolvedValue([
      { id: "a1", lifecycle: ActivityLifecycle.closing },
      { id: "a2", lifecycle: ActivityLifecycle.closing },
      { id: "a3", lifecycle: ActivityLifecycle.published },
    ]);
    prisma.paymentOrder.findMany.mockResolvedValue([
      { registration: { activityId: "a1" } },
      { registration: { activityId: "a1" } },
    ]);

    const rows = await service.list();

    expect(prisma.paymentOrder.findMany).toHaveBeenCalledWith({
      where: {
        registration: { activityId: { in: ["a1", "a2"] } },
        OR: [
          { status: "pending" },
          {
            status: "paid",
            OR: [
              { refund: null },
              { refund: { status: { not: "succeeded" } } },
            ],
          },
        ],
      },
      select: { registration: { select: { activityId: true } } },
    });
    expect(rows.map((row) => row.pendingRefundCount)).toEqual([2, 0, null]);
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @activity/api exec vitest run src/admin-activities/admin-activities.service.spec.ts`
Expected: FAIL，`pendingRefundCount` 为 `undefined`。

- [ ] **Step 3: 实现**

在 `apps/api/src/admin-activities/admin-activities.service.ts`：

import 区加：

```ts
import { unfinishedCloseOrders } from "../payments/unfinished-close-orders";
```

把 `list` 方法整个替换为：

```ts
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @activity/api exec vitest run src/admin-activities && pnpm --filter @activity/api type-check`
Expected: PASS，类型检查无错误。

- [ ] **Step 5: 后台前端类型**

`apps/admin/src/api/admin.ts` 的 `ActivityRow` 里 `removeReason: string | null;` 下面加：

```ts
  closeTarget?: string | null;
  pendingRefundCount?: number | null;
```

- [ ] **Step 6: 后台列表页**

`apps/admin/src/views/Activities.vue`：

`LIFECYCLE_META` 在 `Published` 那行后加：

```ts
  [ActivityLifecycleStatus.Closing]: { label: "退款中", tone: "warn" },
```

筛选 `<el-select>` 里，`已发布` 选项后加：

```vue
          <el-option label="退款中" :value="ActivityLifecycleStatus.Closing" />
```

在 `<el-table-column label="状态" ...>` 整列之后插入新列：

```vue
      <el-table-column label="关闭进度" min-width="200">
        <template #default="{ row }">
          <span
            v-if="row.lifecycle === ActivityLifecycleStatus.Closing"
            class="text-secondary"
          >
            将变为{{ row.closeTarget === "draft" ? "草稿" : "已取消" }}
            · 未完成退款 {{ row.pendingRefundCount ?? 0 }} 笔
          </span>
          <span v-else class="text-muted">—</span>
        </template>
      </el-table-column>
```

- [ ] **Step 7: 后台类型检查**

Run: `pnpm --filter @activity/admin type-check`
Expected: 无错误。

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/admin-activities apps/admin/src/api/admin.ts apps/admin/src/views/Activities.vue
git commit -m "feat(admin): 活动列表展示退款中状态与未完成退款笔数

供运营排查长期失败的退款，不提供回滚入口。见 ADR-0019。"
```

---

### Task 7: 小程序

**Files:**
- Modify: `apps/mp/src/api/activities.ts`
- Modify: `apps/mp/src/api/registrations.ts`
- Modify: `apps/mp/src/pages/organizer/list.vue`
- Modify: `apps/mp/src/pages/organizer/detail.vue`
- Modify: `apps/mp/src/pages/organizer/create.vue`
- Modify: `apps/mp/src/pages/mine/registrations.vue`
- Modify: `apps/mp/src/pages/activity/detail.vue`
- Modify: `apps/mp/src/pages/register/index.vue`

小程序没有单元测试基建，用 `vue-tsc` 类型检查加 Task 8 的手工验收。

- [ ] **Step 1: 类型**

`apps/mp/src/api/activities.ts`：把

```ts
  lifecycle: "draft" | "published" | "cancelled" | "removed" | "ended";
```

替换为：

```ts
  lifecycle:
    | "draft"
    | "published"
    | "closing"
    | "cancelled"
    | "removed"
    | "ended";
  /** closing 退款全部成功后的最终落点 */
  closeTarget?: "draft" | "cancelled" | null;
```

`apps/mp/src/api/registrations.ts` 的 `activity?: { ... }` 里 `displayStatus?: string;` 下面加：

```ts
    lifecycle?: string;
```

- [ ] **Step 2: 我的活动列表 `list.vue`**

1. 把 import

```ts
import {
  effectiveLifecycle,
  type EffectiveLifecycle,
} from "@/utils/activity-lifecycle";
```

替换为：

```ts
import { effectiveLifecycle } from "@/utils/activity-lifecycle";
```

2. 把 `filtered` 和 `inShelf` 替换为：

```ts
const filtered = computed(() =>
  items.value.filter((item) => inShelf(item, filter.value)),
);
```

```ts
function inShelf(
  item: Pick<Activity, "lifecycle" | "endAt" | "closeTarget">,
  shelf: ShelfFilter,
) {
  const lifecycle = displayLifecycle(item);
  if (lifecycle === "closing") {
    // 退款中按最终落点归入对应页签
    return shelf === (item.closeTarget === "draft" ? "draft" : "off");
  }
  if (shelf === "listed") return lifecycle === "published";
  if (shelf === "draft") return lifecycle === "draft";
  if (shelf === "ended") return lifecycle === "ended";
  return lifecycle === "removed" || lifecycle === "cancelled";
}
```

（删除原来的 `function inShelf(lifecycle: EffectiveLifecycle, shelf: ShelfFilter) {...}` 整个函数。`canMutate` 不用改：`closing` 不是 `draft` / `published`，操作按钮自然隐藏。）

3. `LIFECYCLE_LABEL` 里 `published: "已发布",` 后加 `closing: "退款中",`；`lifecycleTagClass` 里 `if (lifecycle === "draft") return "ed-tag-pending";` 后加：

```ts
  if (lifecycle === "closing") return "ed-tag-pending";
```

4. 把 `onUnpublish` 里的

```ts
    await unpublishActivity(id);
    markHomePageDirty();
    uni.showToast({ title: "已退回草稿", icon: "success" });
    filter.value = "draft";
```

替换为：

```ts
    const updated = await unpublishActivity(id);
    markHomePageDirty();
    if (updated.lifecycle === "closing") {
      uni.showToast({ title: "退款处理中，完成后变为草稿", icon: "none" });
    } else {
      uni.showToast({ title: "已退回草稿", icon: "success" });
    }
    filter.value = "draft";
```

把 `onCancel` 里的

```ts
    await cancelActivity(id);
    markHomePageDirty();
    uni.showToast({ title: "已取消", icon: "success" });
    filter.value = "off";
```

替换为：

```ts
    const updated = await cancelActivity(id);
    markHomePageDirty();
    if (updated.lifecycle === "closing") {
      uni.showToast({ title: "退款处理中，完成后变为已下架", icon: "none" });
    } else {
      uni.showToast({ title: "已取消", icon: "success" });
    }
    filter.value = "off";
```

- [ ] **Step 3: 组织者详情 `detail.vue`**

1. 在模板里 badge 之后（`}}</text>` 紧接的位置）插入提示：

```vue
      <view v-if="isClosing" class="closing-tip">
        <text>
          退款处理中，完成后将变为{{
            activity.closeTarget === "draft" ? "草稿" : "已下架"
          }}。
        </text>
      </view>
```

精确位置是这段之后：

```vue
      <text class="badge ed-tag" :class="lifecycleTagClass(displayLifecycle)">{{
        lifecycleLabel(displayLifecycle)
      }}</text>
```

2. `LIFECYCLE_LABEL` 里 `published: "已发布",` 后加 `closing: "退款中",`；`lifecycleTagClass` 里 `if (lifecycle === "draft") return "ed-tag-pending";` 后加 `if (lifecycle === "closing") return "ed-tag-pending";`。

3. `isPublished` 那行之后加：

```ts
const isClosing = computed(() => displayLifecycle.value === "closing");
```

`showActionBar` 不改：`closing` 既不是 draft 也不是 published，动作栏自然隐藏。

4. `onUnpublish` 里把

```ts
    uni.showToast({ title: "已退回草稿", icon: "success" });
```

替换为：

```ts
    if (activity.value?.lifecycle === "closing") {
      uni.showToast({ title: "退款处理中，完成后变为草稿", icon: "none" });
    } else {
      uni.showToast({ title: "已退回草稿", icon: "success" });
    }
```

`onTakeDown` 里把

```ts
    uni.showToast({ title: "已下架", icon: "success" });
```

替换为：

```ts
    if (activity.value?.lifecycle === "closing") {
      uni.showToast({ title: "退款处理中，完成后变为已下架", icon: "none" });
    } else {
      uni.showToast({ title: "已下架", icon: "success" });
    }
```

5. 在 `<style scoped lang="scss">` 里 `.title { ... }` 规则之后加：

```scss
.closing-tip {
  margin-bottom: 20rpx;
  padding: 20rpx 24rpx;
  border: 1rpx solid $ed-color-border;
  border-radius: $ed-radius-card;
  font-size: 26rpx;
  color: $ed-color-text;
}
```

- [ ] **Step 4: 编辑页文案 `create.vue`**

`API_MESSAGE_ZH` 里 `"Cannot edit published activity": ...` 那行后加：

```ts
  "Cannot edit closing activity": "活动正在退款处理中，暂不可编辑",
```

- [ ] **Step 5: 我的报名 `mine/registrations.vue`**

1. 模板里把

```vue
          <text
            class="status ed-tag"
            :class="statusTagClass(item.status)"
          >{{ statusLabel(item.status) }}</text>
```

替换为：

```vue
          <text
            class="status ed-tag"
            :class="registrationTagClass(item)"
          >{{ registrationLabel(item) }}</text>
```

2. 在 `statusTagClass` 函数之后加：

```ts
/** 活动 closing 且报名已确认：退款正在处理（ADR-0019） */
function isRefunding(item: Registration): boolean {
  return item.status === "confirmed" && item.activity?.lifecycle === "closing";
}

function registrationLabel(item: Registration) {
  return isRefunding(item) ? "退款处理中" : statusLabel(item.status);
}

function registrationTagClass(item: Registration) {
  return isRefunding(item) ? "ed-tag-pending" : statusTagClass(item.status);
}
```

3. `activityNotEnded` 里 `if (!a) return false;` 之后加一行（`canPay` / `canCancel` / `canCheckIn` 都经过它，一处挡住三个入口）：

```ts
  if (a.lifecycle === "closing") return false;
```

- [ ] **Step 6: 公开详情与报名页文案**

`apps/mp/src/pages/activity/detail.vue` 的 `resolveErrorMessage` 里 `ACTIVITY_REMOVED` 那行后加：

```ts
    if (err.code === "ACTIVITY_CLOSING") return "活动已关闭";
```

`apps/mp/src/pages/register/index.vue`：`toastForError` 的 `switch` 里 `case "ACTIVITY_NOT_OPENABLE":` 之前加：

```ts
      case "ACTIVITY_CLOSING":
        return "活动正在关闭，暂不可报名";
```

`load` 里把

```ts
      if (err.status === 404) errorMessage.value = "活动不存在或已下架";
```

替换为：

```ts
      if (err.code === "ACTIVITY_CLOSING") errorMessage.value = "活动已关闭";
      else if (err.status === 404) errorMessage.value = "活动不存在或已下架";
```

- [ ] **Step 7: 类型检查**

Run: `pnpm --filter @activity/mp type-check`
Expected: 无错误。

- [ ] **Step 8: Commit**

```bash
git add apps/mp/src
git commit -m "feat(mp): 小程序识别活动退款中，列表归类、详情提示、我的报名显示退款处理中

closing 期间隐藏所有者操作与报名者取消/签到入口。见 ADR-0019。"
```

---

### Task 8: 全量验证与文档收尾

**Files:**
- Modify: `docs/adr/0019-activity-closing-state.md`
- Modify: `docs/adr/README.md`
- Modify: `docs/roadmap.md`
- Modify: `docs/superpowers/specs/2026-12-02-activity-closing-state-design.md`

- [ ] **Step 1: 全量自动化验证（使用 verification-before-completion）**

Run: `pnpm --filter @activity/shared build && pnpm --filter @activity/api exec vitest run`
Expected: 全部 PASS，无失败；记录通过数与 skipped 数（无 DB 时集成测试 skipped）。

Run: `pnpm type-check`
Expected: shared / api / admin / mp 全部 0 错误。

- [ ] **Step 2: 有 DB 时跑集成测试**

Run: `pnpm --filter @activity/api exec vitest run src/settlement`
Expected: 在配置了 `DATABASE_URL` 的环境里全部通过，包含 `does not settle closing activities even when endAt has passed`。没有 DB 时在汇报里写明未运行。

- [ ] **Step 3: 手工验收（微信开发者工具 + 测试商户号）**

使用仓库里的 `running-mp-weixin-test-env` skill 起测试环境，然后：

1. 用有发布权的账号发布一场收费活动，另一账号报名并支付。
2. 所有者点「取消」：列表出现「退款中」标签并归入「已下架」页签，详情页有提示，按钮消失；退款成功后一分钟内（或请求内）变为「已取消」。
3. 报名者「我的报名」在退款期间显示「退款处理中」，无取消 / 签到入口；公开详情打开显示「活动已关闭」。
4. 重复一次，改点「退回草稿」，最终落到「草稿」，且可以再次发布。
5. 运营后台筛选「退款中」，能看到「将变为 … · 未完成退款 N 笔」。

无法在本机完成的步骤，在汇报里明确标为「待人工验证」，不要写成已通过。

- [ ] **Step 4: 文档收尾**

`docs/adr/0019-activity-closing-state.md`：状态改为 `Implemented`；「实现备注」末尾追加一行：

```
- 实际实现：进入 `closing` 用条件 `updateMany`（不加显式行锁）；订阅消息发送侧本就只发 `published`，关单完成时统一作废 pending job。
```

`docs/adr/README.md`：0019 一行的状态改为 `Implemented`。

规格 `2026-12-02-activity-closing-state-design.md` 顶部状态改为 `Implemented`。

`docs/roadmap.md` 的 P1-6 六个复选框全部勾选 `[x]`；P1-6 标题下 ADR 行改为 `（Implemented）`；若 Step 3 的手工验收未全部完成，在「验收」行后补一句「手工验收待人工执行」。

- [ ] **Step 5: Commit**

```bash
git add docs
git commit -m "docs: ADR-0019 与 roadmap P1-6 标记为已实现

closing 中间态已落地并通过自动化验证，手工验收情况见 roadmap。"
```

---

## Self-Review

**1. Spec coverage**

| 规格章节 | 对应任务 |
| --- | --- |
| §3 数据模型、迁移、shared | Task 1 |
| §4 状态机、完成条件 | Task 2（完成条件）、Task 3（迁移） |
| §5.1 `unpublish` / `cancel` 流程、并发 | Task 3 |
| §5.2 扫描 | Task 4 |
| §5.3 / ADR 决策 7 结算不处理 `closing` | Task 5 |
| §6 `tryCloseActivity` / `closeActivity` 保持运营下架行为 | Task 2 |
| §7 受影响代码：`update` 守卫 | Task 3；报名、公开详情、`listMine`、结算 | Task 5；admin 列表 | Task 6；`check-in` / `subscribe-message` | Task 5 补签到回归测试；订阅消息发送侧靠现有 `!== published`，规格已说明不需要额外改动，未单独加测试 |
| §8 小程序 | Task 7 |
| §9 运营后台 | Task 6 |
| §11 测试 1～9 | 1、2：Task 3；3：Task 3（`count 0` 与 `closing` 不可再退回）；4：Task 3 / 5；5、6：Task 5；7：Task 2；8、9：Task 3 |
| §12 不做 | 全程未涉及回滚、手动重试、运营下架走 `closing` |

缺口：规格 §11 第 9 条「免费活动同一请求内直接到最终态」没有单独的测试，靠 Task 2 的 `tryCloseActivity` 在无订单时返回 `complete: true`（`count` 为 0）加 Task 3 的 `finishClosing` 完整路径覆盖，可以接受。

**2. Placeholder scan：** 计划里没有 TBD、TODO 或「类似 Task N」；每个代码步骤都给出了完整代码。mp 页面的改动给了精确的替换前后文本。

**3. 类型一致性：** `CloseActivityResult` 与 `tryCloseActivity` 在 Task 2 定义，Task 3 的 mock 与 `finishClosing` 使用同一签名；`unfinishedCloseOrders` / `paidWithoutSucceededRefund` 在 Task 2 定义，Task 6 复用同一导出名；`ActivityCloseTarget` 在 shared 与 Prisma 里同名，Task 3 从 `@prisma/client` 引用；`closeTarget` 字段名在 API 与 mp 类型里一致；错误码字符串 `ACTIVITY_CLOSING` 在 shared、public-activities、registrations、mp 里一致。
