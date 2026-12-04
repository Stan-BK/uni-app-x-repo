# ADR-0024: 发布者撤销待确认收款的提现

- **状态：** Implemented（2026-12-04 验证通过）
- **日期：** 2026-12-04
- **关联：** roadmap P2-提现、[ADR-0020](./0020-publisher-withdrawal.md)（扩展决策 5 的状态映射用法与决策 4 的「被撤销退回」）、[ADR-0023](./0023-withdrawal-fee-and-settlement-fee-removal.md)
- **微信文档：** [撤销转账](https://pay.weixin.qq.com/doc/v3/merchant/4012716458)、[商户单号查询转账单](https://pay.weixin.qq.com/doc/v3/merchant/4012716437)

## 背景

ADR-0020 的提现流程中，用户拿到「去确认收款」页后可以不确认。目前只能等 24 小时由微信关单退款，发布者无法主动取消一笔已发起的提现。产品需要在小程序提现记录中提供「取消确认收款」按钮，位于「去确认收款」左侧。

微信商家转账提供撤销接口。撤销接口返回成功只代表请求已受理，最终以查单为准。

## 决策

1. **可撤销条件。** 仅当本地单据为 `transferring` 且最近一次微信状态为 `WAIT_USER_CONFIRM`（即用户尚未确认收款，与「去确认收款」按钮同一条件）时允许撤销。`creating`、`CANCELING`、已终态的单据一律拒绝（`WITHDRAW_CANCEL_NOT_ALLOWED`）。

2. **接口。** 新增 `POST /me/withdrawals/:id/cancel`，仅允许本人单据（不存在或不属于本人统一返回 NotFound）。服务端调用微信 `POST /v3/fund-app/mch-transfer/transfer-bills/out-bill-no/{out_bill_no}/cancel`，`out_bill_no` 使用提现单固定的商户单号。

3. **状态迁移。** 撤销请求受理后，微信返回 `CANCELING` 时单据保持 `transferring`，`wechatState` 更新为 `CANCELING`，余额仍处于扣减状态。之后由回调或定时查单推进到 `CANCELLED`，按 ADR-0020 决策 5 进入 `failed` 并退回全额余额（`withdrawal_refund`）。撤销接口本身返回 `CANCELLED` 时同理直接进入终态。

4. **不在撤销接口内直接退款。** 退款只在微信确认 `CANCELLED` 后发生，与 ADR-0020 的终态处理一致，避免撤销受理后又被确认收款导致重复入账。

5. **微信明确拒绝。** 撤销返回 HTTP 4xx（例如当前状态已不支持撤销、单据已过查单有效期）时，立即查单同步一次，不改变余额，返回 `WITHDRAW_CANCEL_REJECTED`。

6. **结果未知不改状态。** 超时、网络错误、5xx 视为结果未知：不改本地状态，交给查单补偿，接口返回当前单据快照。

7. **展示。** 提现项新增 `cancelling` 布尔字段（`wechatState === CANCELING`）。小程序在 `cancelling` 时显示「撤销中」，不再显示按钮。「取消确认收款」与「去确认收款」在同一条件下显示，取消前需二次确认。

8. **不新增流水类型，不引入冻结字段。** 撤销成功的资金变动仍为 `withdrawal_refund`。

## 备选方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 撤销后立即本地退款 | 用户感知快 | 微信可能已确认收款，造成双重入账风险，违反 ADR-0020 决策 7 的查单为准 |
| 撤销接口内同步轮询直到 `CANCELLED` | 结果即时 | 请求时延长，且 CANCELING 可能持续较久 |
| 撤销条件包含 `ACCEPTED`、`PROCESSING` | 覆盖面更广 | 小程序无对应入口；产品场景仅需要确认页阶段撤销（本决策选择收窄） |
| 撤销后单独新增 `cancelled` 状态 | 语义更清晰 | 需要改状态机与枚举，并影响 Admin 与 shared；收益不足 |

## 后果

- 正面：发布者可主动撤销未确认的提现；资金路径仍以微信终态为准，不增加双重入账风险。
- 负面 / 跟进：
  - 撤销为异步，CANCELING 期间用户仍看到「提现中」金额，直到退回。
  - 撤销成功后的提现记录显示「已退回」，不带额外原因文案。
  - 撤销接口在微信灰度文档中标注为可用，已于 2026-12-04 在商户号上验证通过（与 ADR-0020 的人工验收项合并）。

## 实现备注

- 涉及目录：
  - `packages/shared`：错误码、`cancelling` 字段。
  - `apps/api/src/withdrawals`：端口 `cancelByOutBillNo`、微信客户端实现、fake、服务 `cancelConfirm`、控制器路由、规则函数 `isCancellableWithdrawal`。
  - `apps/mp`：API 封装、提现页按钮与二次确认、「撤销中」标签。
- 验收要点：
  - 仅 `WAIT_USER_CONFIRM` 可撤销；其它状态返回 `WITHDRAW_CANCEL_NOT_ALLOWED`。
  - 撤销受理后余额不变；查单到 `CANCELLED` 后退回全额，且只退一次。
  - 微信 4xx 拒绝时不退款、不改状态。
  - 5xx / 超时时不改状态。
  - 不可撤销的他人单据返回 NotFound。
