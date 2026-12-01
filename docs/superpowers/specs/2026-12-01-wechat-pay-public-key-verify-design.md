# 微信支付公钥模式验签与真机开闸

- **日期：** 2026-12-01
- **状态：** Approved（代码与运维文档已就绪；实现合入前不单独提交，随本切片统一开 PR）
- **ADR：** [ADR-0014](../../adr/0014-paid-registration-and-settlement.md)（业务状态机不变；实现备注改为公钥验签）
- **前置：** [收费报名与结算](./2026-10-24-paid-registration-and-settlement-design.md)、已有 `WechatPayV3Client` / `FakeWechatPay`
- **范围：** 将 APIv3 验签从平台证书改为微信支付公钥；出站声明公钥 ID；成功应答与回调均验签；补环境变量与运维说明；真机验收支付→回调→退款。
- **不在本阶段：** 平台证书双兼容、证书自动下载、应答错误体强制验签、提现、支付宝、敏感字段上送加密、Redis/MQ。

## 1. 目标

商户已具备微信支付商户号，且选用**公钥模式（新商户，无平台证书历史）**。在不改动 ADR-0014 报名/支付/退款/结算语义的前提下：

1. 真实 `WechatPayV3Client` 用微信支付公钥验签（回调 + 成功 HTTP 应答）。
2. 出站请求携带 `Wechatpay-Serial: PUB_KEY_ID_…`，让微信用对应私钥签应答。
3. 配齐服务端环境变量后可真机联调：JSAPI 支付 → 回调确认报名 → 结束前退款。

成功标准：缺配置仍 Fake / `PAYMENT_UNAVAILABLE`；配齐后收费报名可完成真实支付闭环；错公钥 ID 时不能误确认报名。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 联调环境 | 已有公网 HTTPS API；`NOTIFY_URL` 指向该域名 |
| 验签模式 | 仅公钥模式（A）；不做平台证书灰度双兼容 |
| 应答验签 | 成功应答（HTTP 2xx）必须验签（B） |
| 实现路径 | 在现有 `WechatPayV3Client` 内改造（方案 1） |
| 提交节奏 | 实现完成前不单独 commit；全部完成后统一开 PR |

## 3. 配置与开闸

### 3.1 环境变量

缺下列**任一**则 `isWechatPayV3EnvConfigured` 为 false，注入 `FakeWechatPay`；收费报名仍返回 `PAYMENT_UNAVAILABLE` 并释放占位。

| 变量 | 含义 |
| --- | --- |
| `WECHAT_PAY_MCH_ID` | 商户号 |
| `WECHAT_PAY_APP_ID` | 小程序 AppID（与 `WEIXIN_APPID` 一致） |
| `WECHAT_PAY_MCH_SERIAL` | 商户 API 证书序列号（请求 `Authorization` 用） |
| `WECHAT_PAY_PRIVATE_KEY` | 商户私钥 PEM（支持 `\n` 转义） |
| `WECHAT_PAY_API_V3_KEY` | APIv3 密钥（32 字节；回调解密） |
| `WECHAT_PAY_NOTIFY_URL` | `https://<域名>/api/payments/wechat/notify` |
| `WECHAT_PAY_PUBLIC_KEY` | 微信支付公钥 PEM（**替换**原平台证书） |
| `WECHAT_PAY_PUBLIC_KEY_ID` | 公钥 ID，形如 `PUB_KEY_ID_…` |

**删除 / 不再读取：** `WECHAT_PAY_PLATFORM_CERT`。

### 3.2 运维注意

1. 商户平台「账户中心 → API 安全」下载微信支付公钥与公钥 ID。
2. 代码与配置就绪后，在商户平台**启用公钥模式**再联调；未启用时微信可能仍按旧材料签名，本端只认 `PUB_KEY_ID`，会导致验签失败。
3. 同步更新 `apps/api/.env.example`、`deploy/.env.example`，并在部署文档中写明 `NOTIFY_URL` 与公钥变量。

## 4. 出站请求与应答验签

### 4.1 请求

- 继续用商户私钥 + `WECHAT_PAY_MCH_SERIAL` 生成 `Authorization`（算法不变）。
- 每个 APIv3 请求增加头：`Wechatpay-Serial: <WECHAT_PAY_PUBLIC_KEY_ID>`。
- GET 无 body 时签名串规则与现实现一致。

### 4.2 成功应答（HTTP 2xx）

