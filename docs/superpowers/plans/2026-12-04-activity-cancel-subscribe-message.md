# 活动取消订阅消息 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 活动被取消、退回草稿或运营下架后，给操作开始时仍为已确认的报名者发一条微信一次性订阅消息。

**Architecture:** 新增 `activity_cancelled` 任务。进入 `closing` 或同步关单成功时，按当时的 `confirmed` 报名 upsert 任务。现有每分钟扫描在活动落到 `draft` / `cancelled` / `removed` 后发送。`closing` 期间的任务不进入发送批次。作废报名成功和开场提醒时排除这种任务。授权在报名点击时作为第三个模板一起申请。

**Tech Stack:** NestJS、Prisma、Vitest、`packages/shared`、uni-app 微信订阅消息。规格：[docs/superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md](../specs/2026-12-04-activity-cancel-subscribe-message-design.md)。

---

## 文件职责

- `docs/adr/0025-activity-cancel-subscribe-message.md`：新决策。修订 `docs/adr/0015-subscribe-message.md`、`docs/adr/0019-activity-closing-state.md`、`docs/roadmap.md`。
- `packages/shared/src/subscribe-message.ts`：种类枚举，以及模板 ID 去空格、去空值。小程序没有 Vitest，这条纯函数由 API 测试覆盖。
- `apps/api/prisma/schema.prisma` 与迁移：Postgres 枚举增加 `activity_cancelled`。
- `apps/api/src/subscribe-messages/subscribe-message.payload.ts`：`thing1` / `date2` / `thing3`，跳转「我的报名」。
- `apps/api/src/subscribe-messages/subscribe-message.jobs.ts`：快照 upsert；作废 pending 时排除本种类。
- `apps/api/src/subscribe-messages/subscribe-message.service.ts`：扫描过滤与发送条件。
- `apps/api/src/activities/activities.service.ts`：退回草稿、取消已发布活动、草稿直接取消时写入任务。
- `apps/api/src/admin-activities/admin-activities.service.ts`：下架成功后按事先记下的报名 id 写入任务。
- `apps/mp/src/adapters/subscribe.ts`：第三个模板 ID。两端 `.env.example` 增加变量。

`ActivitiesModule` 已经 import 了 `SubscribeMessagesModule`。`AdminActivitiesModule` 还要 import 它，才能注入 `SubscribeMessageJobs`。

---

### Task 1: ADR-0025 与文档指针

**Files:**
- Create: `docs/adr/0025-activity-cancel-subscribe-message.md`
- Modify: `docs/adr/0015-subscribe-message.md`
- Modify: `docs/adr/0019-activity-closing-state.md`
- Modify: `docs/roadmap.md`
- Modify: `docs/superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md`

- [ ] **Step 1: 写 ADR-0025**

创建 `docs/adr/0025-activity-cancel-subscribe-message.md`：

```markdown
# ADR-0025: 活动取消订阅消息

- **状态：** Accepted
- **日期：** 2026-12-04
- **关联：** roadmap P1-4、[ADR-0015](./0015-subscribe-message.md)、[ADR-0019](./0019-activity-closing-state.md)
- **设计规格：** [docs/superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md](../superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md)

## 背景

ADR-0015 只发报名成功和开场提醒。活动取消、退回草稿、运营下架时只作废未发任务，已确认报名的用户不会被告知活动没了。微信一次性订阅必须事先授权；用户接受一次只能发一条。关单会先进入 `closing`，报名在落到最终状态前就被取消，不能等发送时再按「仍为 confirmed」查询。

约束与 ADR-0015 相同：不上 Redis / MQ；发送失败不回滚关单；H5 无订阅弹窗；Admin 不增加入口。支付结果和退款到账仍然不发。

## 决策

1. **新增第三种一次性订阅 `activity_cancelled`。** 发布者取消活动、退回草稿、运营下架成功后发送。支付结果、退款到账、用户自己取消报名，仍然不发。
2. **授权仍在报名点击时完成。** 第三个模板与原有两个一次申请。模板 ID 未配置则不加入本次申请。拒绝、只同意一部分、弹窗失败都不挡报名。授权结果不上报 API。
3. **按关单开始时的 `confirmed` 报名写入任务，落到最终状态才发送。** 进入 `closing` 时 upsert。运营下架和草稿直接取消只在操作成功后 upsert。`closing` 期间不调用微信。ADR-0019 决策 6 的「不发订阅消息」改为：退款中不调用微信；本通知等到 `draft` / `cancelled` / `removed` 再发。
4. **作废未发任务时排除 `activity_cancelled`。** 报名成功和开场提醒的 pending 任务照旧作废。已 `sent` 不撤回。同一报名再次确认后又遇关单，upsert 回 `pending` 再发一次。未发出前活动回到 `published` 或变为 `ended`，任务改为 `cancelled`。
5. **不引入 Redis / MQ，不改 Admin。** 失败分级与 ADR-0015 相同（43101、40037、47003 记 `skipped`；网络 / 5xx / 43108 最多 3 次）。

## 备选方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 任务快照 + 现有扫描（本决策） | 重试、限流、失败分级不用分叉；退款完成前收件人已经记下 | 作废 pending 时必须排除本种类 |
| 落到最终状态的请求里直接调微信 | 少一个等待扫描的间隔 | 与 43101 / 43108 / 同一 openId 限流分叉 |
| 报名上记录「因关单取消」再查询 | 落终态时能区分用户自退 | 为通知增加报名字段 |

## 后果

- 正面：已确认报名者能收到活动取消、退回草稿、下架通知。
- 负面 / 跟进：微信公众平台要申请第三个一次性模板；真机才能验弹窗。无 `startAt` 时日期字段填「时间待定」，若微信返回 47003 则记 `skipped`。

## 实现备注

- 实现计划：[docs/superpowers/plans/2026-12-04-activity-cancel-subscribe-message.md](../superpowers/plans/2026-12-04-activity-cancel-subscribe-message.md)
- 验收见规格 §7。实现完成后再把本 ADR 改为 Implemented。
```

