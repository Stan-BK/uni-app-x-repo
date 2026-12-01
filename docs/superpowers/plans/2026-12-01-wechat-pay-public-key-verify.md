# 微信支付公钥模式验签 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `WechatPayV3Client` 从平台证书验签切到微信支付公钥模式（回调 + 成功应答验签 + 出站 `Wechatpay-Serial`），并补齐 env / 部署文档，以便公网 HTTPS 真机开闸。

**Architecture:** 在现有 `apps/api/src/payments/wechat-pay-v3.client.ts` 内改造：配置改为 `WECHAT_PAY_PUBLIC_KEY` + `WECHAT_PAY_PUBLIC_KEY_ID`；纯函数验签复用同一套 `timestamp\nnonce\nbody\n`；`request()` 出站带公钥 ID，仅对 HTTP 2xx 验签。业务状态机（`PaymentsService` / 报名）不动。

**Tech Stack:** NestJS `ConfigService`、Node `crypto`（RSA-SHA256）、Vitest、既有 `fetch` 客户端（无官方 SDK）。

## Global Constraints

- 规格：`docs/superpowers/specs/2026-12-01-wechat-pay-public-key-verify-design.md`
- 仅公钥模式；不做平台证书双兼容；删除对 `WECHAT_PAY_PLATFORM_CERT` 的读取
- 成功应答验签失败：错误 `message` / `wechatCode` 固定为 `WECHAT_RESPONSE_VERIFY_FAILED`；不消费业务 JSON
- 非 2xx 不强制验签；仍解析 `code`
- 公钥 ID 与请求/回调头 **原样**比对（不做 upper）
- 不引入 Redis/MQ；不改 ADR-0014 业务语义
- **提交节奏：** 用户要求实现完成前不逐步 commit；全部完成后再统一开 PR。计划内 Step「Commit」一律改为「暂不 commit，变更留在工作区」

## File Structure

| 文件 | 职责 |
| --- | --- |
| `apps/api/src/payments/wechat-pay-v3.client.ts` | 公钥配置、回调验签、应答验签、出站头、`isWechatPayV3EnvConfigured` |
| `apps/api/src/payments/wechat-pay-v3.client.spec.ts` | 公钥回调 / 应答验签 / 配置开闸单测 |
| `apps/api/.env.example` | 文档化 8 项支付变量 |
| `deploy/.env.example` | 部署侧占位 |
| `docs/deploy-docker.md` | 公钥开闸与 `NOTIFY_URL` 运维段 |
| `docs/adr/0014-paid-registration-and-settlement.md` | 实现备注改为公钥 |
| `docs/superpowers/plans/2026-10-24-paid-registration-payment.md` | 环境变量列表改为公钥（一处修订即可） |

---

### Task 1: 回调验签改为公钥 ID + 公钥 PEM

**Files:**
- Modify: `apps/api/src/payments/wechat-pay-v3.client.ts`
- Modify: `apps/api/src/payments/wechat-pay-v3.client.spec.ts`

**Interfaces:**
- Consumes: 现有 `parseWechatPayNotification`、`decryptWechatPayResource`
- Produces:
  - `WechatPayV3CryptoConfig = { apiV3Key: string; publicKeyPem: string; publicKeyId: string; now?: Date }`
  - `verifyWechatPaySignature({ timestamp, nonce, body, signature, publicKeyPem }): boolean`（原 `verifyWechatPayNotificationSignature`，参数改名）
  - `assertPublicKeyIdMatches(headerSerial, publicKeyId): void`（缺/不符 → `UnauthorizedException`）
  - 删除导出 `readPlatformCertificateSerial` 与对 `X509Certificate` 的依赖

- [x] **Step 1: 改写失败单测（公钥 serial）**

将 `wechat-pay-v3.client.spec.ts` 顶部平台证书夹具改为运行时 `generateKeyPairSync`，并固定：

```ts
const TEST_PUBLIC_KEY_ID = "PUB_KEY_ID_TEST_0001";
```

`buildSignedNotification` 返回 `publicKeyPem` / `publicKeyId`，默认 `wechatpay-serial: TEST_PUBLIC_KEY_ID`，用对应私钥签名。

把用例：

- `rejects notification when wechatpay-serial does not match platform cert`

改为：

