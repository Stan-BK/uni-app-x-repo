# 活动取消订阅消息设计规格

- **日期：** 2026-12-04
- **状态：** 已批准
- **关联 ADR：** 实现前新增 [ADR-0025](../../adr/0025-activity-cancel-subscribe-message.md)，并修订 [ADR-0015](../../adr/0015-subscribe-message.md)、[ADR-0019](../../adr/0019-activity-closing-state.md)
- **实现计划：** [docs/superpowers/plans/2026-12-04-activity-cancel-subscribe-message.md](../plans/2026-12-04-activity-cancel-subscribe-message.md)
- **关联：** [报名成功与开场提醒规格](./2026-11-02-subscribe-message-design.md)、roadmap P1-4
- **范围：** 微信一次性订阅增加「活动取消」一种。发布者取消活动、退回草稿、运营下架成功后，通知操作开始时仍为已确认的报名者。
- **不在本阶段：** 支付结果通知、退款到账通知、用户自己取消报名的通知、站内铃铛、按三种操作分不同文案、长期订阅、Redis、MQ、Admin 页面。

## 1. 目标

活动不再举办、被退回草稿或被运营下架时，已确认报名的用户能在微信里收到一条服务通知。授权失败或非微信端不能挡报名，发送失败不能让关单失败。

成功标准：

- 点报名时，在已配置模板 ID 的前提下，与现有两个模板一起申请第三个。拒绝、只同意一部分、弹窗失败都不影响报名。
- 收件人只包括该次操作开始时 `status=confirmed` 的报名（免费已确认与已支付）。不含待支付，不含用户在此之前已经自己取消的报名。
- 退回草稿、取消活动先进入 `closing`。此时只写入任务，不发送。活动落到 `draft` 或 `cancelled` 之后，由现有扫描发送。
- 运营下架、草稿直接取消：操作成功才写入任务；失败不写。这两种操作当时已经是最终状态，下一轮扫描即可发送。
- 同一报名的 `activity_cancelled` 在同一次关单中最多成功发送一次。活动再次发布、该报名再次确认、之后又被取消，可以再发一次。
- 任务尚未发出时活动已重新上架，或活动已是 `ended`：任务改为 `cancelled`，不发送。
- H5 不调微信授权。Admin 无新入口。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 通道 | 微信一次性订阅，沿用 `SubscribeMessageJob` 与进程内扫描 |
| 种类 | 新增 `activity_cancelled` |
| 触发 | 发布者取消活动、发布者退回草稿、运营下架 |
| 收件人 | 操作开始时仍为 `confirmed` 的报名。不通知主办 |
| 发送时机 | 活动生命周期已经是 `draft`、`cancelled` 或 `removed` 才发送 |
| 授权 | 报名按钮点击时与现有两个模板一次申请。模板 ID 未配置则不加入本次申请 |
| 入队 | 不在报名确认时入队。只在本节 §4 的关单快照时写入 |
| 文案 | 一个模板。`thing1` 活动名称、`date2` 活动时间、`thing3` 活动地点。不带原因，不带状态词 |
| 跳转 | `pages/mine/registrations` |
| 存储 | 不新增表，不新增报名字段。`(registrationId, kind)` 仍唯一 |
| 失败 | 与 ADR-0015 相同分级。不回滚关单，不回滚报名 |
| Admin | 不改 |

## 3. 模板与授权

### 3.1 环境变量

| 端 | 变量 |
| --- | --- |
| API | `WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED` |
| 小程序 | `VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED` |

未配置或空白：小程序的 `requestSubscribeMessage` 不包含该 ID；API 发送时该任务记 `skipped`，不重试。`miniprogram_state` 仍用现有 `WEIXIN_SUBSCRIBE_MINIPROGRAM_STATE`。

### 3.2 授权

`apps/mp/src/adapters/subscribe.ts` 在现有两个模板 ID 之后追加第三个（仅当变量非空）。微信一次最多三个模板，总数不超过三个。H5 与非微信适配层保持空操作。授权结果不上报 API。

### 3.3 字段

关键词名写死，与现有 `SUBSCRIBE_TEMPLATE_KEYWORDS` 同一处维护。三个字段都传，不多也不少。