- [ ] **Step 2: 修订 ADR-0015**

在文首元信息下、`## 背景` 之前插入：

```markdown
- **修订：** 2026-12-04 起，活动取消 / 退回草稿 / 运营下架的订阅消息改由 [ADR-0025](./0025-activity-cancel-subscribe-message.md) 发送。支付结果与退款到账仍然不发。
```

决策 1 整句替换为：

```markdown
1. **报名成功与开场提醒仍是两类一次性订阅：** `registration_confirmed` 与 `activity_starting`。不发支付结果、退款到账。活动取消、退回草稿、运营下架的通知见 [ADR-0025](./0025-activity-cancel-subscribe-message.md)。
```

决策 5 整句替换为：

```markdown
5. **取消作废未发的报名成功与开场提醒。** 用户取消报名、退回草稿、取消活动、运营下架：相关报名下仍为 `pending` 且种类不是 `activity_cancelled` 的 job 改为 `cancelled`。已 `sent` 不撤回。`activity_cancelled` 的作废规则见 ADR-0025。
```

- [ ] **Step 3: 修订 ADR-0019 决策 6**

把决策 6 里的「不发订阅消息」替换为：

```markdown
退款中不调用微信发送订阅消息。`activity_cancelled` 任务可在进入 `closing` 时写入，但须等到落到 `draft` / `cancelled` / `removed` 才发送，见 [ADR-0025](./0025-activity-cancel-subscribe-message.md)。
```

- [ ] **Step 4: 更新 roadmap 与规格头**

`docs/roadmap.md` 的 P1-4 列表在两个已勾选项后面追加：

```markdown
- [ ] 活动取消订阅消息（取消活动 / 退回草稿 / 运营下架；ADR-0025）
```

该节验收句替换为：

```markdown
**验收：** 报名成功与开场提醒见设计规格 §8。支付结果与退款到账通知不做。活动取消通知见 [ADR-0025](./adr/0025-activity-cancel-subscribe-message.md) 与 [规格](./superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md)。
```

规格文首把状态改成 `已批准`，并在关联 ADR 那一行下面加：

```markdown
- **实现计划：** [docs/superpowers/plans/2026-12-04-activity-cancel-subscribe-message.md](../plans/2026-12-04-activity-cancel-subscribe-message.md)
```

- [ ] **Step 5: Commit**

```bash
git add docs/adr/0025-activity-cancel-subscribe-message.md docs/adr/0015-subscribe-message.md docs/adr/0019-activity-closing-state.md docs/roadmap.md docs/superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md docs/superpowers/plans/2026-12-04-activity-cancel-subscribe-message.md
git commit -m "$(cat <<'EOF'
docs: 接受活动取消订阅消息 ADR-0025

报名成功和开场提醒不再覆盖活动取消；退款中只记账，落到最终状态再发。

EOF
)"
```

---

### Task 2: shared 种类与模板 ID 整理

**Files:**
- Modify: `packages/shared/src/subscribe-message.ts`
- Test: `apps/api/src/subscribe-messages/subscribe-tmpl-ids.spec.ts`

- [ ] **Step 1: 写失败测试**

创建 `apps/api/src/subscribe-messages/subscribe-tmpl-ids.spec.ts`：

