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
3. **按关单开始时的 `confirmed` 报名写入任务，落到最终状态才发送。** 进入 `closing` 时批量写入（`createMany` + `updateMany`，并在同一事务内收回该活动名单外的陈旧 `pending` 任务）。运营下架和草稿直接取消只在操作成功后写入；运营下架已过 `endAt` 的活动不写入，重试时收件人包含首轮已退款成功（`activity_closed`）的报名。`closing` 期间不调用微信。ADR-0019 决策 6 的「不发订阅消息」改为：退款中不调用微信；本通知等到 `draft` / `cancelled` / `removed` 再发。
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
