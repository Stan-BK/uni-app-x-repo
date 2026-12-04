# 提现手续费与结算抽成取消 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 取消活动结算的平台抽成（净额 = 实收 − 已退）；提现发起时按千分之六收取手续费（最低 0.1 元），到账金额 = 提现金额 − 手续费；单笔下限改为 1 元。

**Architecture:** 手续费与到账金额的纯函数放在 `packages/shared`，API 与小程序共用同一份公式。提现单新增 `feeCents`、`payoutCents` 两列快照，余额仍按提现金额扣减、失败按提现金额全额退回，流水类型不变。结算侧去掉 `platformFeeBps` 参与计算，只保留字段。

**Tech Stack:** NestJS + Prisma（PostgreSQL）+ vitest；`packages/shared`（TypeScript）；uni-app（Vue 3 + TS，`mp-weixin`）；Admin（Vue 3 + Element Plus）。

**依据：** [ADR-0023](../../adr/0023-withdrawal-fee-and-settlement-fee-removal.md)、[设计规格](../specs/2026-12-04-withdrawal-fee-design.md)。

**执行约定：** 本计划不自动执行 `git commit`。每个任务完成后保持工作区可编译，提交时机由维护者决定。

---

## 文件结构

| 文件 | 变更 | 职责 |
| --- | --- | --- |
| `packages/shared/src/withdrawal.ts` | 修改 | 下限 100 分、手续费常量与纯函数、`WithdrawalItem` / `AdminWithdrawalRow` 新增字段 |
| `apps/api/src/withdrawals/withdrawal-fee.spec.ts` | 新建 | 手续费公式边界测试 |
| `apps/api/prisma/schema.prisma` | 修改 | `Withdrawal` 新增 `feeCents`、`payoutCents` |
| `apps/api/prisma/migrations/20261204100000_withdrawal_fee/migration.sql` | 新建 | 加列、回填 `payoutCents = amountCents` |
| `apps/api/src/settlement/fee.ts` | 修改 | `settlementAmounts(gross, refunded)`，净额 = 实收 − 已退 |
| `apps/api/src/settlement/fee.spec.ts` | 修改 | 对应新公式 |
| `apps/api/src/settlement/settlement.service.ts` | 修改 | 待结算与入账不再读取 `platformFeeBps`，结算单写 0 |
| `apps/api/src/settlement/settlement.service.spec.ts` | 修改 | 抽成相关断言改为无抽成口径 |
| `apps/api/src/withdrawals/withdrawals.service.ts` | 修改 | 发起时计算并写入手续费与到账；微信转账金额用 `payoutCents`；`toItem` 返回新字段 |
| `apps/api/src/withdrawals/withdrawal.rules.spec.ts` | 修改 | 下限 1 元的边界 |
| `apps/api/src/withdrawals/withdrawals.service.spec.ts` | 修改 | 新增手续费与到账断言 |
| `apps/api/src/admin-withdrawals/admin-withdrawals.service.ts` | 修改 | 只读列表返回手续费与到账 |
| `apps/api/src/admin-withdrawals/admin-withdrawals.service.spec.ts` | 修改（如断言整体形状） | 同上 |
| `apps/admin/src/views/Withdrawals.vue` | 修改 | 新增「手续费」「到账金额」列 |
| `apps/mp/src/utils/withdrawal.ts` | 修改 | 下限文案 1 元 |
| `apps/mp/src/pages/mine/withdraw.vue` | 修改 | 文案、实时手续费预览、清理残留代码 |
| `apps/mp/src/pages/mine/withdraw.vue` 的记录卡片 | 修改 | 展示手续费与到账 |
| `docs/adr/0023-...md`、`docs/superpowers/specs/2026-12-04-...md`、`docs/roadmap.md` | 修改 | 实现状态 |

---

### Task 1: shared 常量、手续费纯函数与类型

**Files:**
- Modify: `packages/shared/src/withdrawal.ts`
- Test: `apps/api/src/withdrawals/withdrawal-fee.spec.ts`

- [ ] **Step 1: 写失败测试**

