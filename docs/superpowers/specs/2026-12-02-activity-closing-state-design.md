# 活动关单中间态（退款中）设计规格

- **日期：** 2026-12-02
- **状态：** Implemented
- **关联：** [ADR-0019](../../adr/0019-activity-closing-state.md)、[ADR-0005](../../adr/0005-activity-lifecycle-and-model.md)、[ADR-0014](../../adr/0014-paid-registration-and-settlement.md)、[收费报名与结算设计](./2026-10-24-paid-registration-and-settlement-design.md) §5.4 / §5.5 / §6
- **范围：** 所有者「退回草稿」与「取消活动」两条路径。运营下架（`removed`）不改。

## 1. 问题

`ActivitiesService.unpublish` / `cancel` 先调 `closeActivity` 再改 `lifecycle`。`closeActivity` 逐笔退款，只要仍有未成功退款就抛 409。后果：

- 已退成功的报名已取消，活动仍是 `published`，仍可被报名、支付。
- 退款不可撤销，无法回滚。
- 所有者只能重复点击，没有「正在退款」的反馈。

目标：退回草稿或取消后，**该活动全部已支付订单退款成功**才算完成；退款进行期间活动对外立即关闭。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 建模 | 单一生命周期 `closing` + `closeTarget`（`draft` / `cancelled`） |
| 推进 | 请求内先尽力退一轮；未完成则返回 `closing`，由每分钟扫描继续 |
| 期间限制 | 拒绝新报名/支付；公开不可见；参与者不可取消或签到；所有者只读 |
| 长期失败 | 一直重试，不回滚；运营后台可见并可筛选 |
| 运营下架 | 本次不改，仍同步 |

## 3. 数据模型

| 项 | 内容 |
| --- | --- |
| `ActivityLifecycle` | 增加 `closing` |
| `ActivityCloseTarget` | 新 Prisma 枚举：`draft`、`cancelled` |
| `Activity.closeTarget` | `ActivityCloseTarget?`，仅 `closing` 时非空；落最终态时置空 |
| `cancelReason` | 取消活动时在进入 `closing` 的同一次更新里写入 |
| shared | `ActivityLifecycleStatus.Closing`；新增 `ActivityCloseTarget`；`PublicActivityErrorCode.Closing = "ACTIVITY_CLOSING"`；`RegistrationErrorCode.ActivityClosing = "ACTIVITY_CLOSING"` |
| 迁移 | 一个 migration：加枚举值、加枚举类型、加可空列。无回填 |

## 4. 状态机

```
published ──退回草稿──▶ closing(draft)     ──完成条件满足──▶ draft
published ──取消活动──▶ closing(cancelled) ──完成条件满足──▶ cancelled
draft     ──取消活动──▶ cancelled          （无已支付单，不经 closing）
published ──运营下架──▶ removed            （同步，不变）
```

`closing` 不可发布、编辑、再次退回、取消，也无回滚。

### 完成条件

同时满足：

1. 该活动下没有 `pending` 支付单（关单失败的单会留在 `pending`，必须等关掉）。
2. 没有「`paid` 且退款不是 `succeeded`」的支付单。

免费活动、没有任何支付单的活动，两条天然满足。

## 5. 流程

### 5.1 `unpublish` / `cancel`

1. `requireOwnedActivity`。
2. 校验 `lifecycle` 与时间：
   - `unpublish`：必须 `published`，且未按时间结束。错误信息不变。
   - `cancel`：必须 `draft` 或 `published`，且未按时间结束。
3. 分支：
   - `cancel` 且当前为 `draft`：条件更新 `draft → cancelled`（`updateMany where lifecycle = draft`），返回，不经 `closing`。
   - 否则条件更新 `published → closing`（`updateMany where lifecycle = published`），写 `closeTarget`（`cancel` 另写 `cancelReason`）。`count = 0` 说明被并发抢先，返回 409。