```ts
import {
  SubscribeMessageKind,
  registrationSubscribeTmplIds,
} from "@activity/shared";
import { describe, expect, it } from "vitest";

describe("registrationSubscribeTmplIds", () => {
  it("keeps cancel last after trim", () => {
    expect(
      registrationSubscribeTmplIds({
        registrationConfirmed: " confirmed ",
        activityStarting: "starting",
        activityCancelled: " cancelled ",
      }),
    ).toEqual(["confirmed", "starting", "cancelled"]);
  });

  it("omits a blank cancel template and keeps the original two", () => {
    expect(
      registrationSubscribeTmplIds({
        registrationConfirmed: "confirmed",
        activityStarting: "starting",
        activityCancelled: "  ",
      }),
    ).toEqual(["confirmed", "starting"]);
  });

  it("returns empty when every template id is missing", () => {
    expect(
      registrationSubscribeTmplIds({
        registrationConfirmed: undefined,
        activityStarting: "",
        activityCancelled: null,
      }),
    ).toEqual([]);
  });
});

describe("SubscribeMessageKind.ActivityCancelled", () => {
  it("is the wire value activity_cancelled", () => {
    expect(SubscribeMessageKind.ActivityCancelled).toBe("activity_cancelled");
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @activity/shared build && pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-tmpl-ids.spec.ts`

Expected: FAIL，`registrationSubscribeTmplIds` 或 `ActivityCancelled` 不存在。

- [ ] **Step 3: 实现**

`packages/shared/src/subscribe-message.ts` 的种类改为：

```ts
export const SubscribeMessageKind = {
  RegistrationConfirmed: "registration_confirmed",
  ActivityStarting: "activity_starting",
  ActivityCancelled: "activity_cancelled",
} as const;
```

文件末尾追加：

```ts
export function registrationSubscribeTmplIds(env: {
  registrationConfirmed?: string | null;
  activityStarting?: string | null;
  activityCancelled?: string | null;
}): string[] {
  return [
    env.registrationConfirmed,
    env.activityStarting,
    env.activityCancelled,
  ]
    .map((id) => (typeof id === "string" ? id.trim() : ""))
    .filter((id) => id.length > 0);
}
```

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @activity/shared build && pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-tmpl-ids.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/subscribe-message.ts apps/api/src/subscribe-messages/subscribe-tmpl-ids.spec.ts
git commit -m "$(cat <<'EOF'
feat: 增加活动取消订阅种类与模板 ID 整理

第三个模板为空时不进入授权列表，取消模板保持在最后。

EOF
)"
```

---

### Task 3: Prisma 枚举

**Files:**
- Modify: `apps/api/prisma/schema.prisma`（`enum SubscribeMessageKind`）
- Create: `apps/api/prisma/migrations/20261204180000_activity_cancelled_subscribe_kind/migration.sql`

- [ ] **Step 1: 改 schema**

`enum SubscribeMessageKind` 改为：

```prisma
enum SubscribeMessageKind {
  registration_confirmed
  activity_starting
  activity_cancelled
}
```

- [ ] **Step 2: 写迁移**

`apps/api/prisma/migrations/20261204180000_activity_cancelled_subscribe_kind/migration.sql`：

```sql
ALTER TYPE "SubscribeMessageKind" ADD VALUE 'activity_cancelled';
```

不要手跑会交互提问的 `prisma migrate dev`。生成客户端：

Run: `pnpm --filter @activity/api exec prisma generate`

Expected: Generate 成功，`SubscribeMessageKind` 含 `activity_cancelled`。

- [ ] **Step 3: Commit**

```bash
git add apps/api/prisma/schema.prisma apps/api/prisma/migrations/20261204180000_activity_cancelled_subscribe_kind/migration.sql
git commit -m "$(cat <<'EOF'
feat: 订阅消息种类增加 activity_cancelled

关单通知需要独立的任务种类，避免和报名成功、开场提醒互相作废。

EOF
)"
```

---

### Task 4: 模板字段与跳转页

**Files:**
- Modify: `apps/api/src/subscribe-messages/subscribe-message.payload.ts`
- Test: `apps/api/src/subscribe-messages/subscribe-message.payload.spec.ts`

- [ ] **Step 1: 在 payload.spec.ts 末尾追加失败测试**

```ts
import { buildSubscribeData, subscribePage } from "./subscribe-message.payload";

it("maps activity_cancelled to thing1 / date2 / thing3", () => {
  const data = buildSubscribeData({
    kind: SubscribeMessageKind.ActivityCancelled,
    title: "一二三四五六七八九十abcdefghijk",
    startAt: new Date("2030-06-01T04:05:00.000Z"),
    place: "",
    now,
  });
  expect(Object.keys(data).sort()).toEqual(["date2", "thing1", "thing3"]);
  expect(data.thing1.value).toHaveLength(20);
  expect(data.date2.value).toContain("年");
  expect(data.thing3.value).toBe("地点待定");
});

it("uses 时间待定 when activity_cancelled has no startAt", () => {
  const data = buildSubscribeData({
    kind: SubscribeMessageKind.ActivityCancelled,
    title: "   ",
    startAt: null,
    place: "  滨江公园滨江公园滨江公园滨江公园滨江公园123  ",
    now,
  });
  expect(data.thing1.value).toBe("活动");
  expect(data.date2.value).toBe("时间待定");
  expect(data.thing3.value).toHaveLength(20);
});