创建 `apps/api/src/withdrawals/withdrawal-fee.spec.ts`：

```ts
import {
  WITHDRAW_FEE_MIN_CENTS,
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
  withdrawFeeCents,
  withdrawPayoutCents,
} from "@activity/shared";
import { describe, expect, it } from "vitest";

describe("withdraw fee constants", () => {
  it("uses 1 yuan as minimum withdrawal and 0.1 yuan as minimum fee", () => {
    expect(WITHDRAW_MIN_CENTS).toBe(100);
    expect(WITHDRAW_FEE_MIN_CENTS).toBe(10);
    expect(WITHDRAW_MAX_CENTS).toBe(199999);
  });
});

describe("withdrawFeeCents", () => {
  it.each([
    [100, 10], // 1.00 元，按比例 0.6 分，取最低 0.1 元
    [1000, 10], // 10.00 元，按比例 6 分，取最低
    [1583, 10], // 按比例 9.498 → 9，取最低
    [1667, 10], // 按比例 10.002 → 10
    [1668, 10], // 按比例 10.008 → 10
    [10000, 60], // 100.00 元 → 0.60 元
    [100250, 602], // 半数向上：601.5 → 602
    [199999, 1200], // 1999.99 元 → 12.00 元
  ])("amount %i cents → fee %i cents", (amount, fee) => {
    expect(withdrawFeeCents(amount)).toBe(fee);
  });
});

describe("withdrawPayoutCents", () => {
  it("is amount minus fee", () => {
    expect(withdrawPayoutCents(10000)).toBe(9940);
    expect(withdrawPayoutCents(100)).toBe(90);
    expect(withdrawPayoutCents(199999)).toBe(198799);
  });

  it("always leaves at least the WeChat transfer floor (10 cents) for valid amounts", () => {
    for (const amount of [100, 101, 1583, 1584, 50000, 199999]) {
      expect(withdrawPayoutCents(amount)).toBeGreaterThanOrEqual(10);
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawal-fee.spec.ts`
Expected: FAIL，`withdrawFeeCents` / `WITHDRAW_FEE_MIN_CENTS` 等未导出。

- [ ] **Step 3: 修改 shared 实现**

把 `packages/shared/src/withdrawal.ts` 中的常量段替换为：

```ts
/** 单笔提现下限：1 元（100 分）。ADR-0023 决策 4 */
export const WITHDRAW_MIN_CENTS = 100;

/** 单笔提现上限：1999.99 元（分）。低于 2000 元，微信不要求收款人实名（ADR-0020 决策 3） */
export const WITHDRAW_MAX_CENTS = 199999;

/** 提现手续费千分比（ADR-0023 决策 3） */
export const WITHDRAW_FEE_PERMILLE = 6;

/** 单笔最低手续费：0.1 元（10 分） */
export const WITHDRAW_FEE_MIN_CENTS = 10;

/**
 * 提现手续费（分）：max(最低手续费, round(金额 × 6‰))，四舍五入半数向上。
 * 整数运算：floor((x + 500) / 1000) 等价于 round(x / 1000)，避免浮点误差。
 * 仅对已通过金额校验的整数分调用。
 */
export function withdrawFeeCents(amountCents: number): number {
  const byRate = Math.floor(
    (amountCents * WITHDRAW_FEE_PERMILLE + 500) / 1000,
  );
  return Math.max(WITHDRAW_FEE_MIN_CENTS, byRate);
}

/** 到账金额（分）= 提现金额 − 手续费；即微信商家转账金额 */
export function withdrawPayoutCents(amountCents: number): number {
  return amountCents - withdrawFeeCents(amountCents);
}
```

同文件中 `WithdrawalItem` 增加字段（放在 `amountCents` 之后）：

```ts
export type WithdrawalItem = {
  id: string;
  /** 提现金额（余额扣减额） */
  amountCents: number;
  /** 手续费（分）；历史提现单为 0 */
  feeCents: number;
  /** 到账金额（分）= amountCents − feeCents */
  payoutCents: number;
  status: WithdrawalStatusValue;
  failReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** 仅 transferring 且微信仍为待确认时返回 */
  package: WithdrawalPackage | null;
};
```

