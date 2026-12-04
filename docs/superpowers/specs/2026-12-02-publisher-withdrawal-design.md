# 发布者提现设计规格

- **日期：** 2026-12-02
- **状态：** Implemented（代码、自动化测试与真实微信转账、商户号配置的人工验收均已完成，2026-12-04 验证通过）
- **关联：** [ADR-0020](../../adr/0020-publisher-withdrawal.md)、[ADR-0014](../../adr/0014-paid-registration-and-settlement.md)、[ADR-0019](../../adr/0019-activity-closing-state.md)、[收费报名与结算设计](./2026-10-24-paid-registration-and-settlement-design.md)、[钱包明细与待结算设计](./2026-11-11-wallet-ledger-and-pending-design.md)

## 1. 目标与范围

发布者在小程序钱包页把 `availableCents` 提到自己的微信零钱。

**范围内：**

- 发起提现（后端创建微信商家转账单，小程序拉起「确认收款」页）。
- 状态同步（微信回调 + 定时查单补偿）。
- 失败、过期、撤销时退回余额。
- 钱包页提现入口、提现记录；Admin 只读列表。

**范围外（本期不做）：** 支付宝、银行卡、收款人实名采集、批量转账、人工审核队列、Admin 改余额、冻结字段、Redis、MQ。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 渠道 | 微信商家转账（用户确认模式，`transfer-bills`） |
| 审核 | 无人工审核，全部自动发起 |
| 单笔金额 | 10 ～ 199999 分（不设业务下限；下限 0.1 元为微信单笔最低额度，2026-12-03 修订，原 1 分有误），且 ≤ 可用余额，允许部分提现 |
| 余额模型 | 发起即扣减（`withdrawal_debit`），失败退回（`withdrawal_refund`） |
| 收款人 | 仅微信零钱（openid），不采集姓名 |
| 并发笔数 | 不限制；余额扣减保证总额不超 |
| 手续费 | 已由 [2026-12-04 提现手续费设计](./2026-12-04-withdrawal-fee-design.md) 修订：提现收取千分之六（最低 0.1 元）；微信商家转账无费用 |

## 3. 数据模型

### 3.1 Prisma

```prisma
enum WithdrawalStatus {
  creating
  transferring
  succeeded
  failed
}

model Withdrawal {
  id              String           @id @default(cuid())
  userId          String
  requestId       String           // 客户端幂等键（UUID）
  outBillNo       String           @unique // 商户单号，创建后固定，<=32 位字母数字
  transferBillNo  String?          @unique // 微信转账单号
  amountCents     Int
  status          WithdrawalStatus
  packageInfo     String?          // 拉起确认收款页用，仅 WAIT_USER_CONFIRM 时有效
  wechatState     String?          // 最近一次微信单据状态
  failReason      String?
  createdAt       DateTime         @default(now())
  updatedAt       DateTime         @updatedAt
  finishedAt      DateTime?
  user            User             @relation(fields: [userId], references: [id])

  @@unique([userId, requestId])
  @@index([status, createdAt])
}
```

- `LedgerEntryType` 增加 `withdrawal_debit`、`withdrawal_refund`。
- `LedgerEntry` 的 `refType = "withdrawal"`，`refId = Withdrawal.id`。
- 幂等键：`withdraw:debit:{withdrawalId}`、`withdraw:refund:{withdrawalId}`。
- 迁移：加枚举、加表、加 `LedgerEntryType` 值。无回填。

### 3.2 shared（`packages/shared`）

- `WithdrawalStatus`、`WithdrawalItem`、`WithdrawalPackage`（拉起参数）类型。
- 错误码：`WITHDRAW_AMOUNT_TOO_SMALL`、`WITHDRAW_AMOUNT_TOO_LARGE`、`WITHDRAW_INSUFFICIENT_BALANCE`、`WITHDRAW_NOT_FOUND`。

## 4. 余额规则

- `availableCents` 始终等于该账户所有 `LedgerEntry.availableDeltaCents` 之和（ADR-0014 既有不变式）。
- 发起提现：锁 `WalletAccount` 行，校验 `amount ≤ availableCents`，扣减并写 `withdrawal_debit`，同一事务内插入 `Withdrawal(status=creating)`。
- 数据库 `CHECK (availableCents >= 0)` 兜底。
- 失败 / 撤销 / 过期：在同一事务内把 `status` 置为 `failed` 并写 `withdrawal_refund`。
- 成功：不写流水，仅置 `succeeded`。
- 钱包摘要新增 `withdrawingCents`：`status IN (creating, transferring)` 的 `amountCents` 合计。`pendingCents` 语义不变。