```ts
it("rejects notification when wechatpay-serial does not match public key id", () => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signed = buildSignedNotification({
    timestamp,
    serial: "PUB_KEY_ID_WRONG",
  });

  expect(() =>
    parseWechatPayNotification(signed.headers, signed.body, {
      apiV3Key: signed.apiV3Key,
      publicKeyPem: signed.publicKeyPem,
      publicKeyId: signed.publicKeyId,
      now: new Date(Number(timestamp) * 1000),
    }),
  ).toThrow(UnauthorizedException);
});
```

同步改成功/过期 timestamp 用例的 config 字段为 `publicKeyPem` + `publicKeyId`。

- [x] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @activity/api exec vitest run src/payments/wechat-pay-v3.client.spec.ts`

Expected: FAIL（仍读 `platformCertPem` / 证书 serial）

- [x] **Step 3: 实现公钥回调验签**

在 `wechat-pay-v3.client.ts`：

1. 更新 `WechatPayV3CryptoConfig` 为 `publicKeyPem` + `publicKeyId`。
2. `verifyWechatPaySignature` 使用 `createPublicKey(publicKeyPem)`。
3. `assertPublicKeyIdMatches`：

```ts
function assertPublicKeyIdMatches(
  headerSerial: string | undefined,
  publicKeyId: string,
): void {
  if (!headerSerial?.trim() || headerSerial.trim() !== publicKeyId) {
    throw new UnauthorizedException("微信支付回调验签失败");
  }
}
```

4. `parseWechatPayNotification` 调用 `assertPublicKeyIdMatches(serial, config.publicKeyId)`，验签传入 `publicKeyPem`。
5. 删除 `readPlatformCertificateSerial`、`assertNotificationSerialMatches`、`X509Certificate` import。
6. `WechatPayV3Client.parseNotification` 暂可读旧 env 会在 Task 3 统一；本任务若类仍引用 `PLATFORM_CERT`，先改为：

```ts
publicKeyPem: readPem(config, "WECHAT_PAY_PUBLIC_KEY"),
publicKeyId: config.get<string>("WECHAT_PAY_PUBLIC_KEY_ID") ?? "",
```

（即使 `isWechatPayV3EnvConfigured` 尚未改，单测走纯函数不依赖类。）

- [x] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @activity/api exec vitest run src/payments/wechat-pay-v3.client.spec.ts`

Expected: PASS

- [x] **Step 5: 暂不 commit**

变更留在工作区。

---

### Task 2: 成功应答验签纯函数 + 单测

**Files:**
- Modify: `apps/api/src/payments/wechat-pay-v3.client.ts`
- Modify: `apps/api/src/payments/wechat-pay-v3.client.spec.ts`

**Interfaces:**
- Consumes: `buildWechatPayNotificationVerifyMessage`（与回调相同验签串）、`verifyWechatPaySignature`、`headerValue`
- Produces:
  - `export class WechatPayResponseVerifyError extends Error`：`message = "WECHAT_RESPONSE_VERIFY_FAILED"`；可选 `wechatCode = "WECHAT_RESPONSE_VERIFY_FAILED"`
  - `export function assertWechatPayResponseSignature(input: { headers: WechatPayNotificationHeaders; body: string; publicKeyPem: string; publicKeyId: string }): void`
    - 缺 `signature`/`timestamp`/`nonce`/`serial` → throw `WechatPayResponseVerifyError`
    - `serial !== publicKeyId`（原样）→ throw
    - 验签 false → throw
    - 通过则 return

- [x] **Step 1: Write failing tests**

在 spec 追加（复用 Task 1 的密钥对 helper；可抽 `signHttpMessage(privateKeyPem, timestamp, nonce, body)`）：

```ts
describe("assertWechatPayResponseSignature", () => {
  it("accepts a valid success response signature", () => {
    const { publicKeyPem, privateKeyPem, publicKeyId } = testKeyMaterial();
    const body = '{"prepay_id":"wx123"}';
    const timestamp = "1609459200";
    const nonce = "resp-nonce";
    const signature = signMessage(privateKeyPem, `${timestamp}\n${nonce}\n${body}\n`);
    expect(() =>
      assertWechatPayResponseSignature({
        headers: {
          "wechatpay-timestamp": timestamp,
          "wechatpay-nonce": nonce,
          "wechatpay-signature": signature,
          "wechatpay-serial": publicKeyId,
        },
        body,
        publicKeyPem,
        publicKeyId,
      }),
    ).not.toThrow();
  });

  it("rejects wrong serial without accepting body", () => {
    // ... serial = "PUB_KEY_ID_OTHER" → WechatPayResponseVerifyError
  });

  it("rejects bad signature", () => {
    // ... signature = "AAAA" → WechatPayResponseVerifyError
  });

  it("rejects missing wechatpay-signature header", () => {
    // ... → WechatPayResponseVerifyError
  });
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @activity/api exec vitest run src/payments/wechat-pay-v3.client.spec.ts`