4. 调用 `finishClosing(id)`：`registrationCancel.tryCloseActivity(id)`（见 §6）。
5. 若 `complete`：条件更新 `closing → closeTarget`（`updateMany where lifecycle = closing`，同时清空 `closeTarget`），返回最终态活动。
6. 否则返回 `closing` 的活动（HTTP 200）。

并发：条件 `updateMany` 本身会对活动行加写锁，与 `registrations.service.lockActivity` 的 `FOR UPDATE` 互斥，所以不需要额外的显式锁。进入 `closing` 提交后，报名侧在持锁读到 `lifecycle` 时一律拒绝；提交前已创建的待支付单由 `tryCloseActivity` 关掉。同一活动只有一个请求能进入 `closing`，第二个请求读到 `closing`，按 §3 校验得 409「Only published can unpublish to draft」或「Cannot cancel from current state」。

订阅消息：发送侧（`subscribe-message.service`）本来只发 `published` 活动，`closing` 不会发送；未发 job 在关单完成时统一作废（沿用现有 `cancelPendingForActivityId`），进入 `closing` 时不需要单独作废。

### 5.2 扫描

新增 `ActivityClosingScanner`（`apps/api/src/activities`），与 `SettlementScanner` 同风格：

- 每 60 秒一轮；`NODE_ENV=test` 或 `VITEST` 时不启动。
- 查所有 `lifecycle = closing` 的活动。
- 对每个活动调用 `ActivitiesService.finishClosing(id)`：`tryCloseActivity` → 完成则条件更新到 `closeTarget`。
- 单个活动抛错只记 warn，不影响其余。
- `finishClosing` 与 5.1 第 4～6 步共用同一份代码。

### 5.3 与结算的次序

`closeTarget = cancelled`：活动落到 `cancelled` 后，现有结算扫描按 §6 规则照常结算。`closeTarget = draft`：落到 `draft` 后不结算。两种情形下，`closing` 期间都不会被结算（见 §7）。

## 6. 关单钩子

`RegistrationCancelHook` 增加：

```ts
tryCloseActivity(activityId: string): Promise<{ complete: boolean }>;
```

`PrismaRegistrationCancelHook.tryCloseActivity` 执行：

1. `paymentsService.closeUnpaidForActivity`。
2. 对「`paid` 且退款未成功」的订单逐笔 `refundPaid(id, "activity_closed")`。单笔失败不再中断整个循环，由下一轮重试。
3. 重新查询是否满足 §4 完成条件。满足则取消免费 `confirmed` 报名并作废订阅消息 job，返回 `{ complete: true }`；否则返回 `{ complete: false }`。

原 `closeActivity(activityId): Promise<void>` 保留，供运营下架使用：内部调用 `tryCloseActivity`，`complete=false` 时仍抛 `ConflictException("退款未完成，请稍后重试")`。运营下架因此新增「无 `pending` 支付单」的判断，其余行为不变。

`refundPaid` 本身不改：失败时退款单标记 `failed`，下一轮用同一个 `outRefundNo` 重试。

## 7. 受影响的现有代码

| 位置 | 现状 | 改动 |
| --- | --- | --- |
| `activities.service.ts` `update` | 只拦 `published` 与终态 | 加 `closing`：409 `Cannot edit closing activity` |
| `activities.service.ts` `publish` | 只允许 `draft` | 不改，`closing` 自然 409 |
| `activities.service.ts` `isTimeEnded` | 只对 `published` 为真 | 不改，`closing` 不按时间转 `ended` |
| `registrations.service.ts` `assertActivityOpenable` | `!== published` 统一 `ACTIVITY_NOT_OPENABLE` | `closing` 单独返回 `ACTIVITY_CLOSING` |
| `registrations.service.ts` `listMine` | 活动摘要只有 `displayStatus` | 活动摘要增加 `lifecycle`，供小程序识别 `closing` |
| `registrations.service.ts` 付费取消 | `!== published` 返回 `REGISTRATION_NOT_CANCELLABLE` | 不改，`closing` 自然拒绝 |
| `check-in.service.ts` | `!== published` 拒绝 | 不改，补测试 |
| `subscribe-message.service.ts` | 仅 `published` 发送 | 不改，补测试 |
| `public-activities.service.ts` `getById` | `cancelled`/`removed` 有显式错误码，其余非 `published` 为 404 | 加 `closing` 分支，`NotFoundException({ code: ACTIVITY_CLOSING, message: "活动已关闭" })` |
| `public-activities.service.ts` 列表 | 只查 `published` | 不改 |
| `settlement.service.ts` `settleActivity` | 仅排除 `draft` | 增加 `closing` 排除 |
| `settlement.scanner.ts` | `lifecycle: { not: draft }` | 改为 `notIn: [draft, closing]` |
| `admin-activities.service.ts` | 列表可按 `lifecycle` 过滤 | 列表项增加 `closeTarget` 与 `pendingRefundCount`（仅 `closing` 计算）；筛选自然支持 `closing` |