| 语义 | 字段 | 取值 |
| --- | --- | --- |
| 活动名称 | `thing1` | `title` 去掉首尾空格，按 Unicode 码位截断到 20；空则「活动」 |
| 活动时间 | `date2` | 与报名成功相同：`yyyy年M月d日 HH:mm`（`Asia/Shanghai`）。无 `startAt` 时「时间待定」 |
| 活动地点 | `thing3` | `place` 去掉首尾空格，截断到 20；空则「地点待定」 |

跳转 `page` 固定为 `pages/mine/registrations`，不带活动 id。活动取消、下架或退回草稿后，公开详情是无正文错误态。

## 4. 何时写入任务

快照只查 `Registration.status = confirmed`。待支付、已取消都不写入。

写入语义与现有报名成功的 upsert 相同：`dueAt = now`，`status = pending`，`attemptCount = 0`，清空 `lastError` 与 `sentAt`。因此上一次关单已经 `sent`、`skipped` 或 `cancelled` 的同一报名，在下一次关单快照会重新变为待发。扫描退款的重试不得调用这次快照写入。

**批量写入。** 为避免关单事务内 O(N) 串行 upsert 超过 Prisma 交互式事务默认 5s，快照在同一 tx 内用两条批量语句完成：`createMany`（`skipDuplicates`，新建 `pending`）+ `updateMany`（对名单内已存在的任务重置为上述字段）。

**收回名单外的陈旧 pending。** 写快照前，同一 tx 内先把该活动下 `status = pending`、`kind = activity_cancelled` 且 `registrationId` 不在本次名单内的任务改为 `cancelled`（名单为空时收回全部 pending）。否则在 60s 扫描间隔内「退回草稿 → 重新发布 → 仅部分人重新报名 → 再次关单」时，扫描器从未见过 `published`，名单外报名的旧 `pending` 会在第二次落终态后被发出。该收回不属于 `cancelPending*` 系列，后者仍排除 `activity_cancelled`。

`cancelPendingForRegistration`、`cancelPendingForActivity`、`cancelPendingForActivityId` 继续作废 `registration_confirmed` 与 `activity_starting` 的 `pending` 任务，条件中排除 `kind = activity_cancelled`。

### 4.1 退回草稿、取消已发布活动

与 `published → closing` 同一次成功更新里写入。条件更新影响行数为 0（并发抢先）时不写。

此后关单扫描可以多次退款。这些重试不再写任务。活动仍为 `closing` 时任务保持 `pending`，不发送。

### 4.2 运营下架、草稿直接取消

先记下收件人 id。操作成功并且活动已经是 `removed` 或 `cancelled` 之后再写入。操作失败（含下架因退款未完成而 409）不写。

运营下架的补充规则：

- **已结束活动不通知。** `ended` 是读时计算态（`published` 且 `endAt` 不为空且 `now >= endAt`，库里不写 `ended`），运营仍可下架。已过 `endAt` 的活动照常下架并写审计，但不采集收件人、不写任务，避免通知已经参加完的用户。「是否已结束」与发布者侧共用 `activities/activity-ended.ts`。
- **重试纳入首轮已退款成功的报名。** 下架是同步关单，收费活动首次下架时可能部分报名退款成功（变 `cancelled`，写 `Refund(reason = activity_closed, status = succeeded)`）、部分失败而 409，活动仍为 `published`；运营重试成功后，只查 `confirmed` 会漏掉前者。因此收件人为 `confirmed`，或「`cancelled` 且其支付单有 `activity_closed` 且 `succeeded` 的退款，且退款 `createdAt >= activity.publishedAt`」（`publishedAt` 为空时不加时间条件）。`publishedAt` 下限用于排除上一个「退回草稿 → 重新发布」周期里已退款、未重报的旧报名。
- **已知取舍。** 下架不进 `closing`，采集收件人与落 `removed` 之间存在毫秒级残余窗口，窗口内新报名或退报会有误差，这是 ADR-0019 决策 9 下的已知取舍，不另加锁。

ADR-0019 规定运营下架仍是同步关单，本规格不改变这条。

## 5. 扫描与发送

`SubscribeMessageScanner` 的周期、单轮 50 条上限、同一 `openId` 一轮最多发送一次，保持不变。`activity_cancelled` 计入这一次。

每一轮在取待发任务之前：

- 将仍为 `pending` 的 `activity_cancelled`，且其活动 `lifecycle` 为 `published` 或 `ended` 的，改为 `cancelled`。不调微信。