Expected: FAIL（`assertWechatPayResponseSignature` 未导出）

- [x] **Step 3: Implement**

```ts
export class WechatPayResponseVerifyError extends Error {
  readonly wechatCode = "WECHAT_RESPONSE_VERIFY_FAILED";
  constructor() {
    super("WECHAT_RESPONSE_VERIFY_FAILED");
    this.name = "WechatPayResponseVerifyError";
  }
}

export function assertWechatPayResponseSignature(input: {
  headers: WechatPayNotificationHeaders;
  body: string;
  publicKeyPem: string;
  publicKeyId: string;
}): void {
  const signature = headerValue(input.headers, "wechatpay-signature");
  const timestamp = headerValue(input.headers, "wechatpay-timestamp");
  const nonce = headerValue(input.headers, "wechatpay-nonce");
  const serial = headerValue(input.headers, "wechatpay-serial");
  if (!signature || !timestamp || !nonce || !serial) {
    throw new WechatPayResponseVerifyError();
  }
  if (serial !== input.publicKeyId) {
    throw new WechatPayResponseVerifyError();
  }
  const ok = verifyWechatPaySignature({
    timestamp,
    nonce,
    body: input.body,
    signature,
    publicKeyPem: input.publicKeyPem,
  });
  if (!ok) {
    throw new WechatPayResponseVerifyError();
  }
}
```

说明：探测流量（签名含 `WECHATPAY/SIGNTEST/`）不特判，走验签失败即可。

- [x] **Step 4: Run tests — expect PASS**

Run: `pnpm --filter @activity/api exec vitest run src/payments/wechat-pay-v3.client.spec.ts`

- [x] **Step 5: 暂不 commit**

---

### Task 3: Client 出站头、`request()` 验签、env 开闸

**Files:**
- Modify: `apps/api/src/payments/wechat-pay-v3.client.ts`
- Modify: `apps/api/src/payments/wechat-pay-v3.client.spec.ts`

**Interfaces:**
- Consumes: `assertWechatPayResponseSignature`、`buildWechatPayAuthorizationHeader`
- Produces:
  - `isWechatPayV3EnvConfigured` 检查键改为含 `WECHAT_PAY_PUBLIC_KEY`、`WECHAT_PAY_PUBLIC_KEY_ID`，**去掉** `WECHAT_PAY_PLATFORM_CERT`
  - `WechatPayV3Client` 字段：`publicKeyPem`、`publicKeyId`（替换 `platformCertPem`）
  - `request()`：headers 增加 `Wechatpay-Serial: this.publicKeyId`；`response.ok` 时先 `assertWechatPayResponseSignature` 再 `JSON.parse`；非 ok 不验签，行为与现网一致

- [x] **Step 1: Write failing tests for env + fetch**

```ts
describe("isWechatPayV3EnvConfigured", () => {
  it("is false when only PLATFORM_CERT is set", () => {
    const config = {
      get: (key: string) =>
        ({
          WECHAT_PAY_MCH_ID: "1",
          WECHAT_PAY_APP_ID: "wx",
          WECHAT_PAY_MCH_SERIAL: "s",
          WECHAT_PAY_PRIVATE_KEY: "k",
          WECHAT_PAY_API_V3_KEY: "0123456789abcdef0123456789abcdef",
          WECHAT_PAY_NOTIFY_URL: "https://example.com/api/payments/wechat/notify",
          WECHAT_PAY_PLATFORM_CERT: "-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----",
        } as Record<string, string>)[key],
    } as ConfigService;
    expect(isWechatPayV3EnvConfigured(config)).toBe(false);
  });

  it("is true when public key env vars are set", () => {
    // 填齐 8 项含 PUBLIC_KEY / PUBLIC_KEY_ID → true
  });
});

describe("WechatPayV3Client.request headers and verify", () => {
  it("sends Wechatpay-Serial public key id and verifies ok response", async () => {
    // vi.stubGlobal fetch：捕获 headers；返回 200 + 用测试私钥签 body
    // new WechatPayV3Client(mockConfig) → createJsapi 或直接若 request 为 private，则通过 createJsapi 触发
  });

  it("throws WECHAT_RESPONSE_VERIFY_FAILED on bad ok-response signature", async () => {
    // fetch 200 但签名错误 → message === "WECHAT_RESPONSE_VERIFY_FAILED"
  });

  it("does not require response signature on non-2xx", async () => {
    // fetch 400 body {"code":"OUT_TRADE_NO_USED"} 无验签头 → 仍抛 WechatOutTradeNoUsedError / 映射 code
  });
});
```

