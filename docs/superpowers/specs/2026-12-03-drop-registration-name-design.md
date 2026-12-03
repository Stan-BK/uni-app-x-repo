# 去掉报名姓名

- **日期：** 2026-12-03
- **状态：** Implemented
- **实现计划：** [docs/superpowers/plans/2026-12-03-drop-registration-name.md](../plans/2026-12-03-drop-registration-name.md)
- **决策：** [ADR-0021](../../adr/0021-drop-registration-name.md)（Accepted）
- **范围：** 小程序不再采集姓名；报名接口把 `name` 改为可选；主办名单和签到结果只显示昵称。手机号保留。不改表结构，不改 Admin，不改公开参与者预览。

## 1. 问题

报名要填「姓名」，个人资料有「报名姓名」，主办方名单优先显示这份姓名。产品改为活动流程里不再使用姓名，参与者用昵称识别，联系方式仍是手机号。

只改小程序不够：`POST /registrations` 缺少 `name` 会返回「姓名长度须为 1～32」。名单接口在昵称为空时把 `Registration.name` 填进 `nickname`。签到结果只有快照姓名。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 报名页 | 去掉姓名输入、校验和预填。只提交 `activityId` 与 `phone` |
| 个人资料 | 去掉「报名姓名」。保留昵称、手机号。不再调用会写入 `realName` 的更新 |
| 预填确认 | 报名成功后只在手机号与资料不同时询问，文案只提手机号 |
| 创建接口 | `name` 可选。缺省或空白存 `""`。非空时 trim 后最长 32 |
| 数据 | 不迁移。`Registration.name` 仍是非空字符串。`User.realName` 列保留 |
| 主办展示 | 名单、管理详情头像条、签到名单和扫码结果只显示昵称；没有昵称时显示「用户」 |
| 微信次行 | 去掉「微信：昵称」。主标题已经是昵称 |
| 手机号 | 报名必填，主办名单和签到结果继续返回 |
| 续付 | 详情页和「我的报名」再次创建报名时不再传 `name` |
| 公开预览 | 仍是昵称 + 头像 |
| Admin | 不改 |

## 3. 接口

`POST /registrations`

- `activityId`、`phone` 仍必填。
- `name` 可省略。空白与缺省等价，持久化为 `""`。
- 传来非空 `name` 时仍校验长度并写入，避免其它客户端被突然拒绝。小程序不传这个字段。
- 已确认报名的幂等返回、未过期待支付单的复用逻辑不变，复用时不改已有 `name`。
- 取消后重新报名：`name` 写成 `""`，`phone` 写成本次手机号。

`GET /me/activities/:id/registrations`

- `nickname` 改为用户昵称 trim 后的值，空则 `"用户"`。
- 响应里可以继续带 `name`（历史值或 `""`）。小程序展示不读它。

签到成功结果（扫码与手动）：

- 用 `nickname` 替换 `name`。规则与名单相同：昵称或「用户」。
- `phone`、`registrationId`、`checkedInAt`、`alreadyCheckedIn` 不变。

`GET /me` 与 `PATCH /me` 仍可包含 `realName`。小程序不展示、不提交。

## 4. 小程序

| 位置 | 改动 |
| --- | --- |
| `pages/register/index.vue` | 删除姓名表单项、校验、`realName` 预填，以及保存姓名的确认文案 |
| `pages/mine/profile.vue` | 删除「报名姓名」一行及其保存逻辑 |
| `utils/contact-prefill.ts` | 只比较手机号 |
| `api/registrations.ts` | 创建报名入参去掉 `name`。签到结果类型改为 `nickname` |
| `utils/registration-payment.ts` | 续付入参去掉 `name` |
| `pages/activity/detail.vue`、`pages/mine/registrations.vue` | 续付不再传姓名 |
| `utils/registration-display.ts` | 主标题只取 `nickname`，否则「用户」。删除「微信：昵称」次行 |
| `pages/organizer/registrations.vue` | 主标题用昵称，去掉微信次行。手机号保留 |
| `pages/organizer/detail.vue` | 头像下的名字用昵称 |
| `pages/organizer/check-in.vue` | 名单、扫码结果和成功提示用 `nickname` |

`stores/user.ts` 与 `api/me.ts` 可以继续声明 `realName`，以便接住 `GET /me` 的现有字段。页面不再读写。

`mocks/activities.ts` 的 `submitRegistration` 没有引用。若签名仍要求 `name`，一并去掉，避免和正式入参分叉。

## 5. 错误与兼容

- 手机号格式错误仍是 400。
- 省略 `name`、空串或纯空白不再是 400，写入 `""`。
- 非空 `name` 超过 32 个字符仍是 400，文案改为只说明最长 32。小程序不会触发。
- 旧报名记录的 `name` 留在库里。主办方界面从这次起不显示它。
- 没有昵称的参与者显示「用户」。

## 6. 验收

- 报名页只有手机号。不填手机号不能提交。提交体没有 `name`。
- 新报名在库里的 `name` 为 `""`，手机号为本次填写值。
- 个人资料没有「报名姓名」，昵称和手机号仍可保存。
- 报名成功后，只有手机号变化才询问是否保存预填。
- 主办名单、管理详情、签到名单的主标题是昵称；昵称为空时是「用户」。没有「微信：」次行。手机号仍在。
- 扫码和手动签到的成功文案使用昵称。
- 已确认报名再次提交仍幂等成功。待支付续付不因缺少 `name` 失败。
- 公开活动参与者预览仍是昵称和头像。

## 7. 非目标

- 不删除 `User.realName` 或 `Registration.name` 列。
- 不改 Admin。
- 不改公开接口的参与者字段。
- 不把历史报名姓名迁移成昵称。