it("opens 我的报名 for activity_cancelled and the detail page otherwise", () => {
  expect(
    subscribePage(SubscribeMessageKind.ActivityCancelled, "act/1"),
  ).toBe("pages/mine/registrations");
  expect(
    subscribePage(SubscribeMessageKind.RegistrationConfirmed, "act/1"),
  ).toBe("pages/activity/detail?id=act%2F1");
});
```

把文件顶部的 import 改成同时导入 `subscribePage`。上面的 import 行不要重复贴进文件中间。

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-message.payload.spec.ts`

Expected: FAIL。`activity_cancelled` 会掉进开场提醒字段，或 `subscribePage` 参数个数不对。

- [ ] **Step 3: 实现**

`SUBSCRIBE_TEMPLATE_KEYWORDS` 增加：

```ts
  [SubscribeMessageKind.ActivityCancelled]: {
    title: "thing1",
    startAt: "date2",
    place: "thing3",
  },
```

在 `buildSubscribeData` 里，`registration_confirmed` 分支之后、开场提醒 `return` 之前插入：

```ts
  if (input.kind === SubscribeMessageKind.ActivityCancelled) {
    const keys = SUBSCRIBE_TEMPLATE_KEYWORDS[SubscribeMessageKind.ActivityCancelled];
    return {
      [keys.title]: { value: title },
      [keys.startAt]: { value: formatStartAt(input.startAt) },
      [keys.place]: { value: place },
    };
  }
```

`subscribePage` 改为：

```ts
export function subscribePage(
  kind: SubscribeKind,
  activityId: string,
): string {
  if (kind === SubscribeMessageKind.ActivityCancelled) {
    return "pages/mine/registrations";
  }
  return `pages/activity/detail?id=${encodeURIComponent(activityId)}`;
}
```

`subscribe-message.payload.ts` 里的 `type SubscribeKind` 改成 `export type SubscribeKind`。`subscribe-message.service.ts` 从该文件导入这个类型，唯一调用处改为 `subscribePage(job.kind as SubscribeKind, activity.id)`。

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-message.payload.spec.ts src/subscribe-messages/subscribe-message.service.spec.ts`

Expected: payload PASS。service 既有用例仍 PASS（报名成功页仍是活动详情）。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/subscribe-messages/subscribe-message.payload.ts apps/api/src/subscribe-messages/subscribe-message.payload.spec.ts apps/api/src/subscribe-messages/subscribe-message.service.ts
git commit -m "$(cat <<'EOF'
feat: 活动取消订阅使用名称、时间和地点

点开通知进入我的报名，避免落到已关闭活动的空详情页。

EOF
)"
```

---

### Task 5: 快照入队，作废时排除

**Files:**
- Modify: `apps/api/src/subscribe-messages/subscribe-message.jobs.ts`
- Test: `apps/api/src/subscribe-messages/subscribe-message.jobs.spec.ts`

- [ ] **Step 1: 改现有作废断言并追加失败测试**

三处 `cancel` 测试的 `where` 都加上 `kind: { not: SubscribeMessageKind.ActivityCancelled }`。例如报名那条变为：

```ts
    expect(tx.subscribeMessageJob.updateMany).toHaveBeenCalledWith({
      where: {
        registrationId: "r1",
        status: SubscribeMessageJobStatus.pending,
        kind: { not: SubscribeMessageKind.ActivityCancelled },
      },
      data: { status: SubscribeMessageJobStatus.cancelled },
    });
```

活动两条同样只多这个 `kind` 条件。文件顶部的 Prisma 导入改为 `import { RegistrationStatus, SubscribeMessageJobStatus } from "@prisma/client"`。

`describe` 的 `tx` 增加 `registration: { findMany: vi.fn() }`。`beforeEach` 里 `tx.registration.findMany.mockResolvedValue([])`。

追加：

```ts
  it("upserts activity_cancelled only for confirmed registrations", async () => {
    tx.registration.findMany.mockResolvedValue([{ id: "r-confirmed" }]);
    await jobs.enqueueActivityCancelledForConfirmed(tx as never, {
      activityId: "act1",
      now,
    });
    expect(tx.registration.findMany).toHaveBeenCalledWith({
      where: { activityId: "act1", status: RegistrationStatus.confirmed },
      select: { id: true },
    });
    expect(tx.subscribeMessageJob.upsert).toHaveBeenCalledTimes(1);
    const arg = tx.subscribeMessageJob.upsert.mock.calls[0][0] as {
      create: { registrationId: string; kind: string; dueAt: Date; status: string };
      update: { dueAt: Date; status: string; attemptCount: number; lastError: null; sentAt: null };
    };
    expect(arg.create).toMatchObject({
      registrationId: "r-confirmed",
      kind: SubscribeMessageKind.ActivityCancelled,
      dueAt: now,
      status: SubscribeMessageJobStatus.pending,
    });
    expect(arg.update).toEqual({
      dueAt: now,
      status: SubscribeMessageJobStatus.pending,
      attemptCount: 0,
      lastError: null,
      sentAt: null,
    });
  });

  it("does not upsert when nobody is confirmed", async () => {
    tx.registration.findMany.mockResolvedValue([]);
    await jobs.enqueueActivityCancelledForConfirmed(tx as never, {
      activityId: "act1",
      now,
    });
    expect(tx.subscribeMessageJob.upsert).not.toHaveBeenCalled();
  });

  it("upserts activity_cancelled for an already captured id list", async () => {
    await jobs.enqueueActivityCancelledForIds(tx as never, {
      registrationIds: ["r1", "r2"],
      now,
    });
    expect(tx.registration.findMany).not.toHaveBeenCalled();
    expect(tx.subscribeMessageJob.upsert).toHaveBeenCalledTimes(2);
  });
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-message.jobs.spec.ts`