## 5. 状态机

```text
(请求) → creating ──微信受理──→ transferring ──SUCCESS──→ succeeded
   │          │                     │
   │          │ 查单明确失败         │ FAIL / CANCELLED
   │          ↓                     ↓
   └──────→ failed（退回余额） ←────┘
```

- `creating → transferring`：创建接口返回 200，记录 `transferBillNo`、`packageInfo`、`wechatState`。
- `creating → failed`：查单明确失败，或超过核对窗口仍查不到单（见 §6.3）。
- `transferring → succeeded`：微信 `SUCCESS`。
- `transferring → failed`：微信 `FAIL` 或 `CANCELLED`。
- 终态不可回退。重复回调 / 扫描命中终态时直接返回成功。

### 5.1 微信状态映射

| 微信 `state` | 内部状态 | 说明 |
| --- | --- | --- |
| `ACCEPTED`、`WAIT_USER_CONFIRM`、`PROCESSING`、`TRANSFERING`、`CANCELING` | `transferring` | 非终态 |
| `SUCCESS` | `succeeded` | 终态 |
| `FAIL`、`CANCELLED` | `failed` | 终态，退回 |

## 6. 流程

### 6.1 发起提现

1. 小程序：`POST /me/withdrawals`，body `{ amountCents, requestId }`。
2. 服务端校验：整数、1 ≤ amount ≤ 199999、amount ≤ 可用余额。
3. 事务：锁账户 → 扣减 → 写 `withdrawal_debit` → 插入 `creating` 提现单（生成 `outBillNo`）。
4. 事务外调用 `WechatTransferPort.createBill(...)`，参数：`out_bill_no`、`transfer_scene_id`、`openid`、`transfer_amount`、`transfer_remark`、`notify_url`。
5. 返回 200 → 更新为 `transferring` 并保存 `packageInfo`，响应体携带 `packageInfo`。
6. 返回非 200 或超时 → 保持 `creating`，响应体返回 `status: creating`；由扫描器接管。
7. 同一 `(userId, requestId)` 重复提交：返回已存在的提现单，不重复扣款。

### 6.2 用户确认收款

1. 小程序收到 `packageInfo` 后拉起微信「确认收款」页。
2. 用户确认 → 微信推进状态；用户未确认或 24 小时后关闭 → 微信推进至终态。
3. 回调或扫描命中终态后，服务端同步状态并按 §5 处理退款。
4. 详情接口对 `transferring` 且 `packageInfo` 仍有效的单据返回 `packageInfo`，供「去确认收款」重新拉起。

### 6.3 核对与补偿

- 回调：`POST /payments/wechat/transfer-notify`，验签 → 解密 → 取 `out_bill_no` → 调用 `syncOne(outBillNo)`，内部查单后更新。返回 200；验签失败返回 4xx。
- 扫描器：每分钟，取 `creating` 与 `transferring` 的提现单（每次最多 50 条），逐笔查单并同步。
- `creating` 查不到单时：自创建起 **1 小时**内继续等待；超过则置 `failed`，`failReason = NOT_FOUND_AFTER_CREATE`，并输出告警日志。
- **明确拒绝即时核对（2026-12-03 修订）：** 创建接口返回 HTTP 4xx（400–499，不含 408）时，微信未受理。立即查单一次：查不到则置 `failed`，`failReason = WECHAT_REJECTED_ON_CREATE`，在同一事务内退回余额；查到则按查单结果迁移。超时、网络错误、5xx 不适用本条，仍按上面的 1 小时规则处理。
  - 注意：若白名单仍未放行，立即查单同样会被拒，此时单据保持 `creating`，由扫描器在放行后处理。
- 微信回调与扫描可能并发：以 `outBillNo` 行锁 + 状态条件更新保证只迁移一次。

### 6.4 发起失败后的重试

- 失败后用户可再次发起，生成新的 `outBillNo`（新提现单）。
- 同一笔未明确终态的提现单不得以新单号重试。

