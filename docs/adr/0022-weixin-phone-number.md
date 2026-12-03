# ADR-0022: 微信获取手机号

- **状态：** Implemented
- **日期：** 2026-12-03
- **关联：** [ADR-0013](./0013-registration-contact-prefill.md)、[ADR-0021](./0021-drop-registration-name.md)、[ADR-0003](./0003-identity-and-organizer.md)、[ADR-0009](./0009-e2e-acceptance-and-observability.md)、[ADR-0010](./0010-backend-ops-stack.md)
- **设计规格：** [微信获取手机号](../superpowers/specs/2026-12-03-weixin-phone-number-design.md)

## 背景

报名页和个人资料页的手机号仍是文本框手填。号码只按 `^1\d{10}$` 校验，服务端无法确认它属于当前微信用户。ADR-0013 当时把 `getPhoneNumber` 放到本期之外。现在要在这两个入口改成微信侧授权取号。

约束：主端是微信小程序；手机号仍只给本人和主办方名单；不写审计日志、不打新业务事件、日志不出现手机号；MVP 单副本，不上 Redis；报名快照与 `User.phone` 预填的分离关系不变。

## 决策

1. **微信小程序内，报名页和个人资料页不再提供手机号输入框。** 用 `button open-type="getPhoneNumber"` 向用户要授权。已有 `User.phone` 时只读展示，并提供「更换」。没有号码时，报名提交前提示先获取。
2. **新增 `POST /me/phone/weixin`，body `{ code }`，需用户 JWT。** 服务端用小程序 `access_token` 调用 `wxa/business/getuserphonenumber`，读取 `phone_info.purePhoneNumber` 与 `countryCode`。仅当 `countryCode` 为 `86` 且号码匹配 `^1\d{10}$` 时写入 `User.phone`。成功响应与 `GET /me` 相同。
3. **报名创建接口仍接收 `phone` 字符串。** 微信端提交的号码只来自本次或以往换号得到的 `User.phone`，不来自文本框。换号成功即写入资料，报名成功后不再为该号码弹「是否保存为下次预填」。非微信端保留手填和原预填确认。
4. **`PATCH /me` 的 `phone` 保留。** 非微信端和既有调用仍可用。微信端资料页不再通过它改手机号。
5. **开发旁路。** `AUTH_DEV_BYPASS=true` 时：`code` 为 `dev`，或尚未配置 `WEIXIN_APPID` / `WEIXIN_SECRET`，写入 `13800138000` 且不请求微信；`code` 为 `dev:` 加 11 位大陆手机号时写入该号码。旁路关闭时，`dev` / `dev:` 返回 403。小程序在 `VITE_AUTH_DEV_BYPASS` 未设为 `false` 时走普通按钮并提交 `dev`，不拉起微信授权。生产必须关闭旁路。
6. **`access_token` 只缓存在 API 进程内存。** 提前 5 分钟刷新。微信返回 40001 / 40014 / 42001 时清缓存并重试换号一次。不引入 Redis（ADR-0010）。
7. **失败文案不包含手机号、code 或微信原始 errmsg。** 凭证为空 400「请提供微信手机号凭证」；非大陆号 400「仅支持中国大陆手机号」；微信或网络失败 502「获取微信手机号失败」；用户不存在 404。用户拒绝授权由小程序提示「需要授权微信手机号」，不请求接口。
8. **Admin 不改。** 公开活动接口仍不返回手机号。手机号仍不设唯一约束。

## 备选方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 服务端用 code 换号并写入 `User.phone`（本决策） | 号码来自微信；报名仍用现有快照字段 | 依赖已认证小程序和手机号额度 |
| 只改按钮，客户端把组件返回的号码再传给 `PATCH /me` | 少一个接口 | 新版组件不把明文号码给客户端，只能拿 code |
| 报名请求改为只收 `phoneCode`，禁止再传 `phone` | 快照不能被改包替换 | 续付、非微信端和已有客户端都要改契约 |

## 后果

- 正面：两个手填入口在微信端改为授权；资料里的默认手机号由微信换号写入，下次报名只读带出。
- 负面 / 跟进：小程序须完成微信认证，并在公众平台开通「手机号快速验证」及用户隐私协议。该能力有调用额度。进程内 token 缓存在单副本下可用，多副本后可能重复取 token。已手填进库的旧号码仍可直接用于报名，直到用户点「更换」。
- 不写 AuditLog；不新增业务事件。

## 实现备注

- 涉及：`apps/api` `WeixinClient` 与 `POST /me/phone/weixin`；`apps/mp` 报名页、个人资料页。
- 不涉及：Prisma 迁移、`apps/admin`、报名状态机。
