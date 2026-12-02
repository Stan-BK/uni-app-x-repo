# 报名截止对齐活动结束时间

- **日期：** 2026-12-02
- **状态：** Implemented
- **关联：** [ADR-0005](../../adr/0005-activity-lifecycle-and-model.md)
- **范围：** 报名截止时间的默认值与上限。不改报名状态机、名额或支付。

## 1. 问题

发布校验和小程序表单都要求 `registrationDeadlineAt ≤ startAt`。未填写时，默认写成活动开始时间。活动开始后就不能再报名。

目标：未填写时默认等于活动结束时间；填写时不能晚于结束时间。等于结束时间允许。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 上限 | `registrationDeadlineAt ≤ endAt`。晚于结束时间拒绝 |
| 默认 | 字段为空或请求省略时，等于 `endAt` |
| 已有数据 | 库里已有具体截止时间的活动不回写 |
| 空值读法 | 展示、公开状态、能否报名，在字段为空时按 `endAt` 理解 |
| 历史规格 | `2026-10-19` 的活动域 / 免费报名设计不改；以本规格和 ADR-0005 修订为准 |

## 3. 行为

发布前仍先要求结束时间晚于开始时间。截止时间缺失时，用 `endAt` 参加比较，并在发布时写入 `endAt`。

- 截止时间晚于 `endAt`：接口 `400`，文案「报名截止时间不能晚于活动结束时间」。
- 小程序表单：文案「报名截止不能晚于结束时间」。字段提示改为「不填则默认为活动结束时间」。
- 小程序保存时，空字段随请求提交 `endAt`，避免客户端仍把开始时间写进去。
- 编辑回填时，库中为空则表单显示 `endAt`。
- 详情、公开 DTO、报名列表里的截止时间，空值显示为 `endAt`。
- `computeDisplayStatus` 与报名校验的空值回退从 `startAt` 改为 `endAt`。活动在 `now >= endAt` 时仍先判为已结束，因此默认截止不会单独出现「报名已截止」。

草稿可以暂时没有结束时间。此时不做截止时间上限比较，也不写入默认值。发布路径本身已要求 `endAt`。

## 4. 改动位置

| 位置 | 改什么 |
| --- | --- |
| `docs/adr/0005-activity-lifecycle-and-model.md` | 修订说明；默认改为 `endAt`；约束改为 `registrationDeadlineAt ≤ endAt` |
| `apps/api/src/activities/activities.service.ts` | 发布校验与 `withDefaultDeadline` |
| `apps/api/src/activities/dto/upsert-activity.dto.ts` | 字段注释 |
| `apps/api/src/public-activities/public-activity.mapper.ts` | 展示与 `computeDisplayStatus` 的空值回退 |
| `apps/api/src/registrations/registrations.service.ts` | 报名列表展示与报名截止判断的空值回退 |
| `apps/mp/src/pages/organizer/create.vue` | 提示、校验、保存回退、编辑回填 |
| `apps/mp/src/pages/activity/detail.vue` | 详情展示的空值回退 |

管理后台没有这条校验或提示，不改。

## 5. 测试

- 发布：截止时间等于 `endAt` 通过；晚于 `endAt` 返回上述 400 文案。
- 发布：未传截止时间时，写入值等于 `endAt`。
- 公开状态与报名：字段为空、当前时间已过 `startAt` 且未到 `endAt` 时，仍可报名，展示不是「报名截止」。
- 已写入的截止时间保持原值，不因这次规则被改写。