取数时，`activity_cancelled` 还要满足活动 `lifecycle` 为 `draft`、`cancelled` 或 `removed`，且 `dueAt <= now`。`closing` 的任务不进入这 50 条，避免退款未完成时占满名额。

发送前对这种任务不再要求报名仍为 `confirmed`，也不要求活动仍为 `published` 或未过 `endAt`。关单完成后报名已是 `cancelled`，这是预期。

其余与现有扫描相同：

- 无微信身份、模板 ID 未配置：`skipped`。
- 调用微信成功：`sent`，写 `sentAt`。
- 43101、40037（模板非法）、47003（字段值非法，例如日期字段拒收「时间待定」）：`skipped`，不重试。
- 网络错误、5xx、43108：保持 `pending`，`attemptCount` 加一，满 3 次后 `skipped`。
- 同一 `openId` 本轮已经发起过一次发送（含失败）时，其余任务留到下一轮。
- 已 `sent` 不撤回。
- 发送失败不返回给关单或报名 API。

`access_token` 仍只做进程内缓存。

## 6. 决策记录与文档

实现代码前先新增 ADR-0025，状态写 `Accepted`。决策要点：

1. 新增第三种一次性订阅 `activity_cancelled`。ADR-0015「不发取消、退款、下架」里，活动取消、退回草稿、运营下架的**活动取消通知**改为本 ADR；支付结果与退款到账通知仍然不做。
2. 授权仍在报名点击时完成，第三个模板与原有两个一次申请。
3. 任务在进入 `closing` 或同步关单成功时按当时的 `confirmed` 报名快照写入。`closing` 期间不发送。ADR-0019 决策 6「不发订阅消息」改为：退款中不调用微信；取消通知等到落成 `draft` / `cancelled` / `removed` 再发。
4. 作废未发任务时排除 `activity_cancelled`。
5. 不引入 Redis / MQ，不改 Admin。

ADR-0015、ADR-0019 各加一条修订说明，指向 ADR-0025。`docs/roadmap.md` 在 P1-4 下增加一项「活动取消订阅消息」，实现完成后再勾选。

## 7. 测试

API 单测覆盖：

- 字段映射：`thing1` / `date2` / `thing3`；名称与地点截断；空标题、空地点、无 `startAt`。
- 进入 `closing` 时只为当时的 `confirmed` 报名 upsert；待支付与已取消报名没有任务。并发未抢到状态迁移时不写。
- 关单扫描的后续重试不再重置已写入任务。
- 作废 pending 任务时，`activity_cancelled` 仍为 `pending`。
- `closing` 的取消任务不进入发送批次。落到 `draft`、`cancelled`、`removed` 后发送，且报名已是 `cancelled` 仍发送。
- 活动回到 `published` 或变为 `ended` 时，未发任务改为 `cancelled` 且不调微信。
- 同一 `openId` 本轮已发起过发送时，取消通知留到下一轮。
- 无 openId、模板 ID 为空、43101、40037、47003 记 `skipped`；43108 保持 `pending` 并计次。
- 运营下架失败不写任务；成功后写入。草稿直接取消成功后写入。
- 快照批量写入（`createMany` + `updateMany`），不逐条 upsert；写快照时收回名单外的陈旧 `pending`（含名单为空）；`enqueue` 必须收到事务内的 tx。
- 运营下架已过 `endAt` 的活动：下架与审计照常，不采集、不入队；未结束则入队。
- 运营下架重试：收件人 `where` 为 `confirmed` 或「`cancelled` 且有 `activity_closed` 退款成功（`createdAt >= publishedAt`）」，首轮已退款的报名进入名单。

小程序单测覆盖：配置了第三个模板 ID 时，`tmplIds` 为三个且取消模板在最后；未配置时仍为原来的两个。

真机验收（实现阶段手测，不在单测里冒充）：

1. 配置三个模板 ID，点报名，同意全部。发布者取消活动且退款完成后，约一分钟内收到取消通知，点开进入「我的报名」。
2. 只拒绝取消模板：报名成功，取消活动后无此通知，接口不报错。
3. 退回草稿、运营下架各走一次，已确认报名者收到同一模板。
4. 待支付用户收不到。用户在关单前已取消报名的收不到。
5. 模板 ID 留空：报名仍成功，不出现第三个授权项；若库中已有任务，扫描后为 `skipped`。