实现提示：`createJsapi` 在验签通过后才读 `prepay_id`。mock `ConfigService.get` 返回测试密钥与 `PUB_KEY_ID_TEST_0001`。`afterEach` 调用 `vi.unstubAllGlobals()`。

- [x] **Step 2: Run — expect FAIL**

Run: `pnpm --filter @activity/api exec vitest run src/payments/wechat-pay-v3.client.spec.ts`

- [x] **Step 3: Implement client wiring**

`isWechatPayV3EnvConfigured` keys：

```ts
const keys = [
  "WECHAT_PAY_MCH_ID",
  "WECHAT_PAY_APP_ID",
  "WECHAT_PAY_MCH_SERIAL",
  "WECHAT_PAY_PRIVATE_KEY",
  "WECHAT_PAY_API_V3_KEY",
  "WECHAT_PAY_NOTIFY_URL",
  "WECHAT_PAY_PUBLIC_KEY",
  "WECHAT_PAY_PUBLIC_KEY_ID",
] as const;
```

构造函数：

```ts
this.publicKeyPem = readPem(config, "WECHAT_PAY_PUBLIC_KEY");
this.publicKeyId = config.get<string>("WECHAT_PAY_PUBLIC_KEY_ID") ?? "";
```

`request` 核心：

```ts
const response = await fetch(`${WECHAT_PAY_API_BASE}${urlPath}`, {
  method,
  headers: {
    Authorization: authorization,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "activity-api/wechat-pay-v3",
    "Wechatpay-Serial": this.publicKeyId,
  },
  body: method === "GET" ? undefined : body,
});

const text = await response.text();
if (!response.ok) {
  const payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  const code = payload.code as string | undefined;
  const err = new Error(code ?? `WECHAT_HTTP_${response.status}`);
  (err as Error & { wechatCode?: string }).wechatCode = code;
  throw err;
}

assertWechatPayResponseSignature({
  headers: response.headers as unknown as WechatPayNotificationHeaders,
  // Node fetch Headers：用 Object.fromEntries(response.headers.entries()) 更稳妥
  body: text,
  publicKeyPem: this.publicKeyPem,
  publicKeyId: this.publicKeyId,
});

return text ? (JSON.parse(text) as Record<string, unknown>) : {};
```

注意：把 `Headers` 转成普通对象再交给 `headerValue`：

```ts
const headerObj = Object.fromEntries(response.headers.entries());
```

空 body 的 2xx（如 close）：`body` 传 `""`，验签串末尾仍为 `\n`。

- [x] **Step 4: Run payments + related tests**

Run:

```bash
pnpm --filter @activity/api exec vitest run src/payments/wechat-pay-v3.client.spec.ts src/payments/payments.service.spec.ts
```

Expected: PASS（Fake 路径不受影响）

- [x] **Step 5: 暂不 commit**

---

### Task 4: 环境变量示例、部署文档、ADR / 旧计划修订

**Files:**
- Modify: `apps/api/.env.example`
- Modify: `deploy/.env.example`
- Modify: `docs/deploy-docker.md`
- Modify: `docs/adr/0014-paid-registration-and-settlement.md`
- Modify: `docs/superpowers/plans/2026-10-24-paid-registration-payment.md`（环境变量那一行）
- Modify: `docs/superpowers/specs/2026-12-01-wechat-pay-public-key-verify-design.md`（状态可保持 Approved）

**Interfaces:**
- Consumes: 规格 §3 变量表
- Produces: 运维可按文档填齐 8 项并设置 `NOTIFY_URL`

