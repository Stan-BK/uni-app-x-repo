# 提现手续费与结算抽成取消设计规格

- **日期：** 2026-12-04
- **状态：** Implemented（代码、自动化测试、DB 集成与小程序手测均已完成，2026-12-04 验证通过）
- **实现计划：** [提现手续费实现计划](../plans/2026-12-04-withdrawal-fee.md)
- **关联：** [ADR-0023](../../adr/0023-withdrawal-fee-and-settlement-fee-removal.md)、[ADR-0014](../../adr/0014-paid-registration-and-settlement.md)、[ADR-0020](../../adr/0020-publisher-withdrawal.md)、[发布者提现设计](./2026-12-02-publisher-withdrawal-design.md)、[钱包明细与待结算设计](./2026-11-11-wallet-ledger-and-pending-design.md)

## 1. 目标与范围

把平台收入从「结算时按活动抽成」改为「提现时按千分之六收取手续费」。

**范围内：**

- 结算净额不再扣除 `platformFeeBps`（结算入账与待结算预估同步）。
- 提现发起时计算手续费与到账金额，并快照到提现单。
- 微信商家转账金额改为到账金额。
- 单笔提现下限由 0.1 元改为 1 元。
- 小程序提现页展示手续费与到账金额；Admin 提现列表展示手续费与到账金额。

**范围外：**

- 不改余额模型（发起即扣减，失败全额退回）。
- 不新增流水类型，不拆分流水。
- 不删除 `Activity.platformFeeBps` 字段。
- 不追溯修改已写入的结算单与入账流水。
- 不改变提现状态机与微信回调/查单逻辑。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 手续费承担方式 | 从提现金额中扣除：余额扣 `amountCents`，到账 `payoutCents = amountCents − feeCents` |
| 费率 | 千分之六（6‰） |
| 舍入 | 四舍五入到分（半数向上） |
| 最低手续费 | 10 分（0.1 元） |
| 单笔提现范围 | 100 ～ 199999 分（1.00 ～ 1999.99 元） |
| 失败 / 过期 / 撤销 | 全额退回 `amountCents`，手续费不收 |
| 结算抽成 | 取消；净额 = 实收 − 已退 |
| `Activity.platformFeeBps` | 保留字段，停止读取，不迁移删除 |
| 微信商家转账费用 | 无 |

## 3. 计费规则

### 3.1 公式

```text
feeCents    = max(10, floor((amountCents × 6 + 500) / 1000))
payoutCents = amountCents − feeCents
```

`floor((x + 500) / 1000)` 等价于对 `x / 1000` 做半数向上的四舍五入，全程整数运算，避免浮点误差。

### 3.2 示例

| 输入金额（分） | 输入金额 | 手续费（分） | 手续费 | 到账（分） | 到账 |
| --- | --- | --- | --- | --- | --- |
| 100 | 1.00 元 | 10 | 0.10 元（最低） | 90 | 0.90 元 |
| 1000 | 10.00 元 | 10 | 0.10 元（最低） | 990 | 9.90 元 |
| 1667 | 16.67 元 | 10 | 0.10 元（最低） | 1657 | 16.57 元 |
| 1668 | 16.68 元 | 10 | 0.10 元（最低） | 1658 | 16.58 元 |
| 10000 | 100.00 元 | 60 | 0.60 元 | 9940 | 99.40 元 |
| 100250 | 1002.50 元 | 602 | 6.02 元（半数向上） | 99648 | 996.48 元 |
| 199999 | 1999.99 元 | 1200 | 12.00 元 | 198799 | 1987.99 元 |

最低手续费生效的范围：按比例算出的手续费四舍五入后不足 10 分的金额，即 `amountCents ≤ 1583`（15.83 元及以下），手续费恒为 0.1 元。从 1584 分起，按比例算出的结果本身就是 10 分，与最低值一致。

### 3.3 金额约束

- 输入金额必须为整数分，`100 ≤ amountCents ≤ 199999`。
- `amountCents ≤ availableCents`。
- `amountCents ≥ 100` 时，`feeCents ≤ max(10, 0.6% × amountCents + 0.5)`，因此 `payoutCents` 恒 ≥ 90 分，满足微信单笔最低 10 分的要求。
- `payoutCents ≤ amountCents ≤ 199999`，满足微信单笔上限。

## 4. 数据模型

### 4.1 Prisma

`Withdrawal` 新增两列：

```prisma
model Withdrawal {
  // ... 既有字段不变
  amountCents    Int   // 提现金额：余额扣减额，与 ADR-0020 语义一致
  feeCents       Int   @default(0)  // 手续费，发起时确定
  payoutCents    Int   @default(0)  // 到账金额 = amountCents − feeCents，即微信转账金额
  // ...
}
```