Expected: FAIL。方法不存在，且作废 `where` 还没有 `kind`。

- [ ] **Step 3: 实现**

三个 `cancelPending*` 的 `where` 都加上：

```ts
        kind: { not: PrismaSubscribeKind.activity_cancelled },
```

使用 Prisma 枚举值，不要写成字符串比较以外的另一套名字。shared 的 `"activity_cancelled"` 与 `PrismaSubscribeKind.activity_cancelled` 相同。

在 `SubscribeMessageJobs` 类中、`upsertKind` 之前增加：

```ts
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
```

`jobs.ts` 从 `@prisma/client` 导入 `RegistrationStatus`。`findMany` 的 `status` 使用 `RegistrationStatus.confirmed`，与测试断言一致。

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-message.jobs.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/subscribe-messages/subscribe-message.jobs.ts apps/api/src/subscribe-messages/subscribe-message.jobs.spec.ts
git commit -m "$(cat <<'EOF'
feat: 关单时快照活动取消订阅任务

作废未发通知时保留 activity_cancelled，避免退款完成前把收件人清掉。

EOF
)"
```

---

### Task 6: 扫描发送

**Files:**
- Modify: `apps/api/src/subscribe-messages/subscribe-message.service.ts`
- Test: `apps/api/src/subscribe-messages/subscribe-message.service.spec.ts`

- [ ] **Step 1: 让现有断言看最后一次 update，并追加失败测试**

`lastUpdateData` 改为取最后一次 `updateMany`，这样前面多一次「收回已重新上架任务」的更新后，旧断言仍指向发送结果：

```ts
  function lastUpdateData() {
    const calls = prisma.subscribeMessageJob.updateMany.mock.calls;
    return (
      calls[calls.length - 1][0] as {
        where: { id: string; status: string };
        data: Record<string, unknown>;
      }
    ).data;
  }
```

「guards updates」那条改成在所有调用里找带 `id` 的那次：

```ts
    const arg = prisma.subscribeMessageJob.updateMany.mock.calls
      .map((call) => call[0] as { where: { id?: string; status: string } })
      .find((item) => item.where.id === "job-1");
    expect(arg?.where).toEqual({
      id: "job-1",
      status: SubscribeMessageJobStatus.pending,
    });