`AdminWithdrawalRow` 同样在 `amountCents` 后增加 `feeCents: number;`、`payoutCents: number;`。

删除旧注释里「（ADR-0020 决策 3 修订）」的 10 分下限描述，改为指向 ADR-0023。

- [ ] **Step 4: 构建 shared**

Run: `pnpm --filter @activity/shared build`
Expected: 无报错，`packages/shared/dist` 更新。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawal-fee.spec.ts`
Expected: PASS（全部用例）。

---

### Task 2: Prisma schema 与迁移

**Files:**
- Modify: `apps/api/prisma/schema.prisma`（`model Withdrawal`）
- Create: `apps/api/prisma/migrations/20261204100000_withdrawal_fee/migration.sql`

- [ ] **Step 1: 修改 schema**

在 `model Withdrawal` 的 `amountCents Int` 后增加：

```prisma
  amountCents    Int
  /// 手续费（分）：发起时按千分之六计算，最低 10 分（ADR-0023）；迁移前的单据为 0
  feeCents       Int              @default(0)
  /// 到账金额（分）= amountCents − feeCents，即微信商家转账金额
  payoutCents    Int              @default(0)
```

- [ ] **Step 2: 新建迁移**

创建 `apps/api/prisma/migrations/20261204100000_withdrawal_fee/migration.sql`：

```sql
-- AlterTable
ALTER TABLE "Withdrawal"
  ADD COLUMN "feeCents"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "payoutCents" INTEGER NOT NULL DEFAULT 0;

-- 迁移前发起的提现单没有手续费，到账金额即提现金额
UPDATE "Withdrawal" SET "payoutCents" = "amountCents";
```

- [ ] **Step 3: 生成 Prisma Client 并校验 schema**

Run: `cd apps/api && pnpm exec prisma validate && pnpm exec prisma generate`
Expected: `The schema at prisma/schema.prisma is valid`，Client 生成成功。

- [ ] **Step 4: 类型检查（预期因后续任务未完成可能报错，仅确认 schema 相关无误）**

Run: `cd apps/api && pnpm exec prisma format --check`（若不支持则跳过）
Expected: 无格式问题。

---

### Task 3: 结算去掉抽成

**Files:**
- Modify: `apps/api/src/settlement/fee.ts`
- Modify: `apps/api/src/settlement/fee.spec.ts`
- Modify: `apps/api/src/settlement/settlement.service.ts`
- Modify: `apps/api/src/settlement/settlement.service.spec.ts`

- [ ] **Step 1: 改写纯函数测试**

把 `apps/api/src/settlement/fee.spec.ts` 整体替换为：

```ts
import { describe, expect, it } from "vitest";
import { settlementAmounts } from "./fee";