### 4.2 迁移

```sql
ALTER TABLE "Withdrawal"
  ADD COLUMN "feeCents"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "payoutCents" INTEGER NOT NULL DEFAULT 0;

-- 迁移前发起的提现单没有手续费，到账金额即提现金额
UPDATE "Withdrawal" SET "payoutCents" = "amountCents";
```

- 不加 CHECK 约束（与现有 `amountCents` 一致，由服务层保证）。
- `Withdrawal` 上不新增索引。

### 4.3 结算相关

- `ActivitySettlement.platformFeeBps`、`feeCents` 字段保留（历史快照）。新写入时均为 0。
- `Activity.platformFeeBps` 保留，不再读取。

### 4.4 shared（`packages/shared/src/withdrawal.ts`）

新增常量与纯函数：

```ts
/** 提现手续费千分比 */
export const WITHDRAW_FEE_PERMILLE = 6;
/** 单笔最低手续费（分） */
export const WITHDRAW_FEE_MIN_CENTS = 10;
/** 单笔提现下限（分）：1 元。ADR-0023 决策 4 */
export const WITHDRAW_MIN_CENTS = 100;
/** 单笔提现上限（分）：1999.99 元，保持不变 */
export const WITHDRAW_MAX_CENTS = 199999;

/** 手续费（分），整数运算，半数向上 */
export function withdrawFeeCents(amountCents: number): number;
/** 到账金额（分） */
export function withdrawPayoutCents(amountCents: number): number;
```

`WithdrawalItem` 新增 `feeCents`、`payoutCents`。`AdminWithdrawalRow` 同步新增。

`WITHDRAW_MIN_CENTS` 由 10 改为 100。该常量同时被 API 校验与小程序校验引用，改动后两端同时生效。

## 5. 余额与流水规则

- 发起：事务内锁账户，校验 `amountCents ≤ availableCents`，扣减 `amountCents`，写 `withdrawal_debit`（`availableDeltaCents = −amountCents`），插入 `creating` 提现单（`amountCents`、`feeCents`、`payoutCents` 同时写入）。
- 失败 / 过期 / 撤销：退回 `amountCents`，写 `withdrawal_refund`（`availableDeltaCents = +amountCents`）。手续费不退，也不额外产生流水。
- 成功：不写流水，手续费已在发起时由平台「留存」（即余额中未退回的差额）。
- `withdrawingCents` 仍按 `amountCents` 汇总。这与余额扣减口径一致，不按到账金额汇总。
- `pendingCents` 语义不变，只是公式去掉了抽成。

## 6. 结算规则

### 6.1 净额

```text
collectedCents = grossCents − refundedCents
netCents       = collectedCents            // 不再扣除抽成
feeCents       = 0                         // 写入结算单时保留字段，值为 0
```

### 6.2 影响范围

- `apps/api/src/settlement/fee.ts`：`settlementAmounts` 去掉 `platformFeeBps` 参数，固定返回 `feeCents: 0`、`netCents = collectedCents`。
- `settlement.service.ts`：
  - `loadPendingRows` 不再 `select` 与使用 `platformFeeBps`。
  - `settleActivity` 写入 `platformFeeBps: 0`、`feeCents: 0`。
  - 结算入账与待结算使用同一公式。
- 已写入的 `ActivitySettlement` 与 `LedgerEntry` 不改。
- 活动详情、Admin 活动页均不展示抽成，无需改动。

### 6.3 对用户可见的变化

- 「待结算」金额对所有未结算收费活动立即增加（抽成部分不再扣）。
- 已入账的历史结算不变。

## 7. API

| 方法 | 路径 | 变化 |
| --- | --- | --- |
| POST | `/me/withdrawals` | 请求体不变（`amountCents` 为提现金额）。响应新增 `feeCents`、`payoutCents`。金额下限校验改为 100 分 |
| GET | `/me/withdrawals` | 每条新增 `feeCents`、`payoutCents` |
| GET | `/me/withdrawals/:id` | 同上 |
| GET | `/admin/withdrawals` | 每行新增 `feeCents`、`payoutCents` |

错误码不变。`WITHDRAW_AMOUNT_TOO_SMALL` 的阈值改为 1 元。

## 8. 微信转账

- `WechatTransferPort.createBill` 的 `amountCents` 参数传入 `payoutCents`，而不是 `amountCents`。
- `outBillNo`、`requestId`、回调与查单逻辑不变。
- 若查单结果返回金额字段，应与 `payoutCents` 一致。

## 9. 小程序

`apps/mp/src/pages/mine/withdraw.vue`：