```

`config.get` 的表增加 `WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED: "tmpl-cancelled"`。

追加这些测试：

```ts
  it("cancels unsent activity_cancelled when the activity is published or ended before sending", async () => {
    seed([]);
    await service.scan(now);
    expect(prisma.subscribeMessageJob.updateMany).toHaveBeenCalledWith({
      where: {
        status: SubscribeMessageJobStatus.pending,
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

  it.each([
    ActivityLifecycle.cancelled,
    ActivityLifecycle.removed,
  ])("sends activity_cancelled when lifecycle is %s", async (lifecycle) => {
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle,
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(1);
  });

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
    const marked = prisma.subscribeMessageJob.updateMany.mock.calls.filter(
      (call) =>
        (call[0] as { where: { id?: string } }).where.id === "job-1",
    );
    expect(marked).toHaveLength(0);
  });

  it("cancels activity_cancelled without sending when the loaded activity is published again", async () => {
    seed([
      makeJob({
        kind: SubscribeMessageKind.ActivityCancelled,
        registrationStatus: RegistrationStatus.cancelled,
        lifecycle: ActivityLifecycle.published,
      }),
    ]);
    await service.scan(now);
    expect(weixin.sent).toHaveLength(0);
    expect(lastUpdateData()).toMatchObject({
      status: SubscribeMessageJobStatus.cancelled,
    });
  });

  it("skips activity_cancelled when the template id is blank", async () => {
    config.get.mockImplementation((key: string) => {
      const env: Record<string, string> = {
        WEIXIN_SUBSCRIBE_TMPL_REGISTRATION_CONFIRMED: "tmpl-confirmed",
        WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING: "tmpl-starting",
        WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED: "  ",
        WEIXIN_SUBSCRIBE_MINIPROGRAM_STATE: "developer",
      };
      return env[key];
    });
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
    config.get.mockImplementation((key: string) => {
      const env: Record<string, string> = {
        WEIXIN_SUBSCRIBE_TMPL_REGISTRATION_CONFIRMED: "tmpl-confirmed",
        WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING: "tmpl-starting",
        WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED: "tmpl-cancelled",
        WEIXIN_SUBSCRIBE_MINIPROGRAM_STATE: "developer",
      };
      return env[key];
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
  });
```

`FakeWeixinSubscribe.sent` 保存完整的 `WeixinSubscribeSendInput`，包含 `data`。保留上面的 `data.thing1` / `data.thing3` 断言。

- [ ] **Step 2: 跑测试，确认新用例失败且旧用例仍通过**

Run: `pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-message.service.spec.ts`

Expected: 新用例 FAIL。旧的「报名成功发送」仍 PASS，因为 `lastUpdateData` 现在取最后一次，而当前只有一次更新。

- [ ] **Step 3: 实现 scan 与 processJob**

`scan` 在 `findMany` 之前：

```ts
    await this.prisma.subscribeMessageJob.updateMany({
      where: {
        status: SubscribeMessageJobStatus.pending,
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
```

`findMany` 的 `where` 改为：

```ts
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
```

`processJob` 里，现有 `stale` 判断只用于非取消任务。换成：

```ts
    if (job.kind === SubscribeMessageKind.ActivityCancelled) {
      if (activity.lifecycle === ActivityLifecycle.closing) {
        return;
      }
      if (
        activity.lifecycle === ActivityLifecycle.published ||
        activity.lifecycle === ActivityLifecycle.ended
      ) {
        await this.mark(job.id, { status: SubscribeMessageJobStatus.cancelled });
        return;
      }
      if (
        activity.lifecycle !== ActivityLifecycle.draft &&
        activity.lifecycle !== ActivityLifecycle.cancelled &&
        activity.lifecycle !== ActivityLifecycle.removed
      ) {
        return;
      }
    } else {
      const stale =
        registration.status !== RegistrationStatus.confirmed ||
        activity.lifecycle !== ActivityLifecycle.published ||
        (activity.endAt != null && now >= activity.endAt) ||
        (job.kind === SubscribeMessageKind.ActivityStarting &&
          activity.startAt != null &&
          now >= activity.startAt);
      if (stale) {
        await this.mark(job.id, { status: SubscribeMessageJobStatus.cancelled });
        return;
      }
    }
```

`templateIdFor` 的表增加：

```ts
  [SubscribeMessageKind.ActivityCancelled]:
    "WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED",
```

模板 ID、openId、43101、重试 3 次的逻辑保持不动，取消任务走同一段。

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @activity/api test -- src/subscribe-messages/subscribe-message.service.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/subscribe-messages/subscribe-message.service.ts apps/api/src/subscribe-messages/subscribe-message.service.spec.ts
git commit -m "$(cat <<'EOF'
feat: 活动落到最终状态后发送取消订阅

退款中的任务不占发送名额；活动重新上架后未发任务作废。

EOF
)"
```

---

### Task 7: 发布者退回草稿与取消

**Files:**
- Modify: `apps/api/src/activities/activities.service.ts`
- Test: `apps/api/src/activities/activities.service.spec.ts`

- [ ] **Step 1: 给测试装上 mock，并写断言**

`prisma` mock 增加 `$transaction: vi.fn()`。`beforeEach` 在 `compile()` 之前：

```ts
    prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => Promise<unknown>) =>
      fn(prisma),
    );
```

增加：

```ts
  const subscribeMessageJobs = {
    enqueueActivityCancelledForConfirmed: vi.fn(),
  };
```

providers 增加 `{ provide: SubscribeMessageJobs, useValue: subscribeMessageJobs }`。从 `../subscribe-messages/subscribe-message.jobs` 导入 `SubscribeMessageJobs`。

在这些成功用例末尾加 `expect(subscribeMessageJobs.enqueueActivityCancelledForConfirmed).toHaveBeenCalledTimes(1)`：

- `unpublish enters closing(draft) then lands on draft when refunds complete`
- `unpublish stays closing when refunds are incomplete`
- `cancel published enters closing(cancelled) with reason then lands on cancelled`
- `cancel published stays closing when refunds are incomplete`
- `cancel draft goes straight to cancelled without closing`

调用参数：

```ts
    expect(subscribeMessageJobs.enqueueActivityCancelledForConfirmed).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ activityId: "act-1" }),
    );
```

在这些拒绝用例加 `expect(subscribeMessageJobs.enqueueActivityCancelledForConfirmed).not.toHaveBeenCalled()`：

- `unpublish rejects when activity is not published`
- `unpublish rejects with 409 when another request already left published`
- `unpublish rejects when published activity endAt has passed`
- `cancel rejects closing activity`
- `cancel rejects when published activity endAt has passed`

`enqueueActivityCancelledForConfirmed.mockResolvedValue(undefined)` 放在 `beforeEach`。

再追加一条：活动已经是 `closing` 时，`finishClosing` 不再入队。

```ts
  it("finishClosing does not enqueue activity_cancelled", async () => {
    prisma.activity.findUniqueOrThrow.mockResolvedValue({
      ...publishedRow,
      lifecycle: ActivityLifecycle.closing,
      closeTarget: ActivityCloseTarget.draft,
    });
    cancelHook.tryCloseActivity.mockResolvedValue({ complete: true });
    prisma.activity.updateMany.mockResolvedValue({ count: 1 });

    await service.finishClosing("act-1");

    expect(subscribeMessageJobs.enqueueActivityCancelledForConfirmed).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @activity/api test -- src/activities/activities.service.spec.ts`

Expected: FAIL。Nest 无法解析 `SubscribeMessageJobs`，或成功路径没有调用入队。

- [ ] **Step 3: 实现**

构造函数增加 `private readonly subscribeMessageJobs: SubscribeMessageJobs`。

增加私有方法：

```ts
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
```

`unpublish` 里从 `updateMany` 到 `count === 0` 的那段，换成：

```ts
    await this.enterPublishedClosing(
      id,
      {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.draft,
      },
      "Only published can unpublish to draft",
    );
    return this.finishClosing(id);
```

`cancel` 的已发布分支同样换成 `enterPublishedClosing`，`data` 为：

```ts
      {
        lifecycle: ActivityLifecycle.closing,
        closeTarget: ActivityCloseTarget.cancelled,
        cancelReason,
      }
```

冲突文案仍是 `"Cannot cancel from current state"`。然后 `return this.finishClosing(id)`。

草稿分支改成：

```ts
    if (activity.lifecycle === ActivityLifecycle.draft) {
      await this.prisma.$transaction(async (tx) => {
        const done = await tx.activity.updateMany({
          where: { id, lifecycle: ActivityLifecycle.draft },
          data: { lifecycle: ActivityLifecycle.cancelled, cancelReason },
        });
        if (done.count === 0) {
          throw new ConflictException("Cannot cancel from current state");
        }
        await this.subscribeMessageJobs.enqueueActivityCancelledForConfirmed(tx, {
          activityId: id,
          now: new Date(),
        });
      });
      return this.prisma.activity.findUniqueOrThrow({ where: { id } });
    }
```

`finishClosing` 不入队。退款扫描重试因此不会把已发送任务重置回 pending。

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @activity/api test -- src/activities/activities.service.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/activities/activities.service.ts apps/api/src/activities/activities.service.spec.ts
git commit -m "$(cat <<'EOF'
feat: 退回草稿和取消活动时写入取消订阅

只在进入退款中或草稿取消成功时记收件人，关单重试不再重置任务。

EOF
)"
```

---

### Task 8: 运营下架

**Files:**
- Modify: `apps/api/src/admin-activities/admin-activities.module.ts`
- Modify: `apps/api/src/admin-activities/admin-activities.service.ts`
- Test: `apps/api/src/admin-activities/admin-activities.service.spec.ts`

- [ ] **Step 1: 写失败测试**

spec 的 `prisma` 增加 `registration: { findMany: vi.fn() }`。`subscribeMessageJobs` mock：

```ts
  const subscribeMessageJobs = {
    enqueueActivityCancelledForIds: vi.fn(),
  };
```

providers 增加 `{ provide: SubscribeMessageJobs, useValue: subscribeMessageJobs }`。`$transaction` 的回调参数保持把 `activity` 和 `auditLog` 传进去；测试不依赖 tx 上的 registration。

`beforeEach`：`prisma.registration.findMany.mockResolvedValue([{ id: "reg-1" }])`。

成功用例 `remove sets removed and audits` 增加：

```ts
    expect(prisma.registration.findMany).toHaveBeenCalledWith({
      where: { activityId: "act-1", status: RegistrationStatus.confirmed },
      select: { id: true },
    });
    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ registrationIds: ["reg-1"] }),
    );
    expect(cancelHook.closeActivity.mock.invocationCallOrder[0]).toBeLessThan(
      subscribeMessageJobs.enqueueActivityCancelledForIds.mock.invocationCallOrder[0],
    );
```

从 `@prisma/client` 导入 `RegistrationStatus`。

追加：

```ts
  it("does not enqueue activity_cancelled when close fails", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
    });
    cancelHook.closeActivity.mockRejectedValue(new ConflictException("退款未完成，请稍后重试"));

    await expect(
      service.remove("act-1", "admin-1", { reason: "违规" }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
  });

  it("does not enqueue activity_cancelled when remove loses the race", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act-1",
      lifecycle: ActivityLifecycle.published,
    });
    prisma.activity.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.remove("act-1", "admin-1", { reason: "违规" }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled();
  });
```

现有「并发离开 published」用例末尾再加一句 `expect(subscribeMessageJobs.enqueueActivityCancelledForIds).not.toHaveBeenCalled()`。新用例保留。

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @activity/api test -- src/admin-activities/admin-activities.service.spec.ts`

Expected: FAIL。`SubscribeMessageJobs` 未提供，或 `remove` 没有入队。

- [ ] **Step 3: 实现**

`admin-activities.module.ts` 的 imports 增加 `SubscribeMessagesModule`（从 `../subscribe-messages/subscribe-messages.module` 导入）。

`AdminActivitiesService` 构造函数增加 `private readonly subscribeMessageJobs: SubscribeMessageJobs`。

`remove` 在确认 `lifecycle === published` 之后、`closeActivity` 之前：

```ts
    const confirmed = await this.prisma.registration.findMany({
      where: { activityId: id, status: RegistrationStatus.confirmed },
      select: { id: true },
    });
```

`closeActivity` 仍然在事务外面。事务内 `moved.count === 0` 时先抛 `ConflictException`，不要入队。`count` 为 1 后、写审计之前：

```ts
      await this.subscribeMessageJobs.enqueueActivityCancelledForIds(tx, {
        registrationIds: confirmed.map((row) => row.id),
        now: new Date(),
      });
```

`confirmed` 在事务外读取，事务内只使用这个数组。下架失败或并发失败都到不了这行。

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @activity/api test -- src/admin-activities/admin-activities.service.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/admin-activities/admin-activities.module.ts apps/api/src/admin-activities/admin-activities.service.ts apps/api/src/admin-activities/admin-activities.service.spec.ts
git commit -m "$(cat <<'EOF'
feat: 运营下架成功后写入活动取消订阅

退款未完成或并发下架失败时不记任务。

EOF
)"
```

---

### Task 9: 小程序授权与环境变量

**Files:**
- Modify: `apps/mp/src/adapters/subscribe.ts`
- Modify: `apps/api/.env.example`
- Modify: `apps/mp/.env.example`

- [ ] **Step 1: 改适配层**

`apps/mp/src/adapters/subscribe.ts`：

```ts
import { registrationSubscribeTmplIds } from "@activity/shared";