1. 读取 `Wechatpay-Timestamp`、`Wechatpay-Nonce`、`Wechatpay-Signature`、`Wechatpay-Serial`。
2. `Wechatpay-Serial` **必须等于**配置的 `WECHAT_PAY_PUBLIC_KEY_ID`（公钥 ID **原样**比对，不做证书序列号式的强制 upper）。
3. 验签串：`timestamp\nnonce\nbody\n`（原始响应体；空 body 仍保留末尾 `\n`）。
4. 用 `WECHAT_PAY_PUBLIC_KEY` 做 SHA256-RSA 验证。
5. 缺头、serial 不符或验签失败 → **不消费业务 JSON**；抛错误且 `message` / `wechatCode` 固定为 `WECHAT_RESPONSE_VERIFY_FAILED`，上层按现有失败路径处理，不得伪造成功。

### 4.3 错误应答（非 2xx）

- 仍解析 JSON `code` 映射业务错误（如 `OUT_TRADE_NO_USED`、`ORDERPAID`）。
- **不对错误体强制验签**，避免错误页/探测流量卡死关单等流程。

### 4.4 签名探测

- 签名值含 `WECHATPAY/SIGNTEST/` 前缀时按正常验签失败处理：丢弃应答；回调返回 4xx。不特判放行。

## 5. 支付回调验签

入口不变：`POST /api/payments/wechat/notify`，无 JWT，使用 `rawBody`。

1. 取 Timestamp / Nonce / Signature / Serial；时间窗仍 ±5 分钟。
2. Serial **必须等于** `WECHAT_PAY_PUBLIC_KEY_ID`（不再 `X509Certificate` 读平台证书序列号）。
3. 用公钥 PEM 验 `timestamp\nnonce\nrawBody\n`。
4. 验签通过后，用 APIv3 Key 解密 `resource`，再走现有 `confirmPaid`（商户号、AppID、`outTradeNo`、金额一致性不变）。
5. 成功返回 `{ code: "SUCCESS" }`；验签失败 → 401，不改报名/支付单，等微信重试。

代码清理：`readPlatformCertificateSerial`、基于平台证书的 serial 断言改为公钥 ID 断言；单测用临时 RSA 密钥对 + `PUB_KEY_ID_TEST_…` 覆盖合法/非法 serial、坏签名、过期 timestamp、应答验签失败不解析业务字段。

## 6. 错误矩阵与验收

| 场景 | 行为 |
| --- | --- |
| 缺任一支付 env（含公钥两项） | Fake / `PAYMENT_UNAVAILABLE`，释放占位 |
| 应答验签失败 | 不更新本地单；抛错 |
| 回调验签失败 | 401；不改状态 |
| 回调金额/商户不一致 | 现有 `PAYMENT_MISMATCH`；报名仍 `pending_payment` |
| 商户平台未启用公钥 | 验签失败直至启用 |

**真机验收清单**

1. 配齐 8 项 env，重启 API，确认走真实客户端。
2. 收费活动：报名 → JSAPI 支付成功 → 回调后报名 `confirmed`。
3. 15 分钟内待支付再拉起：复用 `prepayId`，不换 `outTradeNo`。
4. 可退活动用户取消：全额退成功，报名 `cancelled`。
5. 故意错 `PUBLIC_KEY_ID`：下单或回调失败，确认未误确认报名。

## 7. 文档与 ADR 跟进（实现阶段）

- 本规格为权威设计；实现计划另写 `docs/superpowers/plans/2026-12-01-wechat-pay-public-key-verify.md`。
- 修订 ADR-0014 实现备注与支付计划中「平台证书」表述为公钥。
- 业务 checklist（P1-3）语义不变；可在 roadmap/部署文档增加「公钥开闸」运维条目。

## 8. 测试要点（单元，不打真实微信）

- 出站请求头含配置的 `Wechatpay-Serial`（公钥 ID）。
- 成功应答：正确签名通过；错误 serial / 坏签名 / 缺头 → 抛错且不返回业务字段。
- 回调：公钥 ID 匹配 + 合法签名 → 解析出 `outTradeNo` 等；serial 为证书式序列号或错误 ID → 401。
- `isWechatPayV3EnvConfigured`：仅有旧 `PLATFORM_CERT`、缺公钥两项 → false；公钥两项齐全 → true。
- 现有 Fake 路径与支付服务单测不回归。