- 文案：`提现手续费为提现金额的千分之六，最低 0.1 元；到账金额 = 提现金额 − 手续费。单笔提现 1 ～ 1999.99 元。`
- 输入金额合法后，实时显示「手续费 X 元，预计到账 Y 元」。
- 金额校验：下限 1 元，上限 `min(1999.99, 可用余额)`，与服务端一致。
- 清理 `placeholder` 计算属性中提前 `return` 导致不可达的残留代码（当前未提交的改动中存在）。
- 提现记录卡片展示「提现 X 元 · 手续费 Y 元 · 到账 Z 元」。旧记录 `feeCents = 0` 时只展示提现金额。

`apps/mp/src/utils/withdrawal.ts`：

- `validateAmountCents` 与 `ERROR_TEXT` 中「单笔至少 0.1 元」改为「单笔至少 1 元」。
- 手续费计算直接复用 `@activity/shared` 中的 `withdrawFeeCents`，不在前端重复实现。

`apps/mp/src/pages/mine/wallet.vue`：

- 无需改动。流水仍显示「提现 −¥X」，与余额变化一致。

## 10. Admin

`apps/admin/src/views/Withdrawals.vue`：

- 列表新增「手续费」「到账金额」两列。
- 金额格式化沿用 `apps/admin/src/utils/format.ts`。

## 11. 文档同步

- `docs/adr/0023-...md`：本次新增，状态 Implemented。
- `docs/adr/0014-...md`：决策 5 中「平台抽成」改为注明「已由 ADR-0023 取消」。
- `docs/adr/0020-...md`：
  - 决策 3 的金额下限改为 1 元，注明由 ADR-0023 修订。
  - §10「手续费」一项标注为已关闭。
  - 「手续费政策须以微信官方费率为准」改为注明「微信无费用，平台手续费见 ADR-0023」。
- `docs/superpowers/specs/2026-12-02-publisher-withdrawal-design.md`：§2「手续费」行与 §10「微信对该产品的手续费政策」改为注明已由 ADR-0023 / 本规格关闭。
- `docs/adr/README.md`：新增 0023 索引行。
- `docs/roadmap.md`：P2-提现 增加一项「提现手续费（千分之六）与结算抽成取消」，并在完成后勾选。

## 12. 测试

### 12.1 shared（纯函数）

- `withdrawFeeCents`：100、1000、1667、1668、10000、100250、199999 分；另测半数向上（100250 → 602）与最低 10 分生效区间。
- `withdrawPayoutCents = amount − fee`，且 payout ≥ 90。
- 下限常量为 100，上限为 199999。

### 12.2 api — 提现服务（mock 端口）

- 发起后余额扣 `amountCents`，`withdrawal_debit` 金额为 `−amountCents`。
- 提现单写入 `feeCents`、`payoutCents`。
- 微信 `createBill` 参数的 `amountCents` 等于 `payoutCents`。
- 99 分及以下拒绝（`WITHDRAW_AMOUNT_TOO_SMALL`），100 分允许。
- 失败 / 撤销 / 过期：退回 `amountCents`，不多不少。
- 现有 `withdrawals.service.spec.ts` 中依赖 10 分下限的用例需更新。

### 12.3 api — 结算

- `settlementAmounts`：无论 `platformFeeBps` 是多少，`netCents = collectedCents`。
- `settleActivity`：写入结算单 `platformFeeBps = 0`、`feeCents = 0`，入账金额 = 实收 − 已退。
- `getWallet` 与 `listPending`：待结算预估使用新公式。
- 现有 `settlement.service.spec.ts`、`settlement.pending.spec.ts`、`fee.spec.ts` 中以 `platformFeeBps: 1000` 为前提的用例需更新为新口径。
- DB 集成（沿用 `describeDb`）：迁移后已有提现单 `payoutCents = amountCents`、`feeCents = 0`。

### 12.4 小程序与 Admin

- 手测：输入 0.5 元 / 1 元 / 100 元 / 1999.99 元，核对手续费与到账金额展示；提现后记录卡片信息正确。
- 构建：`mp-weixin` 与 `admin` 构建通过。

### 12.5 验收

- 结算后净额 = 实收 − 已退，与待结算预估一致。
- 提现 100 元：余额减少 100 元，微信收到 99.40 元，记录卡片显示手续费 0.60 元。
- 提现失败：余额退回 100 元，无手续费流水。
- 0.5 元输入被拒绝，1 元输入通过。

## 13. 上线与风险

- 迁移为纯加列 + 回填，可在线执行。
- 上线后，已有未结算收费活动的待结算金额会增加，属于产品预期，需在发布说明中提醒运营。
- 已入账结算与已完成提现不受影响。
- ADR-0020 中的人工验收（真实转账、商户号开通、`notify_url` 联调）已于 2026-12-04 完成。本次变更未改变这些前置。

## 14. 开放问题

无阻塞项。