function configuredTmplIds(): string[] {
  return registrationSubscribeTmplIds({
    registrationConfirmed: import.meta.env.VITE_WEIXIN_SUBSCRIBE_TMPL_REGISTRATION_CONFIRMED,
    activityStarting: import.meta.env.VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING,
    activityCancelled: import.meta.env.VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED,
  });
}
```

`requestRegistrationSubscribe` 本体不变。空列表仍然直接 return，不调 `uni.requestSubscribeMessage`。

- [ ] **Step 2: 补环境变量示例**

`apps/api/.env.example` 在 `WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING=` 下一行加：

```text
WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED=
```

`apps/mp/.env.example` 在 `VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING=` 下一行加：

```text
VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED=
```

- [ ] **Step 3: 跑相关测试并做类型检查**

Run:

```bash
pnpm --filter @activity/shared build
pnpm --filter @activity/api test -- src/subscribe-messages src/activities/activities.service.spec.ts src/admin-activities/admin-activities.service.spec.ts
pnpm --filter @activity/api type-check
pnpm --filter @activity/mp type-check
```

Expected: 测试 PASS，两端 type-check 无错误。

- [ ] **Step 4: Commit**

```bash
git add apps/mp/src/adapters/subscribe.ts apps/api/.env.example apps/mp/.env.example
git commit -m "$(cat <<'EOF'
feat: 报名时一并申请活动取消订阅模板

