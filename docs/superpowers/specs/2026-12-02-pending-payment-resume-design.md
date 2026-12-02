# 待支付报名续付入口设计

日期：2026-12-02
范围：apps/mp（小程序端）；不改 apps/api 业务规则
关联：[ADR-0014](../../adr/0014-paid-registration-and-settlement.md)（待支付占名额、未过期复用同一支付单）

## 1. 问题

收费活动占用最后一个名额后，用户拉起支付但未完成支付并退出：

1. 活动详情页的 `displayStatus` 因 `pending_payment` 占座变为 `full`，CTA 显示「名额已满」且禁用。
2. 详情页 `loadMyRegistration` 只查 `status=confirmed`，不识别用户自己的待支付报名，没有续付分支。
3. 「我的报名」页有「去支付」按钮，但该页仅在 dirty 标记或首次加载时刷新。注册页支付取消/失败时不标记 dirty，已加载过的列表不会出现新的待支付记录。

后端已支持续付：未过期的 `pending_payment` 再次报名时，`RegistrationsService.create` 直接返回 `paid_prepare`，复用同一 `PaymentOrder`。问题只在前端。

## 2. 目标

- 用户在详情页即使活动满员，也能看到并点击「继续支付」，回到同一笔未过期的待支付单。
- 「我的报名」在支付取消/失败后再次进入时能看到待支付记录。
- 续付逻辑只有一份实现，详情页与「我的报名」共用。

## 3. 非目标

- 不改公开详情的 `displayStatus` 计算（仍按占名额计满，见 `public-activities.service.spec.ts`「pending_payment occupies last seat」）。
- 不改后端接口、ADR-0014 的占名额与关单规则。
- 不做提现、退款流程变更。

## 4. 设计

### 4.1 共享续付工具（`apps/mp/src/utils/registration-payment.ts`）

新增 `payExistingRegistration({ activityId, name, phone })`：

1. 调用 `createRegistration`（服务端对未过期待支付单返回 `pay`，已确认则直接返回成功）。
2. 已确认 → `paid`；无 `pay` → `unavailable`。
3. 拉起微信支付：取消 → `cancel`；失败 → `fail`。
4. 成功后 `syncAfterPaymentSheet`：已确认 → `paid`，否则 → `pending_confirm`。

新增 `toastForPayOutcome(outcome)`，返回统一的 toast 文案与图标，供两页复用。

### 4.2 活动详情页（`apps/mp/src/pages/activity/detail.vue`）

- 新增 `pendingRegistration`：`listMyRegistrations({ activityId, status: "pending_payment", pageSize: 1 })`，与已有 `confirmed` 查询并行，在 `load` 与 `onShow` 时刷新。
- 新增 `canContinuePay`：存在待支付报名、未已报名，且 `displayStatus` 不为 `ended` / `closed`。注意：此处允许 `full`。
- `ctaEnabled = canRegister || canContinuePay`；`ctaText` 在 `alreadyRegistered` 之后、其它状态之前判断 `canContinuePay` → 「继续支付」。
- `onCta`：`canContinuePay` 时走续付（登录后调用 `payExistingRegistration`，结束后刷新详情与待支付状态，并 `markMinePageDirty()`）；否则保持原有跳转注册页逻辑。
- 「+」占位槽仍仅在 `canRegister` 时显示。

### 4.3 注册页（`apps/mp/src/pages/register/index.vue`）

`createRegistration` 成功返回后立即 `markMinePageDirty()`，无论后续支付成功、取消或失败。服务端状态此时已变化（待支付记录已创建），「我的报名」需要刷新。

### 4.4 我的报名（`apps/mp/src/pages/mine/registrations.vue`）

`onPay` 改为调用 `payExistingRegistration`，按 outcome 用 `toastForPayOutcome` 提示，随后 `loadRegistrations({ silent: true })`。行为与原逻辑一致，仅去掉重复代码。

## 5. 错误处理

- `createRegistration` 抛错（如名额异常、活动已截止）：详情页与「我的报名」都通过 `ApiError.message` 提示，不改变已有待支付记录。
- 支付取消：保留待支付记录，详情页与「我的报名」都可再次续付。
- 支付失败或结果待确认：同上，文案沿用 `REGISTRATION_PAYMENT_PENDING_CONFIRM_TOAST`。
- 续付时后端若因截止/关闭拒绝，前端提示服务端消息，不做本地猜测。

## 6. 测试与验证

- 后端无改动，现有 `registrations.service.spec.ts`「reuses unexpired pending_payment」覆盖服务端续付路径，本次不新增。
- 小程序端无单元测试框架，验证方式：
  - `pnpm --filter @activity/mp type-check`
  - 手动联调：收费活动占满最后一名额 → 拉起支付后取消 → 详情页显示「继续支付」；进入「我的报名」可看到「去支付」；两处续付都能再次拉起支付。