## 8. 小程序

- `Activity` 类型增加 `lifecycle: "closing"` 与 `closeTarget`。
- `effectiveLifecycle`：`closing` 原样返回，不转 `ended`。
- 「我的活动」：`closing` 按 `closeTarget` 归入「草稿」或「已下架」页签，卡片标签「退款中」，隐藏发布、退回、取消、编辑按钮。
- 组织者详情：`closing` 隐藏动作栏，顶部提示「退款处理中，完成后将变为草稿 / 已下架」；仍可看名单。
- 操作反馈：接口返回最终态时沿用「已退回草稿 / 已取消」；返回 `closing` 时提示「退款处理中，完成后将变为草稿 / 已下架」，页签切到对应页并刷新。
- 我的报名：活动为 `closing` 且报名已支付时，显示「退款处理中」，隐藏取消与签到入口。
- 公开详情：收到 `ACTIVITY_CLOSING` 时显示与 `cancelled` 同款的无正文错误态，文案「活动已关闭」。
- 报名 / 支付：收到 `ACTIVITY_CLOSING` 时提示「活动正在关闭，暂不可报名」。

## 9. 运营后台

- 活动列表新增「退款中」状态（`StatusPill` 用 `warn`），显示 `closeTarget` 与未完成退款笔数。
- 支持按 `closing` 筛选。
- 不增加回滚、重试、强制完成入口。

## 10. 错误与日志

- 扫描单个活动失败：warn 日志，含 `activityId`。
- 日志不写支付证书、回调原文、用户姓名与手机号（与 ADR-0014 一致）。
- `closing` 超过一定时长不自动告警，本次不做；运营靠后台列表排查。

## 11. 测试

单元 / 集成（Vitest）：

1. 全部退款成功：`unpublish` 返回 `draft`，`cancel` 返回 `cancelled`，`closeTarget` 为空。
2. 部分退款失败：返回 `closing`；退款单 `failed`；下一轮扫描补完后落最终态。
3. 并发两次 `unpublish`：只有一个进入 `closing`，另一个 409。
4. `closing` 期间：报名返回 `ACTIVITY_CLOSING`；编辑 409；再次 `unpublish` / `cancel` 409；付费取消报名拒绝；签到拒绝；公开详情返回 `ACTIVITY_CLOSING`。
5. `closing` 且 `endAt` 已过：结算扫描与 `settleActivity` 均不结算。
6. `cancelled` 落点后结算照常；`draft` 落点后不结算。
7. `tryCloseActivity`：仍有 `pending` 支付单时 `complete=false`；`closeActivity`（运营下架）在 `complete=false` 时仍抛 409。
8. 草稿取消：直接 `cancelled`，不经 `closing`。
9. 免费活动：同一请求内直接到最终态。

手工验收（微信开发者工具 + 测试商户号，已于 2026-12-04 验证通过）：对一场有已支付报名的活动「取消活动」，观察列表标签、详情提示、参与者「我的报名」，以及完成后的最终状态与钱包入账。

## 12. 不做

- 回滚到 `published`。
- 所有者手动重试按钮。
- 运营下架走 `closing`。
- `closing` 超时告警、推送通知。
- 引入 Redis / MQ。