- [x] **Step 1: 更新 `.env.example`**

在 `apps/api/.env.example` 与 `deploy/.env.example` 追加（占位为空，勿写真实密钥）：

```bash
# 微信支付 APIv3（公钥模式）。缺任一则收费报名返回 PAYMENT_UNAVAILABLE。
# NOTIFY_URL 须为公网 HTTPS，例如 https://<CADDY_DOMAIN>/api/payments/wechat/notify
WECHAT_PAY_MCH_ID=
WECHAT_PAY_APP_ID=
WECHAT_PAY_MCH_SERIAL=
WECHAT_PAY_PRIVATE_KEY=
WECHAT_PAY_API_V3_KEY=
WECHAT_PAY_NOTIFY_URL=
WECHAT_PAY_PUBLIC_KEY=
WECHAT_PAY_PUBLIC_KEY_ID=
```

- [x] **Step 2: 在 `docs/deploy-docker.md` 增加「微信支付公钥开闸」小节**

内容要点（写成正式段落）：

1. 商户平台下载公钥与 `PUB_KEY_ID_…`，配置上表变量；`WECHAT_PAY_APP_ID` 与 `WEIXIN_APPID` 一致。
2. `WECHAT_PAY_NOTIFY_URL=https://<CADDY_DOMAIN>/api/payments/wechat/notify`。
3. 代码部署后在商户平台**启用公钥模式**再测支付。
4. 改 env 后 `./deploy/ctl.sh release`（或现有重启方式）使 API 进程重载。

- [x] **Step 3: 修订 ADR-0014 实现备注**

在实现备注中加一句：验签材料为微信支付公钥（`WECHAT_PAY_PUBLIC_KEY` / `WECHAT_PAY_PUBLIC_KEY_ID`），见 `2026-12-01-wechat-pay-public-key-verify-design.md`；不再使用平台证书。

旧支付计划 `2026-10-24-paid-registration-payment.md` 第 56 行附近：把 `WECHAT_PAY_PLATFORM_CERT` 换成公钥两项，并注明已被 2026-12-01 规格取代验签方式。

- [x] **Step 4: 自检无 PLATFORM_CERT 残留（代码）**

Run: `rg "WECHAT_PAY_PLATFORM_CERT|platformCertPem|readPlatformCertificateSerial" apps/api docs --glob '!**/2026-10-24-paid-registration-payment.md'`

Expected: 代码与 ADR/deploy/example 无残留；旧计划仅允许在「历史修订说明」中提及旧名。

- [x] **Step 5: 暂不 commit**

---

### Task 5: 回归与真机验收清单勾选准备

**Files:**
- 无强制代码改动；可在规格 §6 或本计划末尾保留手测清单

- [x] **Step 1: API 支付相关自动化回归**

Run:

```bash
pnpm --filter @activity/api exec vitest run src/payments src/registrations/registrations.service.spec.ts
pnpm --filter @activity/api exec tsc -p tsconfig.build.json --noEmit
```

Expected: tests PASS；`tsc` 无报错。

- [x] **Step 2: 对照规格 §6 列出部署手测步骤（执行时由人操作）**

1. 服务器填齐 8 项 env，商户平台启用公钥，重启 API。
2. 收费活动支付成功 → 报名 `confirmed`。
3. 待支付复用 `prepayId`。
4. 可退取消 → 退款成功。
5. 错 `PUBLIC_KEY_ID` → 不得误确认。

- [x] **Step 3: 暂不 commit；全部任务完成后由用户指示再开 PR**

---

## Spec coverage (self-review)

| 规格章节 | 任务 |
| --- | --- |
| §3 配置 8 项 / 删 PLATFORM_CERT | Task 3、4 |
| §4 出站 Wechatpay-Serial + 2xx 验签 + 非 2xx 不验 | Task 2、3 |
| §4.4 探测流量不特判 | Task 2（失败路径） |
| §5 回调公钥验签 | Task 1 |
| §6 错误矩阵 / 真机清单 | Task 3 行为 + Task 5 |
| §7 ADR / env 文档 | Task 4 |
| §8 单元测试要点 | Task 1–3 |

## Placeholder / consistency check

- 无 TBD；错误码统一 `WECHAT_RESPONSE_VERIFY_FAILED`
- Config 字段名统一 `publicKeyPem` / `publicKeyId`
- 提交按 Global Constraints 延后
