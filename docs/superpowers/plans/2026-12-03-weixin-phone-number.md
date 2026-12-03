# 微信获取手机号 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 微信小程序报名页和个人资料页不再手填手机号，改为微信授权，由服务端换号后写入 `User.phone`。

**Architecture:** `WeixinClient` 增加进程内 `access_token` 缓存和 `getPhoneNumber(code)`。`POST /me/phone/weixin` 校验大陆号并更新用户。小程序微信端用 `getPhoneNumber` 按钮拿 code；开发旁路提交 `dev`。报名接口仍收 `phone` 字符串。

**Tech Stack:** NestJS、uni-app Vue3、微信 `getPhoneNumber`、`wxa/business/getuserphonenumber`。

## Global Constraints

- 日志、错误文案、业务事件都不包含手机号、code 或微信 errmsg。
- 不新增 Prisma 迁移，不改 Admin，不上 Redis。
- 仅 `countryCode === "86"` 且匹配 `^1\d{10}$` 的号码可以落库。
- 非微信端保留手填。
- 订阅授权仍必须在报名提交按钮的点击调用栈里同步拉起，不能和取号并成一次点击。

---

### Task 1: 服务端换号

**Files:**
- Create: `apps/api/src/auth/weixin.client.spec.ts`
- Modify: `apps/api/src/auth/weixin.client.ts`
- Modify: `apps/api/src/auth/auth.service.spec.ts`
- Modify: `apps/api/src/auth/auth.service.ts`
- Create: `apps/api/src/auth/dto/bind-weixin-phone.dto.ts`
- Modify: `apps/api/src/auth/auth.controller.ts`

- [x] 先写失败测试：换号成功、token 复用、40001 重试一次、微信失败 502、旁路 `dev` / `dev:`、旁路关闭、非大陆号不写库。
- [x] 实现 `WeixinClient.getPhoneNumber` 与 `AuthService.bindWeixinPhone`。
- [x] `pnpm --filter @activity/api exec vitest run src/auth/weixin.client.spec.ts src/auth/auth.service.spec.ts` 通过。

### Task 2: 小程序两个入口

**Files:**
- Create: `apps/mp/src/adapters/phone.ts`
- Modify: `apps/mp/src/api/me.ts`
- Modify: `apps/mp/src/stores/user.ts`
- Modify: `apps/mp/src/pages/mine/profile.vue`
- Modify: `apps/mp/src/pages/register/index.vue`

- [x] 微信端两页去掉手机号输入框，改为展示 + 获取/更换。
- [x] 开发旁路走普通按钮和 `code=dev`。
- [x] 报名提交仍单独拉起订阅；空号不能提交。
- [x] `pnpm --filter @activity/api type-check` 通过。`vue-tsc` 仍报 `share.ts`、`App.vue`、`pages/home/index.vue` 的既有错误，本次改动的页面没有新的类型错误。

### Task 3: 文档状态

- [x] ADR-0022 与规格改为 Implemented，roadmap 勾选。
