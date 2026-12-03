# ADR-0021: 报名不再收集姓名

- **状态：** Implemented
- **日期：** 2026-12-03
- **关联：** [ADR-0013](./0013-registration-contact-prefill.md)、[ADR-0012](./0012-user-profile-display.md)、[ADR-0007](./0007-registration-idempotency-and-capacity.md)、[ADR-0017](./0017-activity-check-in.md)、[ADR-0006](./0006-activity-discovery-and-public-visibility.md)
- **实现计划：** [去掉报名姓名](../superpowers/plans/2026-12-03-drop-registration-name.md)
- **设计规格：** [去掉报名姓名](../superpowers/specs/2026-12-03-drop-registration-name-design.md)

## 背景

报名表、个人资料和主办方名单都在使用「报名姓名」（`Registration.name` 快照，以及用于预填的 `User.realName`）。产品改为：活动里不再向用户要姓名。参与者身份以资料里的昵称展示，手机号仍然收集。

当前契约做不到这一点。`POST /registrations` 的 `name` 必填（1～32）。主办名单在昵称为空时用报名姓名填充 `nickname`。签到结果只返回报名快照里的 `name`。`Registration.name` 在数据库里是非空字符串。

## 决策

1. **小程序不再采集、不再提交报名姓名。** 报名页只保留手机号。个人资料只保留昵称和手机号。创建报名与续付请求体不再带 `name`。
2. **`POST /registrations` 的 `name` 改为可选。** 缺省、空串或纯空白按空姓名处理，写入 `""`。若仍传来非空姓名，trim 后长度不得超过 32，并照旧写入快照。手机号校验不变。
3. **不改表结构。** `Registration.name` 保持非空字符串，新报名写 `""`。`User.realName` 列和 `PATCH /me` 的 `realName` 保留，小程序不再读写。历史报名里已有的姓名留在库中，展示不再读取。
4. **主办方只显示昵称。** 名单接口的 `nickname` 取用户昵称 trim 后的值；没有昵称时为「用户」，不再退回 `Registration.name`。签到成功结果用 `nickname` 表示同一规则，不再返回 `name`。手机号仍返回给主办方。
5. **公开参与者预览不变。** 列表和详情继续只给昵称和头像（ADR-0006）。
6. **幂等语义不变。** 已确认报名原样返回。未过期的待支付单继续复用，不因本次请求没有姓名而改写旧快照。取消后再次报名时，姓名写成 `""`，手机号按本次提交更新。
7. **Admin 不改。** 后台没有报名姓名展示。

## 备选方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 姓名可选，展示改读昵称（本决策） | 报名不再要姓名；历史数据不用迁移 | 旧快照仍留在 `Registration.name`，只是没人读 |
| 只改小程序，把昵称写入 `name` | 不动接口 | 请求里仍有姓名；没昵称时名单还会看到旧快照 |
| 删掉 `name` / `realName` 列 | 数据里不再有姓名 | 要迁移，且超出这次展示需求 |

## 后果

- 正面：报名表和个人资料不再出现姓名。主办方名单、活动管理头像条和签到结果都显示昵称。
- 负面 / 跟进：已写入的报名姓名仍在数据库。没有昵称的用户，主办方看到「用户」。`User.realName` 成为闲置字段。

## 实现备注

- 涉及：`apps/api` 报名创建、主办名单、签到结果；`apps/mp` 报名页、个人资料、主办名单、签到页、续付入参。
- 不涉及：`apps/admin`、Prisma 迁移、公开活动 DTO。