模板 ID 未配置时不出现在授权弹窗里，另外两个模板照常申请。

EOF
)"
```

---

### Task 10: 规格与 ADR 指到实现计划

这一步不勾 roadmap，也不要把 ADR 改成 Implemented。真机验收还没做。

- [ ] **Step 1: 核对规格 §7 的每条都有对应测试**

对照 `docs/superpowers/specs/2026-12-04-activity-cancel-subscribe-message-design.md` 第 7 节。单测已覆盖字段、快照、作废排除、`closing` 不发送、最终状态发送、重新上架作废、错误码、下架失败不入队、模板 ID 为空则授权列表不含第三项。真机五条留在 ADR 实现备注，不在本任务冒充通过。

- [ ] **Step 2: 再跑一遍订阅与关单测试**

`prisma-registration-cancel.hook.spec.ts` 只断言调用了 `cancelPendingForActivityId(activityId)`，以及报名 `updateMany` 的条件。它不断言 job 的 `where`。排除 `activity_cancelled` 已在 jobs 测试里。这一步不改钩子测试。

Run:

```bash
pnpm --filter @activity/shared build
pnpm --filter @activity/api test -- src/subscribe-messages src/activities/activities.service.spec.ts src/admin-activities/admin-activities.service.spec.ts src/registrations/prisma-registration-cancel.hook.spec.ts
```

Expected: PASS。不要空提交。