describe("settlementAmounts (ADR-0023: no platform fee)", () => {
  it("net equals collected amount", () => {
    expect(settlementAmounts(1001, 0)).toEqual({
      collectedCents: 1001,
      feeCents: 0,
      netCents: 1001,
    });
  });

  it("subtracts successful refunds only", () => {
    expect(settlementAmounts(2000, 500)).toEqual({
      collectedCents: 1500,
      feeCents: 0,
      netCents: 1500,
    });
  });

  it("returns zero net when everything was refunded", () => {
    expect(settlementAmounts(500, 500)).toEqual({
      collectedCents: 0,
      feeCents: 0,
      netCents: 0,
    });
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/settlement/fee.spec.ts`
Expected: FAIL（旧签名 `settlementAmounts(gross, refunded, bps)` 仍在扣费）。

- [ ] **Step 3: 修改 `fee.ts`**

把 `apps/api/src/settlement/fee.ts` 整体替换为：

```ts
/**
 * 活动结算金额（ADR-0023）：平台不再按活动抽成。
 * 净额 = 实收 − 已退。feeCents 保留字段语义，恒为 0，写入结算单时保持快照一致。
 */
export function settlementAmounts(grossCents: number, refundedCents: number) {
  const collectedCents = grossCents - refundedCents;
  return {
    collectedCents,
    feeCents: 0,
    netCents: collectedCents,
  };
}
```

- [ ] **Step 4: 修改 `settlement.service.ts`**

1. `loadPendingRows` 的 `activity.findMany` 的 `select` 删除 `platformFeeBps: true`。
2. `PendingRow` 类型不变。`rows.push` 中的 `pendingCents` 改为：

```ts
        pendingCents: settlementAmounts(grossCents, refundedCents).netCents,
```

3. `settleActivity` 中删除：

```ts
        const platformFeeBps = Math.min(
          10000,
          Math.max(0, activity.platformFeeBps ?? 0),
        );
```

并把：

```ts
        const { feeCents, netCents } = settlementAmounts(
          grossCents,
          refundedCents,
          activity.platformFeeBps,
        );
```

替换为：

```ts
        const { netCents } = settlementAmounts(grossCents, refundedCents);
```

4. 创建结算单的 `data` 改为：

```ts
        const settlement = await tx.activitySettlement.create({
          data: {
            activityId,
            ownerUserId: activity.ownerUserId,
            grossCents,
            refundedCents,
            platformFeeBps: 0,
            feeCents: 0,
            netCents,
            ledgerEntryId,
          },
        });
```

- [ ] **Step 5: 修改 `settlement.service.spec.ts`**

该文件为 `describeDb`，需要 Postgres 才会执行，但仍需保持断言与新口径一致。逐项修改：

- 第 149–162 行的 `opts` 夹具：保留 `platformFeeBps` 字段以避免大范围改动，但字段仅用于构造 `Activity` 行，不再影响结算。把 `feeCents: 500`（若用于构造结算单快照）改为 `feeCents: 0`。
- 第 205 行用例标题 `"settles ended paid activity with fee and wallet credit"` 改为 `"settles ended paid activity with full net credit (no platform fee)"`；第 222–234 行的期望：`feeCents: 100, netCents: 900, platformFeeBps: 1000` 改为 `feeCents: 0, netCents: 1000, platformFeeBps: 0`；`availableCents` 期望 `900` → `1000`；第 258 行 `900` → `1000`。
- 第 294–311 行用例 `"treats null platformFeeBps as zero fee"`：删除该用例（抽成已取消，不再有 null 语义），或改写为 `it("ignores platformFeeBps and credits full net", ...)`，期望 `feeCents: 0, netCents: 800, platformFeeBps: 0`。
- 第 457–468 行 `"sums pendingCents ... using current platformFeeBps"`：标题改为 `"sums pendingCents from unsettled paid activities (no platform fee)"`；期望 `900` → `1000`。
- 第 483–489 行：`availableCents` 900 → 1000，`pendingCents` 180 → 200（若金额为 200 实收）。逐行按当前夹具金额重算：净额 = 实收 − 已退，去掉 ×0.9。
- 第 496–507 行：同理 `pendingCents` 180 → 200。
- 第 661–700 行 `listPending`：`pendingItems[0].pendingCents` 360 → 400、540 → 600、180 → 200（按夹具实收重算：实收 400 / 600 / 200）。`reduce` 之和同步更新。
- 第 680–681 行与第 700 行同上。

**执行约定：** 每个具体数值以夹具的 `createPaidOrder` 金额为准重算，`净额 = 实收 − 已退`，不得再乘以 `(1 − 费率)`。

- [ ] **Step 6: 运行结算单元测试**

Run: `cd apps/api && pnpm exec vitest run src/settlement/fee.spec.ts src/settlement/settlement.pending.spec.ts`
Expected: PASS。

- [ ] **Step 7: 类型检查**

Run: `cd apps/api && pnpm exec tsc -p tsconfig.build.json --noEmit`
Expected: 与 settlement 相关的错误为 0（withdrawals 相关错误留待 Task 4 修复，若存在仅记录）。

---

### Task 4: 提现服务写入手续费与到账金额

**Files:**
- Modify: `apps/api/src/withdrawals/withdrawals.service.ts`
- Modify: `apps/api/src/withdrawals/withdrawal.rules.spec.ts`
- Modify: `apps/api/src/withdrawals/withdrawals.service.spec.ts`

- [ ] **Step 1: 修改 rules 测试（下限 1 元）**

在 `apps/api/src/withdrawals/withdrawal.rules.spec.ts` 中，把以下三个用例：

```ts
  it("rejects 9 cents (0.09 yuan, still below 0.1 yuan floor)", () => {
    expect(validateWithdrawAmount(9)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("accepts 0.1 yuan (WeChat transfer floor)", () => {
    expect(validateWithdrawAmount(10)).toBeNull();
  });

  it("accepts 1 yuan", () => {
    expect(validateWithdrawAmount(100)).toBeNull();
  });
```

替换为：

```ts
  it("rejects 9 cents", () => {
    expect(validateWithdrawAmount(9)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("rejects 0.1 yuan (below the 1 yuan minimum, ADR-0023)", () => {
    expect(validateWithdrawAmount(10)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("rejects 99 cents", () => {
    expect(validateWithdrawAmount(99)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("accepts 1 yuan (minimum)", () => {
    expect(validateWithdrawAmount(100)).toBeNull();
  });
```

同文件中 `it("rejects 1 cent (below WeChat transfer floor of 0.1 yuan)"` 的标题改为 `"rejects 1 cent"`，保留断言。

- [ ] **Step 2: 运行确认 rules 测试通过**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawal.rules.spec.ts`
Expected: PASS（依赖 Task 1 的 shared 常量）。

- [ ] **Step 3: 修改提现服务**

在 `apps/api/src/withdrawals/withdrawals.service.ts`：

1. 顶部 import 从 `@activity/shared` 增加 `withdrawFeeCents`、`withdrawPayoutCents`：

```ts
import {
  WithdrawalErrorCode,
  withdrawFeeCents,
  withdrawPayoutCents,
  type WithdrawalItem,
  type WithdrawalStatusValue,
} from "@activity/shared";
```

2. `create()` 中，在 `const id = newCuid();` 之前（金额校验通过之后）增加：

```ts
    const feeCents = withdrawFeeCents(input.amountCents);
    const payoutCents = withdrawPayoutCents(input.amountCents);
```

3. `tx.withdrawal.create({ data: {...} })` 中，在 `amountCents: input.amountCents,` 后增加：

```ts
            feeCents,
            payoutCents,
```

4. `submitBill` 中 `createBill` 的参数：`amountCents: row.amountCents` 改为 `amountCents: row.payoutCents`。

5. `toItem` 返回对象中，在 `amountCents: row.amountCents,` 后增加：

```ts
      feeCents: row.feeCents,
      payoutCents: row.payoutCents,
```

6. 注释：`create` 上方注释保持，不新增 README 类文档。

- [ ] **Step 4: 修改服务测试，新增手续费断言**

在 `apps/api/src/withdrawals/withdrawals.service.spec.ts` 顶部 import 增加 `vi`：

```ts
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
```

在 `it("debits balance, writes withdrawal_debit and returns package", ...)` 用例之后新增：

```ts
  it("debits the withdrawal amount, transfers payout and stores fee (ADR-0023)", async () => {
    const user = await newUser(20000);
    const spy = vi.spyOn(transfer, "createBill");

    const item = await service.create(
      user.id,
      { amountCents: 10000, requestId: randomUUID() },
      now,
    );

    expect(item).toMatchObject({
      amountCents: 10000,
      feeCents: 60,
      payoutCents: 9940,
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 9940 }),
    );
    spy.mockRestore();

    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(10000);
    const entry = await prisma.ledgerEntry.findFirstOrThrow({
      where: { refType: "withdrawal", refId: item.id },
    });
    expect(entry.availableDeltaCents).toBe(-10000);
  });
```

在 `"fails and refunds at once when WeChat rejects create..."` 用例之前无需改动。`"refunds..."` 系列用例的退款断言保持 `5000` 余额不变（退回的是提现金额，与旧逻辑一致）。

- [ ] **Step 5: 运行提现测试**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals`
Expected: 纯函数与 DTO 测试 PASS；`withdrawals.service.spec.ts` 因缺少 DB 会被 `describeDb` 跳过或失败（沿用基线行为）。记录结果。

- [ ] **Step 6: 类型检查**

Run: `cd apps/api && pnpm exec tsc -p tsconfig.build.json --noEmit`
Expected: 无错误。

---

### Task 5: Admin 只读列表与页面

**Files:**
- Modify: `apps/api/src/admin-withdrawals/admin-withdrawals.service.ts`
- Modify: `apps/api/src/admin-withdrawals/admin-withdrawals.service.spec.ts`（若存在整体断言）
- Modify: `apps/admin/src/views/Withdrawals.vue`

- [ ] **Step 1: 服务层返回新字段**

在 `admin-withdrawals.service.ts` 的 `rows.map` 对象中，在 `amountCents: row.amountCents,` 后增加：

```ts
        feeCents: row.feeCents,
        payoutCents: row.payoutCents,
```

- [ ] **Step 2: 检查 admin-withdrawals 服务测试**

Run: `grep -n "amountCents" apps/api/src/admin-withdrawals/*.spec.ts`
如果有 `toEqual` 整体对象断言，补上 `feeCents`、`payoutCents`；如果只断言部分字段，保持不变。

- [ ] **Step 3: Admin 页面新增两列**

在 `apps/admin/src/views/Withdrawals.vue` 的 `金额` 列之后插入：

```vue
      <el-table-column label="手续费" width="110">
        <template #default="{ row }">
          <span class="text-secondary">{{ yuan(row.feeCents) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="到账金额" width="120">
        <template #default="{ row }">
          <span class="text-secondary">{{ yuan(row.payoutCents) }}</span>
        </template>
      </el-table-column>
```

`yuan()` 已存在，无需新增工具函数。

- [ ] **Step 4: Admin 类型检查**

Run: `cd apps/admin && pnpm type-check`
Expected: 通过。

---

### Task 6: 小程序提现页

**Files:**
- Modify: `apps/mp/src/utils/withdrawal.ts`
- Modify: `apps/mp/src/pages/mine/withdraw.vue`

这里包含你之前未提交的改动：提示文案与 `placeholder` 残留代码。本任务会保留文案方向（手续费说明），改为与规格一致的最终文案，并删除残留代码。

- [ ] **Step 1: 修改 `utils/withdrawal.ts` 的下限文案**

- `validateAmountCents` 中 `"单笔至少 0.1 元"` 改为 `"单笔至少 1 元"`。
- `ERROR_TEXT[WithdrawalErrorCode.AmountTooSmall]` 同样改为 `"单笔至少 1 元"`。

- [ ] **Step 2: 修改 `withdraw.vue` 的 `<script>` 部分**

1. 从 `@activity/shared` 导入增加 `withdrawFeeCents`、`withdrawPayoutCents`：

```ts
import {
  WITHDRAW_MAX_CENTS,
  WITHDRAWAL_STATUS_LABEL,
  WithdrawalStatusCode,
  withdrawFeeCents,
  withdrawPayoutCents,
  type WithdrawalItem,
} from "@activity/shared";
```

2. 把 `placeholder` 计算属性替换为静态值（删除残留的不可达代码）：

```ts
const placeholder = "请输入提现金额";
```

3. 在 `withdrawingDisplay` 之后新增预览计算（金额合法时才显示）：

```ts
/** 输入金额合法（1 ～ 1999.99 元）时的手续费与到账预览；服务端为准 */
const preview = computed(() => {
  const cents = parseYuanToCents(amountInput.value);
  if (cents === null || cents < WITHDRAW_MIN_CENTS || cents > WITHDRAW_MAX_CENTS) {
    return null;
  }
  return {
    feeCents: withdrawFeeCents(cents),
    payoutCents: withdrawPayoutCents(cents),
  };
});
```

导入中补 `WITHDRAW_MIN_CENTS`。

4. `toRow` 不变（`...rest` 已包含 `feeCents`、`payoutCents`）。

- [ ] **Step 3: 修改 `withdraw.vue` 的模板**

把原有 `<text class="hint">` 段替换为：

```vue
      <text v-if="preview" class="preview">
        手续费 ¥{{ formatYuan(preview.feeCents) }}，预计到账 ¥{{ formatYuan(preview.payoutCents) }}
      </text>
      <text class="hint">
        提现手续费为提现金额的 6‰，最低 0.1 元；到账金额 = 提现金额 − 手续费。
        <br>
        单笔提现 1 ～ 1999.99 元
      </text>
```

在 `.hint` 样式之后新增 `.preview` 样式：

```scss
.preview {
  display: block;
  padding: 0 0 8rpx;
  font-size: 24rpx;
  color: $ed-color-brand-strong;
}
```

5. 记录卡片（`v-for="item in rows"`）中，在 `row-meta` 时间行之后插入：

```vue
        <text v-if="item.feeCents > 0" class="row-meta">
          手续费 ¥{{ formatYuan(item.feeCents) }} · 到账 ¥{{ formatYuan(item.payoutCents) }}
        </text>
```

- [ ] **Step 4: 小程序类型检查**

Run: `cd apps/mp && pnpm type-check`
Expected: 通过（若 `vue-tsc` 报与本次无关的既有错误，记录后比对基线，不扩大范围）。

---

### Task 7: 文档状态与路线图

**Files:**
- Modify: `docs/adr/0023-withdrawal-fee-and-settlement-fee-removal.md`（状态）
- Modify: `docs/superpowers/specs/2026-12-04-withdrawal-fee-design.md`（状态）
- Modify: `docs/roadmap.md`（P2-提现条目）
- Modify: `docs/adr/README.md`（0023 状态）

- [ ] **Step 1: 更新状态**

- ADR-0023 的 `状态` 在代码与自动化验证完成后改为 `Implemented`；`README.md` 索引同步。
- 设计规格状态改为 `Implemented（代码与自动化测试已完成；DB 集成与小程序手测待执行）`。
- `docs/roadmap.md` 中「提现手续费与结算抽成取消」条目改为 `[x]`，并注明「DB 集成与小程序手测待执行」。

- [ ] **Step 2: 检查文档链接**

Run: `grep -rn "2026-12-04-withdrawal-fee-design\|0023-withdrawal-fee" docs | head -20`
Expected: 链接路径存在，文件名与引用一致。

---

### Task 8: 全量验证

- [ ] **Step 1: 构建 shared**

Run: `pnpm --filter @activity/shared build`
Expected: 成功。

- [ ] **Step 2: API 单元测试**

Run: `cd apps/api && pnpm test`
Expected: 与基线相比，新增的 `withdrawal-fee.spec.ts`、`fee.spec.ts` 通过；`withdrawal.rules.spec.ts` 通过；DB 相关文件仍因无 Postgres 失败，失败集合与基线（6 个文件）一致，不新增失败。

- [ ] **Step 3: API 类型检查**

Run: `cd apps/api && pnpm type-check`
Expected: 通过。

- [ ] **Step 4: Admin 与 小程序类型检查**

Run: `cd apps/admin && pnpm type-check` 与 `cd apps/mp && pnpm type-check`
Expected: 与改动相关的错误为 0。

- [ ] **Step 5: DB 集成（若可用）**

若本机 Postgres 可启动（`DATABASE_URL` 指向可连接的库），执行：

Run: `cd apps/api && pnpm exec prisma migrate deploy && pnpm test`
Expected: `settlement.service.spec.ts`、`withdrawals.service.spec.ts` 等 DB 集成用例通过。

若不可用，在最终汇报中明确写出「DB 集成未执行」。

- [ ] **Step 6: 手测清单（人工）**

- 小程序提现页：输入 0.5 元提示“单笔至少 1 元”；输入 1 元预览手续费 0.10 元、到账 0.90 元；输入 100 元预览 0.60 元 / 99.40 元。
- 提现记录卡片显示手续费与到账。
- Admin 提现列表显示手续费与到账列。