## 7. API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/me/withdrawals` | 发起提现，返回提现单与 `packageInfo` |
| GET | `/me/withdrawals` | 本人提现列表：**不分页**，按创建时间倒序返回最近 50 条，响应 `{ items }` |
| GET | `/me/withdrawals/:id` | 详情；需要时附带 `packageInfo` |
| POST | `/payments/wechat/transfer-notify` | 微信商家转账回调（公开） |
| GET | `/me/wallet` | 增加 `withdrawingCents` |
| GET | `/admin/withdrawals` | 运营只读列表，可按 `status` 筛选；**不分页**，按创建时间倒序最多返回最近 100 条 |

- 鉴权：`/me/*` 复用 `UserJwtGuard`；`/admin/*` 复用现有 RBAC，权限码为只读。
- 金额单位统一为分，展示层换算为元。

## 8. 模块与组件

- `apps/api/src/withdrawals/`
  - `withdrawals.service.ts`：发起、同步、退回。
  - `withdrawals.scanner.ts`：每分钟补偿（模式与 `SettlementScanner` 一致）。
  - `withdrawals.controller.ts`：`/me/withdrawals`。
  - `admin-withdrawals.controller.ts`：`/admin/withdrawals`（只读）。
  - `wechat-transfer.port.ts` + `wechat-transfer.client.ts`：与 `WechatPayPort` 同风格，可注入 fake。
- `apps/api/src/payments/`：增加 `transfer-notify` 回调处理，复用现有验签与解密。
- `apps/api/src/settlement/`：`getWallet` 增加 `withdrawingCents`；`LedgerEntry` 查询适配新类型。
- `apps/mp/`：钱包页增加「提现」入口、金额输入（实时校验 10 ～ min(1999.99, 可用余额)）、提现记录；拉起确认收款。
- `apps/admin/`：只读提现列表页。

## 9. 测试

- **单元测试（纯函数）：** 微信状态映射、金额校验边界（0 / 1 / 199999 / 200000）。
- **服务测试（mock 端口）：**
  - 创建成功 / 非 200 / 超时三种路径。
  - 重复 `requestId` 不重复扣款。
  - `FAIL` 与 `CANCELLED` 各退回一次。
  - 重复回调与扫描并发只迁移一次。
- **DB 集成测试（沿用 `describeDb` 模式）：**
  - 并发两笔提现时余额不为负。
  - 退款流水幂等。
  - `withdrawingCents` 与 `availableCents` 一致。
- **小程序：** 手测（微信开发者工具 + 测试商户号）。

## 10. 上线前置与待核实

**运维前置（非代码）：**

- 商户号开通「商家转账」。
- 申请 `transfer_scene_id`，配置环境变量 `WECHAT_TRANSFER_SCENE_ID`。
- 转账场景报备信息（微信文档标注为**必填**的 `transfer_scene_report_infos`）：按商户平台该场景要求的 `info_type`（≤15 字）与 `info_content`（≤32 字）配置 `WECHAT_TRANSFER_REPORT_INFO_TYPE` 与 `WECHAT_TRANSFER_REPORT_INFO_CONTENT`；内容须与场景报备要求一致。
- 配置 HTTPS 公网 `notify_url`（复用现有 Caddy 域名）。
- 商户号余额充足；余额不足时单据会停留在 `ACCEPTED` / `PROCESSING`，需运维关注。

**实现时核实：**

- 查询不存在的 `out_bill_no` 时的返回码与耗时，以确定 §6.3 的 1 小时窗口是否合适。
- 小程序拉起确认收款页的 API 名称与参数（预计为 `wx.requestMerchantTransfer`）。
- 单笔 <2000 元时，是否仍需要其他用户确认或风控参数。
- ~~微信对该产品的手续费政策。若有费用，需另行决定由谁承担。~~ 已确认：微信商家转账无费用（2026-12-04）。

## 11. 验收

- 发起 → 用户确认 → `succeeded`：余额正确减少，无退款流水。
- 发起 → 用户不确认 24 小时 → `failed`：余额退回，`withdrawingCents` 归零。
- 创建非 200 → 查单明确失败 → 退回一次，可重新发起。
- 重复点击提交：只产生一笔扣款。
- 余额 < 提现金额：拒绝，不产生任何流水。
- 待结算活动金额不可提现。
