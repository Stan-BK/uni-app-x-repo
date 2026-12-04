# ADR-0019: 活动关单中间态（退款中 `closing`）

- **状态：** Implemented
- **日期：** 2026-12-02
- **关联：** roadmap P1-6、PRD D-06、[ADR-0005](./0005-activity-lifecycle-and-model.md)、[ADR-0014](./0014-paid-registration-and-settlement.md)、[ADR-0010](./0010-backend-ops-stack.md)
- **设计规格：** [活动关单中间态](../superpowers/specs/2026-12-02-activity-closing-state-design.md)

## 背景

所有者「退回草稿」与「取消活动」目前是同步操作：先对全部已支付报名退款，再改 `lifecycle`。只要有一笔微信退款未成功，接口就返回 409，活动仍是 `published`，但已退成功的报名已经取消且不会回滚。结果是：活动对外仍可报名、状态与资金不一致，所有者只能反复手点重试。

目标是：**退回草稿或取消后，该活动全部已支付订单必须退款成功**，且这段时间活动不能再接收新报名与新支付。约束：不引入 Redis / MQ（ADR-0010）；退款单本身已有 `processing / failed` 与同一 `outRefundNo` 重试语义（ADR-0014）。

## 决策

1. **新增生命周期 `closing`（退款中）。** 枚举变为 `draft | published | closing | cancelled | removed | ended`。`closing` 表示活动已被所有者关闭，正在等待退款全部达成。

2. **新增 `Activity.closeTarget`（`draft | cancelled`）。** 仅 `closing` 时有值，记录退款完成后的最终落点：退回草稿 → `draft`，取消活动 → `cancelled`。`cancelReason` 在请求时就写入。不引入 `unpublishing / cancelling` 两个独立枚举。

3. **状态迁移。** 只允许：`published → closing(closeTarget)`，`closing → closeTarget`。`closing` 无回滚路径，不可编辑、发布或再次退回/取消。草稿取消（`draft → cancelled`）无已支付单，行为不变，不经过 `closing`。

4. **请求内尽力一轮，扫描兜底。** `unpublish` / `cancel` 先在锁活动行的事务内把 `published` 条件更新为 `closing` 并提交，再在同一请求内执行一轮关单（关未支付单、退已支付单、取消免费报名）。全部成功则直接落最终状态并返回；有退款未完成则返回 `closing`（HTTP 200，不再抛 409）。API 单进程每分钟扫描 `closing` 活动，用同一幂等关单逻辑重试，直到完成。

5. **完成条件。** 该活动下没有 `pending` 支付单，且没有「已支付且退款未成功」的订单。满足后才把 `closing` 改为 `closeTarget`。

6. **`closing` 期间的限制。** 拒绝新报名、新支付、再次拉起支付（错误码 `ACTIVITY_CLOSING`）；公开列表不展示，公开详情与 `cancelled` 一样返回无正文错误态；参与者不可主动取消报名、不可签到；所有者只读；退款中不调用微信发送订阅消息。`activity_cancelled` 任务可在进入 `closing` 时写入，但须等到落到 `draft` / `cancelled` / `removed` 才发送，见 [ADR-0025](./0025-activity-cancel-subscribe-message.md)。

7. **结算不处理 `closing`。** 结算判定与扫描都排除 `closing`，避免 `endAt` 已过的 `closing(target=draft)` 被误结算。`closeTarget=cancelled` 落到 `cancelled` 后，按 ADR-0014 照常结算；`closeTarget=draft` 落到 `draft` 后不结算（ADR-0014 决策 4 不变）。

8. **长期失败不回滚。** 不提供回滚到 `published` 的入口，也不加「所有者手动重试」按钮。运营后台活动列表增加「退款中」状态与筛选，并显示未完成退款笔数，供人工排查。

9. **运营下架（`removed`）本次不改。** 仍保持同步：`closeActivity` 抛错则下架失败（409）。如需同样走 `closing`，另开决策。

## 备选方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 单一 `closing` + `closeTarget`（本决策） | 枚举只加一个；展示与拦截逻辑只写一份 | 多一个可空字段 |
| `unpublishing` / `cancelling` 两个枚举 | 不加字段 | 各处判断写两遍，展示分支翻倍 |
| 仅扫描推进（请求只置 `closing`） | 实现简单 | 常见情形（退款很快成功）也要等一分钟 |
| 保持同步，失败时回滚 | 无新状态 | 微信退款不可撤销，无法回滚已成功的退款 |
| 允许 `closing` 回滚到 `published` | 所有者可反悔 | 已退款的报名不能恢复，一致性复杂 |

## 后果

- 正面：退款失败不再造成「活动仍上架、报名已取消」的半成品；`closing` 期间对外立即关闭；失败可由扫描自动补完；结算口径不变。
- 负面 / 跟进：多一个状态与字段；小程序、运营后台与公开接口都要识别 `closing`；`closeActivity` 抽出不抛错的 `tryCloseActivity`，并补上「无 pending 支付单」的完成判断，该判断会同时作用于运营下架路径；退款长期失败需要人工介入。
- 实现完成后将本 ADR 改为 `Implemented`，并在 ADR-0005 / ADR-0014 的决策处补指向。

## 实现备注

- 涉及目录：`packages/shared`（枚举、错误码）、`apps/api`（Prisma migration、`activities`、`registrations`、`public-activities`、`settlement`、`admin-activities`、新增关单扫描）、`apps/mp`（组织者列表/详情、我的报名）、`apps/admin`（活动列表）。
- 验收要点：全部退成功直接落最终态；部分失败返回 `closing` 并由扫描补完；`closing` 拒绝报名/编辑/再次取消；`closing` 不被结算；运营下架行为不变。
- 实际实现：进入 `closing` 用条件 `updateMany`（不加显式行锁）；订阅消息发送侧本就只发 `published`，关单完成时统一作废 pending job。
- 实现期间补强：微信 `close` 对 `ORDER_NOT_EXIST` / `ORDERCLOSED` 视为已关闭（否则从未在微信落单的 `pending` 单会让活动永久卡在 `closing`）；预支付写库要求订单仍为 `pending`，否则关掉刚建的微信单并返回 `ACTIVITY_CLOSING`；退款失败回写不覆盖已成功；钱包「待结算」排除 `closing`；报名预检、免费取消、运营下架最终写入均感知 `closing`。
- 已知残余风险（不阻塞，列入后续）：`tryCloseActivity` 判定完成与落终态之间、以及晚到的微信支付回调（`confirmPaid` 允许 `closed → paid`）之间存在毫秒级窗口，极端情况下活动落 `draft`/`cancelled` 后才出现已支付单；现有手段是微信关单后无法再付款，故概率极低。若需彻底消除，需在 `confirmPaid` 与落终态处对活动行加互斥锁并为晚到支付补退款，应另起 ADR。
- 已知旧问题（已修复，2026-12-04）：`closing → draft` 重新发布后，旧的已签到报名再次报名时未清空 `checkedInAt` / `checkedInByUserId`。根因是复用 `cancelled` 报名行的两处写入（免费 `confirmFreeRegistration`、收费 cancelled → `pending_payment`）只清了 `cancelledAt`。现两处同一次更新里一并置空，约定记入 [ADR-0017](./0017-activity-check-in.md) 修订，`registrations.service.spec.ts` 增加免费 / 收费各一条回归测试。支付回调路径只处理 `pending_payment` 行，已被上述重置覆盖，未改。
- 手工验收（微信开发者工具 + 测试商户号）与带 `DATABASE_URL` 的 `settlement` 集成测试已于 2026-12-04 验证通过。
