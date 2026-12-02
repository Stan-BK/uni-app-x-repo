# 发布者提现实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 发布者在小程序钱包页发起提现，后端扣减可用余额并创建微信商家转账单（用户确认模式），用户在微信内确认收款后到账；失败、过期、撤销时退回余额。

**Architecture:** 新增 `withdrawals` 模块。发起时在事务内锁 `WalletAccount` 行、扣减余额、写 `withdrawal_debit` 流水并插入 `creating` 提现单；事务外调用 `WechatTransferPort` 创建转账单。状态以查单为准：微信回调只取出 `out_bill_no` 后触发查单，进程内每分钟扫描补偿非终态单据。终态迁移用 `updateMany` 条件更新保证退款只发生一次。不引入 Redis / MQ。

**Tech Stack:** NestJS 11、Prisma 6（PostgreSQL）、Vitest（`describeDb` 在无 `DATABASE_URL` 时跳过）、`@activity/shared`、uni-app（微信小程序）、Vue 3 + Element Plus（Admin）。

**设计依据：** [ADR-0020](../../adr/0020-publisher-withdrawal.md)、[发布者提现设计规格](../specs/2026-12-02-publisher-withdrawal-design.md)。

---

## 文件结构总览

| 路径 | 职责 |
| --- | --- |
| `apps/api/prisma/schema.prisma` | `Withdrawal` 模型、`WithdrawalStatus`、`LedgerEntryType` 新值、`User.withdrawals` |
| `apps/api/prisma/migrations/20261202130000_publisher_withdrawal/migration.sql` | 迁移 |
| `packages/shared/src/withdrawal.ts` | 状态常量、金额上下限、错误码、`WithdrawalItem` 类型（新） |
| `packages/shared/src/wallet.ts` | `WalletView.withdrawingCents`、流水类型与标签 |
| `apps/api/src/withdrawals/withdrawal.rules.ts` | 纯函数：金额校验、微信状态映射、未查到单判定（新） |
| `apps/api/src/withdrawals/wechat-transfer.port.ts` | 端口接口与类型（新） |
| `apps/api/src/withdrawals/wechat-transfer.client.ts` | 微信商家转账 V3 HTTP 客户端 + 回调解析（新） |
| `apps/api/src/withdrawals/fake-wechat-transfer.ts` | 本地/测试用假实现（新） |
| `apps/api/src/withdrawals/withdrawals.service.ts` | 发起、同步、退款（核心）（新） |
| `apps/api/src/withdrawals/withdrawals.scanner.ts` | 每分钟补偿（新） |
| `apps/api/src/withdrawals/withdrawals.controller.ts` | `/me/withdrawals`（新） |
| `apps/api/src/withdrawals/transfer-notify.controller.ts` | `/payments/wechat/transfer-notify`（新） |
| `apps/api/src/withdrawals/dto/*.ts` | 请求 DTO（新） |
| `apps/api/src/withdrawals/withdrawals.module.ts` | 模块装配（新） |
| `apps/api/src/settlement/settlement.service.ts` | 钱包摘要增加 `withdrawingCents`；流水标题 |
| `apps/api/src/settlement/settlement.pending.spec.ts` | mock 补充 `withdrawal.aggregate` |
| `apps/api/src/app.module.ts` | 注册 `WithdrawalsModule`、`AdminWithdrawalsModule` |
| `apps/api/src/admin-withdrawals/*` | Admin 只读列表（新） |
| `apps/mp/src/api/withdrawals.ts` | 小程序 API（新） |
| `apps/mp/src/utils/uuid.ts` | 生成 requestId（新） |
| `apps/mp/src/pages/mine/withdraw.vue` | 提现页（新） |
| `apps/mp/src/pages/mine/wallet.vue` | 增加「提现」入口 |
| `apps/mp/src/pages.json` | 注册新页面 |
| `apps/admin/src/api/admin.ts` | `listWithdrawals` |
| `apps/admin/src/views/Withdrawals.vue` | 只读列表页（新） |
| `apps/admin/src/router.ts`、`apps/admin/src/navigation.ts` | 注册路由与菜单 |

---

## Task 1: Prisma 模型与迁移

**Files:**
- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/20261202130000_publisher_withdrawal/migration.sql`

- [ ] **Step 1: 修改 schema**

在 `apps/api/prisma/schema.prisma` 中：

把 `LedgerEntryType` 改为：

```prisma
enum LedgerEntryType {
  settlement_credit
  withdrawal_debit
  withdrawal_refund
}
```

在 `LedgerEntryType` 之后新增枚举与模型：

```prisma
enum WithdrawalStatus {
  creating
  transferring
  succeeded
  failed
}

model Withdrawal {
  id             String           @id @default(cuid())
  userId         String
  /// 客户端幂等键（UUID），同一用户同一键只会产生一笔提现单
  requestId      String
  /// 商户单号：创建时生成，之后固定，<=32 位字母数字
  outBillNo      String           @unique
  /// 微信转账单号，受理后才有
  transferBillNo String?          @unique
  amountCents    Int
  status         WithdrawalStatus
  /// 拉起「确认收款」页所需的 package_info，仅 WAIT_USER_CONFIRM 时有效
  packageInfo    String?
  /// 最近一次微信单据状态（原样保存，便于排查）
  wechatState    String?
  failReason     String?
  createdAt      DateTime         @default(now())
  updatedAt      DateTime         @updatedAt
  finishedAt     DateTime?
  user           User             @relation(fields: [userId], references: [id])

  @@unique([userId, requestId])
  @@index([status, createdAt])
}
```

在 `model User` 的关系列表中（`wallet WalletAccount?` 之后）增加一行：

```prisma
  withdrawals   Withdrawal[]
```

- [ ] **Step 2: 生成迁移**

Run: `cd apps/api && pnpm exec prisma migrate dev --name publisher_withdrawal --create-only`

Expected: 在 `prisma/migrations/` 下生成新目录。若本机没有数据库，改用下一步手写 SQL，并在 `migration_lock.toml` 之外不做其他改动。

- [ ] **Step 3: 校对迁移 SQL**

确认生成的 `migration.sql` 包含以下语句（若 Prisma 生成的顺序或命名不同，以生成结果为准，但语义必须一致）：

```sql
-- AlterEnum
ALTER TYPE "LedgerEntryType" ADD VALUE 'withdrawal_debit';
ALTER TYPE "LedgerEntryType" ADD VALUE 'withdrawal_refund';

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('creating', 'transferring', 'succeeded', 'failed');

-- CreateTable
CREATE TABLE "Withdrawal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "outBillNo" TEXT NOT NULL,
    "transferBillNo" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" "WithdrawalStatus" NOT NULL,
    "packageInfo" TEXT,
    "wechatState" TEXT,
    "failReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Withdrawal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Withdrawal_amountCents_positive" CHECK ("amountCents" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "Withdrawal_outBillNo_key" ON "Withdrawal"("outBillNo");
CREATE UNIQUE INDEX "Withdrawal_transferBillNo_key" ON "Withdrawal"("transferBillNo");
CREATE UNIQUE INDEX "Withdrawal_userId_requestId_key" ON "Withdrawal"("userId", "requestId");
CREATE INDEX "Withdrawal_status_createdAt_idx" ON "Withdrawal"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
```

- [ ] **Step 4: 应用迁移并生成客户端**

Run: `cd apps/api && pnpm exec prisma migrate deploy && pnpm exec prisma generate`

Expected: 迁移成功，`Prisma Client` 生成完成，无报错。

- [ ] **Step 5: 类型检查**

Run: `cd apps/api && pnpm type-check`

Expected: PASS（新增模型尚未被使用，不应有错误）。

- [ ] **Step 6: 提交**

```bash
git add apps/api/prisma
git commit -m "feat(api): 提现模型与迁移（Withdrawal、withdrawal 流水类型）ADR-0020"
```

---

## Task 2: shared 类型与常量

**Files:**
- Create: `packages/shared/src/withdrawal.ts`
- Modify: `packages/shared/src/wallet.ts`
- Modify: `packages/shared/src/index.ts`

- [ ] **Step 1: 新建 `packages/shared/src/withdrawal.ts`**

```ts
/** 提现单状态，与 Prisma WithdrawalStatus 取值一致 */
export const WithdrawalStatusCode = {
  Creating: "creating",
  Transferring: "transferring",
  Succeeded: "succeeded",
  Failed: "failed",
} as const;
export type WithdrawalStatusValue =
  (typeof WithdrawalStatusCode)[keyof typeof WithdrawalStatusCode];

export const WITHDRAWAL_STATUS_LABEL: Record<WithdrawalStatusValue, string> = {
  creating: "提交中",
  transferring: "待确认收款",
  succeeded: "已到账",
  failed: "已退回",
};

/** 单笔提现下限：10 元（分） */
export const WITHDRAW_MIN_CENTS = 1000;
/** 单笔提现上限：1999.99 元（分）。低于 2000 元，微信不要求收款人实名（ADR-0020 决策 3） */
export const WITHDRAW_MAX_CENTS = 199999;

export const WithdrawalErrorCode = {
  AmountTooSmall: "WITHDRAW_AMOUNT_TOO_SMALL",
  AmountTooLarge: "WITHDRAW_AMOUNT_TOO_LARGE",
  InsufficientBalance: "WITHDRAW_INSUFFICIENT_BALANCE",
  NotFound: "WITHDRAW_NOT_FOUND",
  NeedWechatLogin: "WITHDRAW_NEED_WECHAT_LOGIN",
} as const;
export type WithdrawalErrorCode =
  (typeof WithdrawalErrorCode)[keyof typeof WithdrawalErrorCode];

/** 小程序拉起「确认收款」页所需参数 */
export type WithdrawalPackage = {
  appId: string;
  mchId: string;
  package: string;
};

export type WithdrawalItem = {
  id: string;
  amountCents: number;
  status: WithdrawalStatusValue;
  failReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** 仅 transferring 且微信仍为待确认时返回 */
  package: WithdrawalPackage | null;
};

/** Admin 只读列表行 */
export type AdminWithdrawalRow = {
  id: string;
  userId: string;
  amountCents: number;
  status: WithdrawalStatusValue;
  failReason: string | null;
  outBillNo: string;
  transferBillNo: string | null;
  wechatState: string | null;
  createdAt: string;
  finishedAt: string | null;
};
```

- [ ] **Step 2: 修改 `packages/shared/src/wallet.ts`**

把 `LedgerEntryType` 与标签替换为：

```ts
/** 与 Prisma LedgerEntryType 对齐 */
export const LedgerEntryType = {
  SettlementCredit: "settlement_credit",
  WithdrawalDebit: "withdrawal_debit",
  WithdrawalRefund: "withdrawal_refund",
} as const;
export type LedgerEntryType =
  (typeof LedgerEntryType)[keyof typeof LedgerEntryType];

export const LEDGER_ENTRY_TYPE_LABEL: Record<LedgerEntryType, string> = {
  settlement_credit: "结算入账",
  withdrawal_debit: "提现",
  withdrawal_refund: "提现退回",
};
```

把 `WalletView` 改为：

```ts
export type WalletView = {
  availableCents: number;
  pendingCents: number;
  /** 提现中（创建中 + 待确认收款 + 处理中）金额合计 */
  withdrawingCents: number;
};
```

- [ ] **Step 3: 导出**

在 `packages/shared/src/index.ts` 末尾追加：

```ts
export * from "./withdrawal";
```

- [ ] **Step 4: 构建 shared 并检查**

Run: `pnpm --filter @activity/shared build && pnpm --filter @activity/shared type-check`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/shared
git commit -m "feat(shared): 提现状态、金额上下限、错误码与钱包提现字段"
```

---

## Task 3: 纯规则函数（金额、状态映射）

**Files:**
- Create: `apps/api/src/withdrawals/withdrawal.rules.ts`
- Test: `apps/api/src/withdrawals/withdrawal.rules.spec.ts`

- [ ] **Step 1: 写失败测试**

创建 `apps/api/src/withdrawals/withdrawal.rules.spec.ts`：

```ts
import { WithdrawalErrorCode } from "@activity/shared";
import { WithdrawalStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  isNotFoundAfterCreate,
  isTerminalWithdrawalStatus,
  mapWechatTransferState,
  newOutBillNo,
  validateWithdrawAmount,
} from "./withdrawal.rules";

describe("validateWithdrawAmount", () => {
  it("rejects below 10 yuan", () => {
    expect(validateWithdrawAmount(999)).toBe(
      WithdrawalErrorCode.AmountTooSmall,
    );
  });

  it("accepts exactly 10 yuan", () => {
    expect(validateWithdrawAmount(1000)).toBeNull();
  });

  it("accepts 1999.99 yuan", () => {
    expect(validateWithdrawAmount(199999)).toBeNull();
  });

  it("rejects 2000 yuan (real-name collection not in scope)", () => {
    expect(validateWithdrawAmount(200000)).toBe(
      WithdrawalErrorCode.AmountTooLarge,
    );
  });
});

describe("mapWechatTransferState", () => {
  it.each([
    ["ACCEPTED", "transferring"],
    ["WAIT_USER_CONFIRM", "transferring"],
    ["PROCESSING", "transferring"],
    ["TRANSFERING", "transferring"],
    ["CANCELING", "transferring"],
    ["SUCCESS", "succeeded"],
    ["FAIL", "failed"],
    ["CANCELLED", "failed"],
  ])("maps %s to %s", (state, expected) => {
    expect(mapWechatTransferState(state)).toBe(expected);
  });

  it("treats unknown states as still in flight", () => {
    expect(mapWechatTransferState("SOMETHING_NEW")).toBe("transferring");
  });
});

describe("isTerminalWithdrawalStatus", () => {
  it("treats succeeded and failed as terminal", () => {
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.succeeded)).toBe(true);
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.failed)).toBe(true);
  });

  it("treats creating and transferring as non-terminal", () => {
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.creating)).toBe(false);
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.transferring)).toBe(
      false,
    );
  });
});

describe("isNotFoundAfterCreate", () => {
  const createdAt = new Date("2030-07-01T00:00:00.000Z");

  it("waits within one hour", () => {
    expect(
      isNotFoundAfterCreate(createdAt, new Date("2030-07-01T00:59:00.000Z")),
    ).toBe(false);
  });

  it("gives up after one hour", () => {
    expect(
      isNotFoundAfterCreate(createdAt, new Date("2030-07-01T01:00:00.000Z")),
    ).toBe(true);
  });
});

describe("newOutBillNo", () => {
  it("produces alphanumeric identifiers within 32 chars", () => {
    const no = newOutBillNo();
    expect(no).toMatch(/^[A-Za-z0-9]{1,32}$/);
    expect(no).not.toBe(newOutBillNo());
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawal.rules.spec.ts`

Expected: FAIL，报 `Cannot find module './withdrawal.rules'`。

- [ ] **Step 3: 实现**

创建 `apps/api/src/withdrawals/withdrawal.rules.ts`：

```ts
import { randomBytes } from "node:crypto";
import {
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
  WithdrawalErrorCode,
  WithdrawalStatusCode,
  type WithdrawalStatusValue,
} from "@activity/shared";

/** 创建接口超时/非 200 后，查不到单的最长等待时间（规格 §6.3） */
export const NOT_FOUND_WINDOW_MS = 60 * 60 * 1000;

export type WechatTransferState =
  | "ACCEPTED"
  | "WAIT_USER_CONFIRM"
  | "PROCESSING"
  | "TRANSFERING"
  | "CANCELING"
  | "SUCCESS"
  | "FAIL"
  | "CANCELLED";

export function validateWithdrawAmount(
  amountCents: number,
): WithdrawalErrorCode | null {
  if (amountCents < WITHDRAW_MIN_CENTS) {
    return WithdrawalErrorCode.AmountTooSmall;
  }
  if (amountCents > WITHDRAW_MAX_CENTS) {
    return WithdrawalErrorCode.AmountTooLarge;
  }
  return null;
}

/** 微信单据状态 → 内部状态（ADR-0020 决策 5） */
export function mapWechatTransferState(
  state: string,
): Exclude<WithdrawalStatusValue, "creating"> {
  if (state === "SUCCESS") return WithdrawalStatusCode.Succeeded;
  if (state === "FAIL" || state === "CANCELLED") {
    return WithdrawalStatusCode.Failed;
  }
  return WithdrawalStatusCode.Transferring;
}

export function isTerminalWithdrawalStatus(status: string): boolean {
  return status === WithdrawalStatusCode.Succeeded ||
    status === WithdrawalStatusCode.Failed;
}

export function isNotFoundAfterCreate(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= NOT_FOUND_WINDOW_MS;
}

/** 商户单号：字母数字，26 位，创建后固定 */
export function newOutBillNo(): string {
  return `WD${randomBytes(12).toString("hex")}`;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawal.rules.spec.ts`

Expected: PASS（全部用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/api/src/withdrawals/withdrawal.rules.ts apps/api/src/withdrawals/withdrawal.rules.spec.ts
git commit -m "feat(api): 提现纯规则（金额上下限、微信状态映射、查单窗口）"
```

---

## Task 4: 微信商家转账端口、客户端与回调解析

**Files:**
- Create: `apps/api/src/withdrawals/wechat-transfer.port.ts`
- Create: `apps/api/src/withdrawals/wechat-transfer.client.ts`
- Create: `apps/api/src/withdrawals/fake-wechat-transfer.ts`
- Modify: `apps/api/src/payments/wechat-pay-v3.client.ts`（导出 `assertNotificationTimestampFresh`）
- Test: `apps/api/src/withdrawals/wechat-transfer.client.spec.ts`

- [ ] **Step 1: 导出复用函数**

在 `apps/api/src/payments/wechat-pay-v3.client.ts` 中，把

```ts
function assertNotificationTimestampFresh(timestamp: string, now: Date): void {
```

改为

```ts
export function assertNotificationTimestampFresh(
  timestamp: string,
  now: Date,
): void {
```

- [ ] **Step 2: 端口**

创建 `apps/api/src/withdrawals/wechat-transfer.port.ts`：

```ts
import type { WechatTransferState } from "./withdrawal.rules";

export const WECHAT_TRANSFER_PORT = Symbol("WECHAT_TRANSFER_PORT");

export type CreateTransferBillResult = {
  transferBillNo: string;
  state: WechatTransferState;
  /** 拉起确认收款页用的 package_info */
  packageInfo: string | null;
};

export type QueryTransferBillResult =
  | { found: false }
  | {
      found: true;
      transferBillNo: string;
      state: WechatTransferState;
      failReason: string | null;
    };

export type TransferNotification = {
  outBillNo: string;
  transferBillNo: string;
  state: WechatTransferState;
  failReason: string | null;
};

export interface WechatTransferPort {
  createBill(input: {
    outBillNo: string;
    openid: string;
    amountCents: number;
    remark: string;
  }): Promise<CreateTransferBillResult>;

  queryByOutBillNo(outBillNo: string): Promise<QueryTransferBillResult>;
}
```

- [ ] **Step 3: 写回调解析的失败测试**

创建 `apps/api/src/withdrawals/wechat-transfer.client.spec.ts`：

```ts
import { createCipheriv, generateKeyPairSync, randomBytes, createSign } from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { parseWechatTransferNotification } from "./wechat-transfer.client";

const API_V3_KEY = "0123456789abcdef0123456789abcdef"; // 32 bytes

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function encryptResource(plain: object, nonce: string, aad: string) {
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(API_V3_KEY, "utf8"),
    Buffer.from(nonce, "utf8"),
  );
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(plain), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([encrypted, cipher.getAuthTag()]).toString("base64");
}

function signedNotification(plain: object, timestamp: string, nonce: string) {
  const nonceStr = nonce;
  const aad = "transfer-notify";
  const body = JSON.stringify({
    event_type: "MCHTRANSFER.BILL.FINISHED",
    resource: {
      algorithm: "AEAD_AES_256_GCM",
      ciphertext: encryptResource(plain, nonceStr, aad),
      nonce: nonceStr,
      associated_data: aad,
    },
  });
  const message = `${timestamp}\n${nonce}\n${body}\n`;
  const signature = createSign("RSA-SHA256")
    .update(message)
    .sign(privateKey, "base64");
  return {
    body,
    headers: {
      "wechatpay-serial": "PUB_KEY_ID_TEST",
      "wechatpay-timestamp": timestamp,
      "wechatpay-nonce": nonce,
      "wechatpay-signature": signature,
    },
  };
}

const config = {
  apiV3Key: API_V3_KEY,
  publicKeyPem: publicKey,
  publicKeyId: "PUB_KEY_ID_TEST",
};

describe("parseWechatTransferNotification", () => {
  it("verifies signature and returns decrypted bill fields", () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(6).toString("hex");
    const { body, headers } = signedNotification(
      {
        out_bill_no: "WDabc",
        transfer_bill_no: "1330000001",
        state: "SUCCESS",
        fail_reason: null,
      },
      ts,
      nonce,
    );

    const parsed = parseWechatTransferNotification(headers, body, config);

    expect(parsed).toEqual({
      outBillNo: "WDabc",
      transferBillNo: "1330000001",
      state: "SUCCESS",
      failReason: null,
    });
  });

  it("rejects a tampered body", () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(6).toString("hex");
    const { body, headers } = signedNotification(
      { out_bill_no: "WDabc", transfer_bill_no: "1", state: "SUCCESS" },
      ts,
      nonce,
    );
    expect(() =>
      parseWechatTransferNotification(headers, body + " ", config),
    ).toThrow(UnauthorizedException);
  });

  it("rejects a stale timestamp", () => {
    const ts = "1000000000";
    const nonce = randomBytes(6).toString("hex");
    const { body, headers } = signedNotification(
      { out_bill_no: "WDabc", transfer_bill_no: "1", state: "SUCCESS" },
      ts,
      nonce,
    );
    expect(() =>
      parseWechatTransferNotification(headers, body, config),
    ).toThrow(UnauthorizedException);
  });
});
```

- [ ] **Step 4: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/wechat-transfer.client.spec.ts`

Expected: FAIL，报 `parseWechatTransferNotification` 未导出。

- [ ] **Step 5: 实现客户端与解析**

创建 `apps/api/src/withdrawals/wechat-transfer.client.ts`：

```ts
import { randomBytes } from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import {
  assertNotificationTimestampFresh,
  assertWechatPayResponseSignature,
  buildWechatPayAuthorizationHeader,
  decryptWechatPayResource,
  verifyWechatPaySignature,
  type WechatPayNotificationHeaders,
} from "../payments/wechat-pay-v3.client";
import type {
  CreateTransferBillResult,
  QueryTransferBillResult,
  TransferNotification,
  WechatTransferPort,
} from "./wechat-transfer.port";
import type { WechatTransferState } from "./withdrawal.rules";

const WECHAT_PAY_API_BASE = "https://api.mch.weixin.qq.com";
const TRANSFER_BILLS_PATH = "/v3/fund-app/mch-transfer/transfer-bills";
const REQUEST_TIMEOUT_MS = 10_000;

export function isWechatTransferConfigured(config: ConfigService): boolean {
  const keys = [
    "WECHAT_PAY_MCH_ID",
    "WECHAT_PAY_APP_ID",
    "WECHAT_PAY_MCH_SERIAL",
    "WECHAT_PAY_PRIVATE_KEY",
    "WECHAT_PAY_API_V3_KEY",
    "WECHAT_PAY_PUBLIC_KEY",
    "WECHAT_PAY_PUBLIC_KEY_ID",
    "WECHAT_TRANSFER_SCENE_ID",
    "WECHAT_TRANSFER_REPORT_INFO_TYPE",
    "WECHAT_TRANSFER_REPORT_INFO_CONTENT",
    "WECHAT_TRANSFER_NOTIFY_URL",
  ] as const;
  return keys.every((key) => Boolean(config.get<string>(key)?.trim()));
}

function readPem(config: ConfigService, key: string): string {
  return (config.get<string>(key) ?? "").replace(/\\n/g, "\n");
}

function randomNonceStr(length: number): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i += 1) {
    result += chars[bytes[i]! % chars.length]!;
  }
  return result;
}

function headerValue(
  headers: WechatPayNotificationHeaders,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) return value[0];
  return undefined;
}

/** 解析并验签商家转账回调；只返回可信的 out_bill_no，状态仍以查单为准 */
export function parseWechatTransferNotification(
  headers: WechatPayNotificationHeaders,
  rawBody: Buffer | string,
  config: {
    apiV3Key: string;
    publicKeyPem: string;
    publicKeyId: string;
    now?: Date;
  },
): TransferNotification {
  const signature = headerValue(headers, "wechatpay-signature");
  const timestamp = headerValue(headers, "wechatpay-timestamp");
  const nonce = headerValue(headers, "wechatpay-nonce");
  const serial = headerValue(headers, "wechatpay-serial");
  if (!signature || !timestamp || !nonce || serial !== config.publicKeyId) {
    throw new UnauthorizedException("微信支付回调验签失败");
  }
  assertNotificationTimestampFresh(timestamp, config.now ?? new Date());

  const body =
    typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const verified = verifyWechatPaySignature({
    timestamp,
    nonce,
    body,
    signature,
    publicKeyPem: config.publicKeyPem,
  });
  if (!verified) {
    throw new UnauthorizedException("微信支付回调验签失败");
  }

  const envelope = JSON.parse(body) as {
    resource?: { ciphertext?: string; nonce?: string; associated_data?: string };
  };
  const resource = envelope.resource;
  if (!resource?.ciphertext || !resource.nonce) {
    throw new UnauthorizedException("微信支付回调资源无效");
  }
  const plaintext = decryptWechatPayResource({
    ciphertext: resource.ciphertext,
    nonce: resource.nonce,
    associatedData: resource.associated_data ?? "",
    apiV3Key: config.apiV3Key,
  });
  const bill = JSON.parse(plaintext) as {
    out_bill_no?: string;
    transfer_bill_no?: string;
    state?: string;
    fail_reason?: string;
  };
  if (!bill.out_bill_no) {
    throw new UnauthorizedException("微信支付回调资源无效");
  }
  return {
    outBillNo: bill.out_bill_no,
    transferBillNo: bill.transfer_bill_no ?? "",
    state: (bill.state ?? "PROCESSING") as WechatTransferState,
    failReason: bill.fail_reason ?? null,
  };
}

export class WechatTransferV3Client implements WechatTransferPort {
  private readonly appId: string;
  private readonly mchId: string;
  private readonly mchSerial: string;
  private readonly privateKeyPem: string;
  private readonly apiV3Key: string;
  private readonly publicKeyPem: string;
  private readonly publicKeyId: string;
  private readonly sceneId: string;
  private readonly reportInfoType: string;
  private readonly reportInfoContent: string;
  private readonly notifyUrl: string;

  constructor(config: ConfigService) {
    this.appId = config.get<string>("WECHAT_PAY_APP_ID") ?? "";
    this.mchId = config.get<string>("WECHAT_PAY_MCH_ID") ?? "";
    this.mchSerial = config.get<string>("WECHAT_PAY_MCH_SERIAL") ?? "";
    this.privateKeyPem = readPem(config, "WECHAT_PAY_PRIVATE_KEY");
    this.apiV3Key = config.get<string>("WECHAT_PAY_API_V3_KEY") ?? "";
    this.publicKeyPem = readPem(config, "WECHAT_PAY_PUBLIC_KEY");
    this.publicKeyId =
      config.get<string>("WECHAT_PAY_PUBLIC_KEY_ID")?.trim() ?? "";
    this.sceneId = config.get<string>("WECHAT_TRANSFER_SCENE_ID") ?? "";
    this.reportInfoType =
      config.get<string>("WECHAT_TRANSFER_REPORT_INFO_TYPE") ?? "";
    this.reportInfoContent =
      config.get<string>("WECHAT_TRANSFER_REPORT_INFO_CONTENT") ?? "";
    this.notifyUrl = config.get<string>("WECHAT_TRANSFER_NOTIFY_URL") ?? "";
  }

  async createBill(input: {
    outBillNo: string;
    openid: string;
    amountCents: number;
    remark: string;
  }): Promise<CreateTransferBillResult> {
    const body = JSON.stringify({
      appid: this.appId,
      out_bill_no: input.outBillNo,
      transfer_scene_id: this.sceneId,
      // 微信文档：必填。内容须与商户平台该转账场景的报备要求一致（ops 配置）
      transfer_scene_report_infos: [
        {
          info_type: this.reportInfoType,
          info_content: this.reportInfoContent,
        },
      ],
      openid: input.openid,
      transfer_amount: input.amountCents,
      transfer_remark: input.remark,
      notify_url: this.notifyUrl,
    });
    const res = await this.request("POST", TRANSFER_BILLS_PATH, body);
    return {
      transferBillNo: String(res.transfer_bill_no),
      state: res.state as WechatTransferState,
      packageInfo: (res.package_info as string | undefined) ?? null,
    };
  }

  async queryByOutBillNo(outBillNo: string): Promise<QueryTransferBillResult> {
    const urlPath = `${TRANSFER_BILLS_PATH}/out-bill-no/${encodeURIComponent(outBillNo)}`;
    try {
      const res = await this.request("GET", urlPath, "");
      return {
        found: true,
        transferBillNo: String(res.transfer_bill_no),
        state: res.state as WechatTransferState,
        failReason: (res.fail_reason as string | undefined) ?? null,
      };
    } catch (error) {
      if ((error as { wechatCode?: string }).wechatCode === "NOT_FOUND") {
        return { found: false };
      }
      throw error;
    }
  }

  private async request(
    method: string,
    urlPath: string,
    body: string,
  ): Promise<Record<string, unknown>> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomNonceStr(32);
    const authorization = buildWechatPayAuthorizationHeader({
      method,
      urlPath,
      timestamp,
      nonce,
      body,
      privateKeyPem: this.privateKeyPem,
      mchId: this.mchId,
      mchSerial: this.mchSerial,
    });

    const response = await fetch(`${WECHAT_PAY_API_BASE}${urlPath}`, {
      method,
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "activity-api/wechat-transfer-v3",
        "Wechatpay-Serial": this.publicKeyId,
      },
      body: method === "GET" ? undefined : body,
      // 发起转账可能在事务外长时间挂起，必须有超时兜底（超时后走查单路径，不换单号）
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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
      headers: Object.fromEntries(response.headers.entries()),
      body: text,
      publicKeyPem: this.publicKeyPem,
      publicKeyId: this.publicKeyId,
    });
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }
}
```

- [ ] **Step 6: 假实现**

创建 `apps/api/src/withdrawals/fake-wechat-transfer.ts`：

```ts
import type {
  CreateTransferBillResult,
  QueryTransferBillResult,
  WechatTransferPort,
} from "./wechat-transfer.port";
import type { WechatTransferState } from "./withdrawal.rules";

type StoredBill = {
  transferBillNo: string;
  state: WechatTransferState;
  failReason: string | null;
};

/** 本地开发与测试用：未配置微信转账时注入 */
export class FakeWechatTransfer implements WechatTransferPort {
  private readonly bills = new Map<string, StoredBill>();
  private seq = 0;

  async createBill(input: {
    outBillNo: string;
    openid: string;
    amountCents: number;
    remark: string;
  }): Promise<CreateTransferBillResult> {
    this.seq += 1;
    const bill: StoredBill = {
      transferBillNo: `fake-tb-${this.seq}`,
      state: "WAIT_USER_CONFIRM",
      failReason: null,
    };
    this.bills.set(input.outBillNo, bill);
    return {
      transferBillNo: bill.transferBillNo,
      state: bill.state,
      packageInfo: `fake-package-${this.seq}`,
    };
  }

  async queryByOutBillNo(outBillNo: string): Promise<QueryTransferBillResult> {
    const bill = this.bills.get(outBillNo);
    if (!bill) return { found: false };
    return { found: true, ...bill };
  }

  /** 测试辅助：模拟用户确认或微信终态 */
  setState(
    outBillNo: string,
    state: WechatTransferState,
    failReason: string | null = null,
  ) {
    const bill = this.bills.get(outBillNo);
    if (bill) {
      bill.state = state;
      bill.failReason = failReason;
    }
  }
}
```

- [ ] **Step 7: 运行测试通过 + 类型检查**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/wechat-transfer.client.spec.ts && pnpm type-check`

Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/api/src/withdrawals apps/api/src/payments/wechat-pay-v3.client.ts
git commit -m "feat(api): 微信商家转账端口、V3 客户端与回调验签解析"
```

---

## Task 5: 发起提现（扣减、创建单据、事务外调用微信）

**Files:**
- Create: `apps/api/src/withdrawals/withdrawals.service.ts`
- Test: `apps/api/src/withdrawals/withdrawals.service.spec.ts`

- [ ] **Step 1: 写失败的 DB 测试（无 DATABASE_URL 时跳过）**

创建 `apps/api/src/withdrawals/withdrawals.service.spec.ts`：

```ts
import { ConfigService } from "@nestjs/config";
import { WithdrawalErrorCode } from "@activity/shared";
import {
  IdentityProvider,
  LedgerEntryType,
  WithdrawalStatus,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService } from "../prisma/prisma.service";
import { FakeWechatTransfer } from "./fake-wechat-transfer";
import { WithdrawalsService } from "./withdrawals.service";

const DATABASE_URL = process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const now = new Date("2030-07-01T12:00:00.000Z");

describeDb("WithdrawalsService", () => {
  let prisma: PrismaService;
  let transfer: FakeWechatTransfer;
  let service: WithdrawalsService;
  const userIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    transfer = new FakeWechatTransfer();
    const config = {
      get: (key: string) => {
        if (key === "WECHAT_PAY_APP_ID") return "wx8888888888888888";
        if (key === "WECHAT_PAY_MCH_ID") return "1900000109";
        return undefined;
      },
    };
    service = new WithdrawalsService(
      prisma,
      transfer,
      config as unknown as ConfigService,
    );
  });

  afterAll(async () => {
    await prisma.ledgerEntry.deleteMany({
      where: { refType: "withdrawal", refId: { in: [] } },
    });
    await prisma.$disconnect();
  });

  async function newUser(balanceCents: number) {
    const user = await prisma.user.create({ data: { nickname: "owner" } });
    userIds.push(user.id);
    await prisma.userIdentity.create({
      data: {
        userId: user.id,
        provider: IdentityProvider.weixin,
        openId: `openid-${user.id}`,
      },
    });
    await prisma.walletAccount.create({
      data: { userId: user.id, availableCents: balanceCents },
    });
    return user;
  }

  it("debits balance, writes withdrawal_debit and returns package", async () => {
    const user = await newUser(5000);

    const item = await service.create(
      user.id,
      { amountCents: 2000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe("transferring");
    expect(item.package).toMatchObject({ appId: "wx8888888888888888" });

    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(3000);

    const entry = await prisma.ledgerEntry.findFirstOrThrow({
      where: { refType: "withdrawal", refId: item.id },
    });
    expect(entry).toMatchObject({
      type: LedgerEntryType.withdrawal_debit,
      availableDeltaCents: -2000,
      availableAfterCents: 3000,
    });
  });

  it("returns the same item for a repeated requestId without a second debit", async () => {
    const user = await newUser(5000);
    const requestId = randomUUID();

    const first = await service.create(user.id, { amountCents: 1000, requestId }, now);
    const second = await service.create(user.id, { amountCents: 1000, requestId }, now);

    expect(second.id).toBe(first.id);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(4000);
  });

  it("rejects amount above balance without any ledger row", async () => {
    const user = await newUser(500);

    await expect(
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
    ).rejects.toThrow(WithdrawalErrorCode.InsufficientBalance);
    expect(await prisma.withdrawal.count({ where: { userId: user.id } })).toBe(0);
  });

  it("never lets two concurrent withdrawals overdraw the balance", async () => {
    const user = await newUser(1500);

    const results = await Promise.allSettled([
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
      service.create(user.id, { amountCents: 1000, requestId: randomUUID() }, now),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(account.availableCents).toBe(500);
  });

  it("keeps creating status when WeChat create call throws", async () => {
    const user = await newUser(5000);
    const broken = new FakeWechatTransfer();
    broken.createBill = async () => {
      throw new Error("WECHAT_HTTP_500");
    };
    const flaky = new WithdrawalsService(prisma, broken, {
      get: () => undefined,
    } as unknown as ConfigService);

    const item = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    expect(item.status).toBe(WithdrawalStatus.creating);
  });
});
```

注意：`afterAll` 中的清理可按 `settlement.service.spec.ts` 的做法补充（删除本测试创建的 `Withdrawal`、`LedgerEntry`、`WalletAccount`、`UserIdentity`、`User`）。该清理在 Task 6 统一补全。

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawals.service.spec.ts`

Expected: 无 `DATABASE_URL` 时显示 skipped；有 DB 时 FAIL（模块不存在）。

- [ ] **Step 3: 实现 `create` 与 `submitBill`**

创建 `apps/api/src/withdrawals/withdrawals.service.ts`（本任务只实现 create 相关部分；Task 6 追加同步与退款）：

```ts
import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  WithdrawalErrorCode,
  type WithdrawalItem,
  type WithdrawalStatusValue,
} from "@activity/shared";
import {
  IdentityProvider,
  LedgerEntryType,
  Prisma,
  WithdrawalStatus,
  type Withdrawal,
} from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  WECHAT_TRANSFER_PORT,
  type WechatTransferPort,
} from "./wechat-transfer.port";
import {
  isTerminalWithdrawalStatus,
  newOutBillNo,
  validateWithdrawAmount,
} from "./withdrawal.rules";

function newCuid(): string {
  return `c${randomBytes(12).toString("hex")}${Date.now().toString(36)}`.slice(
    0,
    25,
  );
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);
  private readonly appId: string;
  private readonly mchId: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WECHAT_TRANSFER_PORT)
    private readonly transferPort: WechatTransferPort,
    config: ConfigService,
  ) {
    this.appId = config.get<string>("WECHAT_PAY_APP_ID") ?? "";
    this.mchId = config.get<string>("WECHAT_PAY_MCH_ID") ?? "";
  }

  async create(
    userId: string,
    input: { amountCents: number; requestId: string },
    now = new Date(),
  ): Promise<WithdrawalItem> {
    const amountError = validateWithdrawAmount(input.amountCents);
    if (amountError) {
      throw new BadRequestException(amountError);
    }

    const existing = await this.findByRequest(userId, input.requestId);
    if (existing) {
      return this.toItem(existing);
    }

    const identity = await this.prisma.userIdentity.findFirst({
      where: { userId, provider: IdentityProvider.weixin },
      select: { openId: true },
    });
    if (!identity) {
      throw new BadRequestException(WithdrawalErrorCode.NeedWechatLogin);
    }

    const id = newCuid();
    const outBillNo = newOutBillNo();
    try {
      await this.prisma.$transaction(async (tx) => {
        const account = await this.lockAccount(tx, userId, now);
        if (account.availableCents < input.amountCents) {
          throw new ConflictException(WithdrawalErrorCode.InsufficientBalance);
        }
        const availableAfterCents = account.availableCents - input.amountCents;

        await tx.withdrawal.create({
          data: {
            id,
            userId,
            requestId: input.requestId,
            outBillNo,
            amountCents: input.amountCents,
            status: WithdrawalStatus.creating,
          },
        });
        await tx.ledgerEntry.create({
          data: {
            id: newCuid(),
            accountId: account.id,
            type: LedgerEntryType.withdrawal_debit,
            availableDeltaCents: -input.amountCents,
            availableAfterCents,
            idempotencyKey: `withdraw:debit:${id}`,
            refType: "withdrawal",
            refId: id,
          },
        });
        await tx.walletAccount.update({
          where: { id: account.id },
          data: { availableCents: availableAfterCents },
        });
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const again = await this.findByRequest(userId, input.requestId);
        if (again) return this.toItem(again);
      }
      throw error;
    }

    const row = await this.prisma.withdrawal.findUniqueOrThrow({ where: { id } });
    await this.submitBill(row, identity.openId, now);
    const latest = await this.prisma.withdrawal.findUniqueOrThrow({
      where: { id },
    });
    return this.toItem(latest);
  }

  /** 事务外调用微信。失败时保持 creating，由扫描器按商户单号查单 */
  private async submitBill(
    row: Withdrawal,
    openid: string,
    now: Date,
  ): Promise<void> {
    try {
      const created = await this.transferPort.createBill({
        outBillNo: row.outBillNo,
        openid,
        amountCents: row.amountCents,
        remark: "活动收入提现",
      });
      await this.applyWechatState(
        row.id,
        {
          transferBillNo: created.transferBillNo,
          state: created.state,
          failReason: null,
          packageInfo: created.packageInfo,
        },
        now,
      );
    } catch (error) {
      this.logger.warn(
        `withdrawal createBill not confirmed, keep creating outBillNo=${row.outBillNo}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** 锁定（不存在则创建）用户钱包行，返回当前余额 */
  private async lockAccount(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
  ): Promise<{ id: string; availableCents: number }> {
    await tx.$executeRaw`
      INSERT INTO "WalletAccount" (id, "userId", "availableCents", "createdAt", "updatedAt")
      VALUES (${newCuid()}, ${userId}, 0, ${now}, ${now})
      ON CONFLICT ("userId") DO NOTHING
    `;
    const rows = await tx.$queryRaw<
      Array<{ id: string; availableCents: number }>
    >`
      SELECT id, "availableCents" FROM "WalletAccount"
      WHERE "userId" = ${userId}
      FOR UPDATE
    `;
    const account = rows[0];
    if (!account) {
      throw new Error("wallet account missing after upsert");
    }
    return account;
  }

  private findByRequest(userId: string, requestId: string) {
    return this.prisma.withdrawal.findUnique({
      where: { userId_requestId: { userId, requestId } },
    });
  }

  /** 把微信快照写入提现单。终态迁移在 finish 中处理（Task 6） */
  async applyWechatState(
    id: string,
    snapshot: {
      transferBillNo: string;
      state: string;
      failReason: string | null;
      packageInfo?: string | null;
    },
    now: Date,
  ): Promise<void> {
    const { mapWechatTransferState } = await import("./withdrawal.rules");
    const target = mapWechatTransferState(snapshot.state);
    if (target === "transferring") {
      await this.prisma.withdrawal.updateMany({
        where: {
          id,
          status: {
            in: [WithdrawalStatus.creating, WithdrawalStatus.transferring],
          },
        },
        data: {
          status: WithdrawalStatus.transferring,
          transferBillNo: snapshot.transferBillNo,
          wechatState: snapshot.state,
          ...(snapshot.packageInfo !== undefined
            ? { packageInfo: snapshot.packageInfo }
            : {}),
        },
      });
      return;
    }
    await this.finish(
      id,
      target,
      {
        transferBillNo: snapshot.transferBillNo,
        wechatState: snapshot.state,
        failReason: snapshot.failReason,
      },
      now,
    );
  }

  /** Task 6 实现：终态迁移与退款 */
  async finish(
    id: string,
    target: "succeeded" | "failed",
    extra: {
      transferBillNo?: string;
      wechatState?: string;
      failReason?: string | null;
    },
    now: Date,
  ): Promise<void> {
    void id;
    void target;
    void extra;
    void now;
    throw new Error("finish() implemented in Task 6");
  }

  private toItem(row: Withdrawal): WithdrawalItem {
    const showPackage =
      row.status === WithdrawalStatus.transferring &&
      row.packageInfo !== null &&
      row.wechatState === "WAIT_USER_CONFIRM";
    return {
      id: row.id,
      amountCents: row.amountCents,
      status: row.status as WithdrawalStatusValue,
      failReason: row.failReason,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      package: showPackage
        ? {
            appId: this.appId,
            mchId: this.mchId,
            package: row.packageInfo!,
          }
        : null,
    };
  }
}

export { isTerminalWithdrawalStatus, NotFoundException };
```

实现要求：

- 上面的 `await import("./withdrawal.rules")` 是占位写法，**实现时改为文件顶部静态导入 `mapWechatTransferState`**，并删除末尾的 `export { isTerminalWithdrawalStatus, NotFoundException };`（Task 6 会用到它们，届时再导入）。
- `finish` 在本任务中只是占位，Task 6 完整实现。因此本任务的 `create` 测试中，"发起成功" 用例会因 `finish` 未被调用而通过，但 `applyWechatState` 的 `failed` 分支不应在本任务被触发。

- [ ] **Step 4: 运行测试**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawals.service.spec.ts`

Expected: 有 DB 时 PASS；无 DB 时 skipped。

- [ ] **Step 5: 类型检查**

Run: `cd apps/api && pnpm type-check`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/api/src/withdrawals/withdrawals.service.ts apps/api/src/withdrawals/withdrawals.service.spec.ts
git commit -m "feat(api): 发起提现（事务内扣减、创建单据、事务外调用微信）"
```

---

## Task 6: 状态同步与退款（幂等）

**Files:**
- Modify: `apps/api/src/withdrawals/withdrawals.service.ts`
- Modify: `apps/api/src/withdrawals/withdrawals.service.spec.ts`

- [ ] **Step 1: 写失败的测试**

在 `withdrawals.service.spec.ts` 的 `describeDb` 内追加：

```ts
  it("refunds exactly once when WeChat reports FAIL", async () => {
    const user = await newUser(5000);
    const created = await service.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    const row = await prisma.withdrawal.findUniqueOrThrow({
      where: { id: created.id },
    });
    transfer.setState(row.outBillNo, "FAIL", "银行卡异常");

    await service.syncOne(created.id, now);
    await service.syncOne(created.id, now);

    const refunds = await prisma.ledgerEntry.findMany({
      where: { refType: "withdrawal", refId: created.id, type: LedgerEntryType.withdrawal_refund },
    });
    expect(refunds).toHaveLength(1);
    const account = await prisma.walletAccount.findUniqueOrThrow({ where: { userId: user.id } });
    expect(account.availableCents).toBe(5000);
    const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.status).toBe(WithdrawalStatus.failed);
    expect(after.failReason).toBe("银行卡异常");
  });

  it("does not refund on SUCCESS", async () => {
    const user = await newUser(5000);
    const created = await service.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    const row = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    transfer.setState(row.outBillNo, "SUCCESS");

    await service.syncOne(created.id, now);

    const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.status).toBe(WithdrawalStatus.succeeded);
    const refunds = await prisma.ledgerEntry.count({
      where: { refType: "withdrawal", refId: created.id, type: LedgerEntryType.withdrawal_refund },
    });
    expect(refunds).toBe(0);
  });

  it("does not move a terminal withdrawal back", async () => {
    const user = await newUser(5000);
    const created = await service.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    const row = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    transfer.setState(row.outBillNo, "SUCCESS");
    await service.syncOne(created.id, now);

    transfer.setState(row.outBillNo, "FAIL");
    await service.syncOne(created.id, now);

    const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.status).toBe(WithdrawalStatus.succeeded);
  });

  it("fails and refunds a creating row not found after one hour", async () => {
    const user = await newUser(5000);
    const broken = new FakeWechatTransfer();
    broken.createBill = async () => {
      throw new Error("WECHAT_HTTP_500");
    };
    const flaky = new WithdrawalsService(prisma, broken, {
      get: () => undefined,
    } as unknown as ConfigService);
    const created = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );
    const later = new Date(now.getTime() + 61 * 60 * 1000);

    await flaky.syncOne(created.id, later);

    const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.status).toBe(WithdrawalStatus.failed);
    expect(after.failReason).toBe("NOT_FOUND_AFTER_CREATE");
    const account = await prisma.walletAccount.findUniqueOrThrow({ where: { userId: user.id } });
    expect(account.availableCents).toBe(5000);
  });

  it("keeps a creating row when not found within the window", async () => {
    const user = await newUser(5000);
    const broken = new FakeWechatTransfer();
    broken.createBill = async () => {
      throw new Error("WECHAT_HTTP_500");
    };
    const flaky = new WithdrawalsService(prisma, broken, {
      get: () => undefined,
    } as unknown as ConfigService);
    const created = await flaky.create(
      user.id,
      { amountCents: 1000, requestId: randomUUID() },
      now,
    );

    await flaky.syncOne(created.id, new Date(now.getTime() + 60 * 1000));

    const after = await prisma.withdrawal.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.status).toBe(WithdrawalStatus.creating);
  });
```

同时在 `describeDb` 的开头 `let service` 之后不需要其他变更；`syncOne` 与 `finish` 将在本任务实现。

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawals.service.spec.ts`

Expected（有 DB 时）：FAIL，报 `syncOne is not a function` 或 `finish() implemented in Task 6`。

- [ ] **Step 3: 实现 `finish` 与 `syncOne` / `syncByOutBillNo`**

在 `withdrawals.service.ts` 中：

1. 文件顶部的 `withdrawal.rules` 导入改为静态导入：

```ts
import {
  isNotFoundAfterCreate,
  isTerminalWithdrawalStatus,
  mapWechatTransferState,
  newOutBillNo,
  validateWithdrawAmount,
} from "./withdrawal.rules";
```

2. 删除 `applyWechatState` 里的 `const { mapWechatTransferState } = await import(...)` 一行。
3. 删除文件末尾的 `export { isTerminalWithdrawalStatus, NotFoundException };`，并从 `@nestjs/common` 的导入中保留 `NotFoundException`（由 `getForUser` 使用，见 Task 8）。

4. 用以下实现替换占位的 `finish`：

```ts
  /**
   * 终态迁移。条件更新保证只有一次能从非终态迁入终态；
   * 迁入 failed 时在同一事务内退回余额（withdrawal_refund）。
   */
  async finish(
    id: string,
    target: "succeeded" | "failed",
    extra: {
      transferBillNo?: string;
      wechatState?: string;
      failReason?: string | null;
    },
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.withdrawal.updateMany({
        where: {
          id,
          status: {
            in: [WithdrawalStatus.creating, WithdrawalStatus.transferring],
          },
        },
        data: {
          status:
            target === "succeeded"
              ? WithdrawalStatus.succeeded
              : WithdrawalStatus.failed,
          finishedAt: now,
          ...extra,
        },
      });
      if (moved.count === 0 || target === "succeeded") {
        return;
      }

      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      const account = await this.lockAccount(tx, row.userId, now);
      const availableAfterCents = account.availableCents + row.amountCents;
      await tx.ledgerEntry.create({
        data: {
          id: newCuid(),
          accountId: account.id,
          type: LedgerEntryType.withdrawal_refund,
          availableDeltaCents: row.amountCents,
          availableAfterCents,
          idempotencyKey: `withdraw:refund:${id}`,
          refType: "withdrawal",
          refId: id,
        },
      });
      await tx.walletAccount.update({
        where: { id: account.id },
        data: { availableCents: availableAfterCents },
      });
    });
  }

  /** 按商户单号同步（微信回调入口：回调只提供单号，状态以查单为准） */
  async syncByOutBillNo(outBillNo: string, now = new Date()): Promise<void> {
    const row = await this.prisma.withdrawal.findUnique({
      where: { outBillNo },
      select: { id: true },
    });
    if (!row) {
      this.logger.warn(`transfer notify for unknown outBillNo=${outBillNo}`);
      return;
    }
    await this.syncOne(row.id, now);
  }

  /** 查单并同步一条非终态提现单 */
  async syncOne(id: string, now = new Date()): Promise<void> {
    const row = await this.prisma.withdrawal.findUnique({ where: { id } });
    if (!row || isTerminalWithdrawalStatus(row.status)) {
      return;
    }

    const query = await this.transferPort.queryByOutBillNo(row.outBillNo);
    if (!query.found) {
      if (
        row.status === WithdrawalStatus.creating &&
        isNotFoundAfterCreate(row.createdAt, now)
      ) {
        this.logger.error(
          `withdrawal not found on wechat after window outBillNo=${row.outBillNo}`,
        );
        await this.finish(
          row.id,
          "failed",
          { failReason: "NOT_FOUND_AFTER_CREATE" },
          now,
        );
      }
      return;
    }

    await this.applyWechatState(
      row.id,
      {
        transferBillNo: query.transferBillNo,
        state: query.state,
        failReason: query.failReason,
      },
      now,
    );
  }
```

- [ ] **Step 4: 运行测试**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawals.service.spec.ts`

Expected（有 DB）：PASS。

- [ ] **Step 5: 补全测试清理（afterAll）**

把 Task 5 中 `afterAll` 的占位清理替换为：

```ts
  afterAll(async () => {
    await prisma.ledgerEntry.deleteMany({
      where: { refType: "withdrawal", account: { user: { id: { in: userIds } } } },
    });
    await prisma.withdrawal.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.walletAccount.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.userIdentity.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
```

- [ ] **Step 6: 提交**

```bash
git add apps/api/src/withdrawals
git commit -m "feat(api): 提现状态同步与失败退款（条件更新保证一次性）"
```

---

## Task 7: 扫描器、回调入口与模块装配

**Files:**
- Create: `apps/api/src/withdrawals/withdrawals.scanner.ts`
- Create: `apps/api/src/withdrawals/transfer-notify.controller.ts`
- Create: `apps/api/src/withdrawals/withdrawals.module.ts`
- Test: `apps/api/src/withdrawals/withdrawals.scanner.spec.ts`
- Modify: `apps/api/src/app.module.ts`

- [ ] **Step 1: 扫描器测试**

创建 `apps/api/src/withdrawals/withdrawals.scanner.spec.ts`：

```ts
import { describe, expect, it, vi, beforeEach } from "vitest";
import { WithdrawalsScanner } from "./withdrawals.scanner";

describe("WithdrawalsScanner", () => {
  const prisma = { withdrawal: { findMany: vi.fn() } };
  const service = { syncOne: vi.fn() };
  let scanner: WithdrawalsScanner;

  beforeEach(() => {
    vi.clearAllMocks();
    scanner = new WithdrawalsScanner(prisma as never, service as never);
  });

  it("syncs only non-terminal rows", async () => {
    prisma.withdrawal.findMany.mockResolvedValue([{ id: "w1" }, { id: "w2" }]);

    await scanner.scan(new Date("2030-07-01T00:00:00.000Z"));

    const [args] = prisma.withdrawal.findMany.mock.calls[0] as [
      { where: { status: { in: string[] } }; take: number },
    ];
    expect(args.where.status.in).toEqual(["creating", "transferring"]);
    expect(args.take).toBe(50);
    expect(service.syncOne).toHaveBeenCalledTimes(2);
  });

  it("continues after one row fails", async () => {
    prisma.withdrawal.findMany.mockResolvedValue([{ id: "w1" }, { id: "w2" }]);
    service.syncOne
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);

    await scanner.scan(new Date("2030-07-01T00:00:00.000Z"));

    expect(service.syncOne).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals/withdrawals.scanner.spec.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现扫描器**

创建 `apps/api/src/withdrawals/withdrawals.scanner.ts`：

```ts
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { WithdrawalStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { WithdrawalsService } from "./withdrawals.service";

const SCAN_INTERVAL_MS = 60_000;
const BATCH_SIZE = 50;

@Injectable()
export class WithdrawalsScanner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WithdrawalsScanner.name);
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly withdrawals: WithdrawalsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === "test" || process.env.VITEST) {
      return;
    }
    this.timer = setInterval(() => {
      void this.scan().catch((error: unknown) => {
        this.logger.error("withdrawal scan tick failed", error);
      });
    }, SCAN_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async scan(now = new Date()): Promise<void> {
    const rows = await this.prisma.withdrawal.findMany({
      where: {
        status: {
          in: [WithdrawalStatus.creating, WithdrawalStatus.transferring],
        },
      },
      orderBy: { createdAt: "asc" },
      take: BATCH_SIZE,
      select: { id: true },
    });
    for (const row of rows) {
      try {
        await this.withdrawals.syncOne(row.id, now);
      } catch (error) {
        this.logger.warn(`withdrawal sync failed id=${row.id}`, error);
      }
    }
  }
}
```

- [ ] **Step 4: 回调入口**

创建 `apps/api/src/withdrawals/transfer-notify.controller.ts`：

```ts
import {
  Controller,
  HttpCode,
  Logger,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import type { RawBodyRequest } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import { parseWechatTransferNotification } from "./wechat-transfer.client";
import { WithdrawalsService } from "./withdrawals.service";

@Controller("payments")
export class TransferNotifyController {
  private readonly logger = new Logger(TransferNotifyController.name);

  constructor(
    private readonly withdrawals: WithdrawalsService,
    private readonly config: ConfigService,
  ) {}

  @Post("wechat/transfer-notify")
  @HttpCode(200)
  async notify(@Req() req: RawBodyRequest<Request>) {
    if (!req.rawBody) {
      throw new UnauthorizedException("微信支付回调验签失败");
    }
    const parsed = parseWechatTransferNotification(req.headers, req.rawBody, {
      apiV3Key: this.config.get<string>("WECHAT_PAY_API_V3_KEY") ?? "",
      publicKeyPem: (this.config.get<string>("WECHAT_PAY_PUBLIC_KEY") ?? "").replace(
        /\\n/g,
        "\n",
      ),
      publicKeyId:
        this.config.get<string>("WECHAT_PAY_PUBLIC_KEY_ID")?.trim() ?? "",
    });
    this.logger.log(`transfer notify outBillNo=${parsed.outBillNo}`);
    await this.withdrawals.syncByOutBillNo(parsed.outBillNo);
    return { code: "SUCCESS" };
  }
}
```

- [ ] **Step 5: 模块装配**

创建 `apps/api/src/withdrawals/withdrawals.module.ts`（用户接口在 Task 8 再加入 controllers）：

```ts
import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { AuthModule } from "../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { FakeWechatTransfer } from "./fake-wechat-transfer";
import { TransferNotifyController } from "./transfer-notify.controller";
import {
  isWechatTransferConfigured,
  WechatTransferV3Client,
} from "./wechat-transfer.client";
import {
  WECHAT_TRANSFER_PORT,
  type WechatTransferPort,
} from "./wechat-transfer.port";
import { WithdrawalsScanner } from "./withdrawals.scanner";
import { WithdrawalsService } from "./withdrawals.service";

@Module({
  imports: [PrismaModule, ConfigModule, AuthModule],
  controllers: [TransferNotifyController],
  providers: [
    {
      provide: WECHAT_TRANSFER_PORT,
      useFactory: (config: ConfigService): WechatTransferPort =>
        isWechatTransferConfigured(config)
          ? new WechatTransferV3Client(config)
          : new FakeWechatTransfer(),
      inject: [ConfigService],
    },
    WithdrawalsService,
    WithdrawalsScanner,
  ],
  exports: [WithdrawalsService],
})
export class WithdrawalsModule {}
```

- [ ] **Step 6: 注册到 AppModule**

在 `apps/api/src/app.module.ts` 中：导入 `import { WithdrawalsModule } from "./withdrawals/withdrawals.module";`，并在 `imports` 数组中 `SettlementModule` 之后加入 `WithdrawalsModule,`。

- [ ] **Step 7: 运行测试与类型检查**

Run: `cd apps/api && pnpm exec vitest run src/withdrawals && pnpm type-check`

Expected: PASS（DB 用例按环境 skipped 或 PASS）。

- [ ] **Step 8: 提交**

```bash
git add apps/api/src/withdrawals apps/api/src/app.module.ts
git commit -m "feat(api): 提现扫描补偿、微信转账回调入口与模块装配"
```

---

## Task 8: 用户接口 `/me/withdrawals`

**Files:**
- Create: `apps/api/src/withdrawals/dto/create-withdrawal.dto.ts`
- Create: `apps/api/src/withdrawals/withdrawals.controller.ts`
- Modify: `apps/api/src/withdrawals/withdrawals.service.ts`（新增 `listForUser`、`getForUser`）
- Modify: `apps/api/src/withdrawals/withdrawals.module.ts`

- [ ] **Step 1: DTO**

创建 `apps/api/src/withdrawals/dto/create-withdrawal.dto.ts`：

```ts
import { IsInt, IsUUID, Max, Min } from "class-validator";

export class CreateWithdrawalDto {
  /** 分 */
  @IsInt()
  @Min(1)
  @Max(199999)
  amountCents!: number;

  /** 客户端生成的 UUID v4，用于幂等 */
  @IsUUID()
  requestId!: string;
}
```

- [ ] **Step 2: 服务端查询方法**

在 `withdrawals.service.ts` 中新增（放在 `toItem` 之前）：

```ts
  async listForUser(
    userId: string,
    query: { page?: number; pageSize?: number },
  ): Promise<{ items: WithdrawalItem[]; total: number; page: number; pageSize: number }> {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));
    const where = { userId };
    const [total, rows] = await Promise.all([
      this.prisma.withdrawal.count({ where }),
      this.prisma.withdrawal.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items: rows.map((row) => this.toItem(row)),
      total,
      page,
      pageSize,
    };
  }

  async getForUser(userId: string, id: string): Promise<WithdrawalItem> {
    const row = await this.prisma.withdrawal.findFirst({ where: { id, userId } });
    if (!row) {
      throw new NotFoundException(WithdrawalErrorCode.NotFound);
    }
    return this.toItem(row);
  }
```

- [ ] **Step 3: 控制器**

创建 `apps/api/src/withdrawals/withdrawals.controller.ts`：

```ts
import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import {
  CurrentUser,
  type CurrentUserPayload,
} from "../common/decorators/current-user.decorator";
import { UserJwtGuard } from "../common/guards/user-jwt.guard";
import { ListWalletPageQuery } from "../settlement/dto/list-wallet-page.query";
import { CreateWithdrawalDto } from "./dto/create-withdrawal.dto";
import { WithdrawalsService } from "./withdrawals.service";

@Controller("me/withdrawals")
@UseGuards(UserJwtGuard)
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Post()
  create(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: CreateWithdrawalDto,
  ) {
    return this.withdrawals.create(user.userId, {
      amountCents: body.amountCents,
      requestId: body.requestId,
    });
  }

  @Get()
  list(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: ListWalletPageQuery,
  ) {
    return this.withdrawals.listForUser(user.userId, query);
  }

  @Get(":id")
  get(@CurrentUser() user: CurrentUserPayload, @Param("id") id: string) {
    return this.withdrawals.getForUser(user.userId, id);
  }
}
```

- [ ] **Step 4: 注册控制器**

在 `withdrawals.module.ts` 中：导入 `WithdrawalsController`，并把 `controllers: [TransferNotifyController]` 改为 `controllers: [WithdrawalsController, TransferNotifyController]`。

- [ ] **Step 5: 确认全局校验管道**

Run: `grep -n "ValidationPipe" apps/api/src/main.ts`

Expected: 存在全局 `ValidationPipe`（`whitelist`/`transform` 设置以现有配置为准）。若 DTO 中的 `@Max`/`@Min` 与 `Type` 转换需要，参照 `settlement/dto/list-wallet-page.query.ts` 的写法。

- [ ] **Step 6: 类型检查与测试**

Run: `cd apps/api && pnpm type-check && pnpm exec vitest run src/withdrawals`

Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/api/src/withdrawals
git commit -m "feat(api): 提现用户接口（发起、列表、详情）"
```

---

## Task 9: 钱包摘要与流水展示

**Files:**
- Modify: `apps/api/src/settlement/settlement.service.ts`
- Modify: `apps/api/src/settlement/settlement.pending.spec.ts`

- [ ] **Step 1: 更新 mock**

在 `settlement.pending.spec.ts` 的 `build()` 中，`prisma` 对象增加：

```ts
      withdrawal: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { amountCents: null } }),
      },
```

并新增用例：

```ts
  it("returns withdrawingCents from in-flight withdrawals", async () => {
    const { prisma, service } = build();
    prisma.withdrawal.aggregate.mockResolvedValue({ _sum: { amountCents: 2500 } });

    const wallet = await service.getWallet("owner1");

    expect(wallet.withdrawingCents).toBe(2500);
    expect(prisma.withdrawal.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "owner1",
          status: { in: ["creating", "transferring"] },
        },
      }),
    );
  });
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/api && pnpm exec vitest run src/settlement/settlement.pending.spec.ts`

Expected: FAIL，`withdrawingCents` 为 undefined。

- [ ] **Step 3: 修改 `getWallet`**

在 `settlement.service.ts` 中，把 `getWallet` 替换为：

```ts
  async getWallet(userId: string): Promise<WalletView> {
    const account = await this.prisma.walletAccount.findUnique({
      where: { userId },
      select: { availableCents: true },
    });
    const availableCents = account?.availableCents ?? 0;
    const pendingCents = (await this.loadPendingRows(userId)).reduce(
      (sum, row) => sum + row.pendingCents,
      0,
    );
    const withdrawing = await this.prisma.withdrawal.aggregate({
      where: {
        userId,
        status: {
          in: [WithdrawalStatus.creating, WithdrawalStatus.transferring],
        },
      },
      _sum: { amountCents: true },
    });
    return {
      availableCents,
      pendingCents,
      withdrawingCents: withdrawing._sum.amountCents ?? 0,
    };
  }
```

在文件顶部 `@prisma/client` 导入中加入 `WithdrawalStatus`。

并把本文件中的 `WalletView` 类型改为：

```ts
export type WalletView = {
  availableCents: number;
  pendingCents: number;
  withdrawingCents: number;
};
```

- [ ] **Step 4: 流水标题**

在 `listLedger` 中，把 `title` 计算改为：

```ts
      const title =
        entry.refType === "withdrawal"
          ? "提现"
          : (activityId ? titleById.get(activityId) : undefined) ??
            (activityId ? "活动已删除" : "余额变动");
```

- [ ] **Step 5: 运行测试与类型检查**

Run: `cd apps/api && pnpm exec vitest run src/settlement && pnpm type-check`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/api/src/settlement
git commit -m "feat(api): 钱包摘要增加提现中金额，流水标题区分提现"
```

---

## Task 10: 小程序提现页与入口

**Files:**
- Create: `apps/mp/src/api/withdrawals.ts`
- Create: `apps/mp/src/utils/uuid.ts`
- Create: `apps/mp/src/pages/mine/withdraw.vue`
- Modify: `apps/mp/src/pages/mine/wallet.vue`
- Modify: `apps/mp/src/pages.json`

- [ ] **Step 1: API 封装**

创建 `apps/mp/src/api/withdrawals.ts`：

```ts
import type { WithdrawalItem } from "@activity/shared";
import { request } from "@/utils/request";

export type { WithdrawalItem };

export function createWithdrawal(input: { amountCents: number; requestId: string }) {
  return request<WithdrawalItem>("/me/withdrawals", {
    method: "POST",
    body: input,
  });
}

export function getWithdrawal(id: string) {
  return request<WithdrawalItem>(`/me/withdrawals/${encodeURIComponent(id)}`);
}

export function listWithdrawals(params: { page?: number; pageSize?: number } = {}) {
  const parts: string[] = [];
  if (params.page) parts.push(`page=${params.page}`);
  if (params.pageSize) parts.push(`pageSize=${params.pageSize}`);
  const qs = parts.length ? `?${parts.join("&")}` : "";
  return request<{
    items: WithdrawalItem[];
    total: number;
    page: number;
    pageSize: number;
  }>(`/me/withdrawals${qs}`);
}
```

实现前核对 `apps/mp/src/utils/request.ts` 的 `request` 签名：若第二个参数不是 `{ method, body }` 形式，按其实际签名调整（`apps/mp/src/api/registrations.ts` 中的 POST 调用可作参照）。

- [ ] **Step 2: uuid 工具**

创建 `apps/mp/src/utils/uuid.ts`：

```ts
/** 小程序运行时无 crypto.randomUUID，用 Math.random 生成 v4 格式（仅用于幂等键） */
export function uuidV4(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
```

- [ ] **Step 3: 提现页**

创建 `apps/mp/src/pages/mine/withdraw.vue`，核心 `<script setup>` 逻辑如下（模板结构参照 `wallet.vue` 的 `page page-l2` / `card` / `ed-btn` 样式）：

```vue
<script setup lang="ts">
import { ref, computed } from "vue";
// onShow 的导入方式与 apps/mp/src/pages/mine/wallet.vue 保持一致
import { onShow } from "@dcloudio/uni-app";
import {
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
  WITHDRAWAL_STATUS_LABEL,
  type WithdrawalItem,
} from "@activity/shared";
import { getWallet, type WalletView } from "@/api/wallet";
import {
  createWithdrawal,
  getWithdrawal,
  listWithdrawals,
} from "@/api/withdrawals";
import { uuidV4 } from "@/utils/uuid";

const wallet = ref<WalletView | null>(null);
const items = ref<WithdrawalItem[]>([]);
const amountInput = ref("");
const submitting = ref(false);

const maxYuan = computed(() => {
  const available = wallet.value?.availableCents ?? 0;
  return Math.min(available, WITHDRAW_MAX_CENTS) / 100;
});

function parseCents(input: string): number | null {
  const yuan = Number(input);
  if (!Number.isFinite(yuan) || yuan <= 0) return null;
  const cents = Math.round(yuan * 100);
  return Math.abs(yuan * 100 - cents) < 1e-6 ? cents : null;
}

async function load() {
  const [w, list] = await Promise.all([getWallet(), listWithdrawals({ pageSize: 20 })]);
  wallet.value = w;
  items.value = list.items;
}

function launchTransfer(pkg: NonNullable<WithdrawalItem["package"]>) {
  return new Promise<"success" | "fail">((resolve) => {
    uni.requestMerchantTransfer({
      appId: pkg.appId,
      mchId: pkg.mchId,
      package: pkg.package,
      success: () => resolve("success"),
      fail: () => resolve("fail"),
    });
  });
}

async function submit() {
  const cents = parseCents(amountInput.value);
  if (cents === null || cents < WITHDRAW_MIN_CENTS) {
    uni.showToast({ title: "单笔至少 10 元", icon: "none" });
    return;
  }
  if (cents > WITHDRAW_MAX_CENTS) {
    uni.showToast({ title: "单笔最高 1999.99 元", icon: "none" });
    return;
  }
  if (cents > (wallet.value?.availableCents ?? 0)) {
    uni.showToast({ title: "超过可用余额", icon: "none" });
    return;
  }
  submitting.value = true;
  try {
    const item = await createWithdrawal({ amountCents: cents, requestId: uuidV4() });
    amountInput.value = "";
    if (item.package) {
      await launchTransfer(item.package);
    }
    await load();
  } catch (err) {
    uni.showToast({ title: (err as Error).message || "提现失败", icon: "none" });
  } finally {
    submitting.value = false;
  }
}

/** 待确认记录：重新拉起确认收款页（同一 package_info，单据未终态时有效） */
async function confirmReceipt(item: WithdrawalItem) {
  const fresh = await getWithdrawal(item.id);
  if (!fresh.package) {
    uni.showToast({ title: "当前无需确认", icon: "none" });
    await load();
    return;
  }
  await launchTransfer(fresh.package);
  await load();
}

onShow(() => {
  void load();
});
</script>
```

模板要求（实现时补全）：

- 顶部展示「可用余额」「提现中」（`wallet.availableCents / 100`、`wallet.withdrawingCents / 100`，保留两位小数）。
- 金额输入框 `type="digit"`，placeholder 为「最低 10 元，最高 {{ maxYuan }} 元」。
- 提交按钮 `:disabled="submitting"`，点击调用 `submit`。
- 列表使用 `WITHDRAWAL_STATUS_LABEL[item.status]` 显示状态；`item.status === 'transferring' && item.package` 时显示「去确认收款」按钮，点击调用 `confirmReceipt(item)`。
- `failReason` 非空时显示「退回原因：{{ item.failReason }}」。

- [ ] **Step 4: 钱包页入口**

在 `apps/mp/src/pages/mine/wallet.vue` 的 `summary` 区域之后（`tabs` 之前）增加：

```vue
    <view class="withdraw-entry">
      <button class="ed-btn" hover-class="none" @click="goWithdraw">提现</button>
    </view>
```

在 `<script setup>` 中增加：

```ts
function goWithdraw() {
  uni.navigateTo({ url: "/pages/mine/withdraw" });
}
```

并在 `<style>` 中增加 `.withdraw-entry { padding: 16rpx 24rpx; }`（参照现有 `.summary` 样式的间距即可）。

- [ ] **Step 5: 注册页面**

在 `apps/mp/src/pages.json` 中，`pages/mine/wallet` 条目（第 90 行附近）之后追加：

```json
    {
      "path": "pages/mine/withdraw",
      "style": {
        "navigationBarTitleText": "提现"
      }
    },
```

（条目格式与 `wallet` 相邻条目保持一致；若 `wallet` 条目带有其他 `style` 字段，照抄其结构。）

- [ ] **Step 6: 类型检查**

Run: `cd apps/mp && pnpm type-check`

Expected: PASS。若 `uni.requestMerchantTransfer` 类型缺失，核对 `@dcloudio/types` 版本并在官方文档确认 API 名称；不得使用 `any` 绕过。

- [ ] **Step 7: 提交**

```bash
git add apps/mp/src/api/withdrawals.ts apps/mp/src/utils/uuid.ts apps/mp/src/pages/mine/withdraw.vue apps/mp/src/pages/mine/wallet.vue apps/mp/src/pages.json
git commit -m "feat(mp): 钱包提现页、确认收款与钱包入口"
```

---

## Task 11: Admin 只读提现列表

**Files:**
- Create: `apps/api/src/admin-withdrawals/admin-withdrawals.service.ts`
- Create: `apps/api/src/admin-withdrawals/admin-withdrawals.controller.ts`
- Create: `apps/api/src/admin-withdrawals/admin-withdrawals.module.ts`
- Create: `apps/api/src/admin-withdrawals/dto/list-admin-withdrawals.query.ts`
- Modify: `apps/api/src/app.module.ts`
- Modify: `apps/admin/src/api/admin.ts`
- Create: `apps/admin/src/views/Withdrawals.vue`
- Modify: `apps/admin/src/router.ts`
- Modify: `apps/admin/src/navigation.ts`

- [ ] **Step 1: 查询 DTO**

创建 `apps/api/src/admin-withdrawals/dto/list-admin-withdrawals.query.ts`：

```ts
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Max, Min } from "class-validator";
import { WithdrawalStatusCode } from "@activity/shared";

export class ListAdminWithdrawalsQuery {
  @IsOptional()
  @IsIn(Object.values(WithdrawalStatusCode))
  status?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize?: number;
}
```

- [ ] **Step 2: 服务**

创建 `apps/api/src/admin-withdrawals/admin-withdrawals.service.ts`：

```ts
import { Injectable } from "@nestjs/common";
import type { AdminWithdrawalRow, WithdrawalStatusValue } from "@activity/shared";
import type { WalletPaged } from "@activity/shared";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class AdminWithdrawalsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: {
    status?: string;
    page?: number;
    pageSize?: number;
  }): Promise<WalletPaged<AdminWithdrawalRow>> {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));
    const where = query.status
      ? { status: query.status as WithdrawalStatusValue }
      : {};
    const [total, rows] = await Promise.all([
      this.prisma.withdrawal.count({ where }),
      this.prisma.withdrawal.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        amountCents: row.amountCents,
        status: row.status as WithdrawalStatusValue,
        failReason: row.failReason,
        outBillNo: row.outBillNo,
        transferBillNo: row.transferBillNo,
        wechatState: row.wechatState,
        createdAt: row.createdAt.toISOString(),
        finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      })),
      total,
      page,
      pageSize,
    };
  }
}
```

- [ ] **Step 3: 控制器与模块**

创建 `apps/api/src/admin-withdrawals/admin-withdrawals.controller.ts`：

```ts
import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AdminRole } from "@prisma/client";
import { Roles } from "../common/decorators/roles.decorator";
import { AdminJwtGuard } from "../common/guards/admin-jwt.guard";
import { RolesGuard } from "../common/guards/roles.guard";
import { AdminWithdrawalsService } from "./admin-withdrawals.service";
import { ListAdminWithdrawalsQuery } from "./dto/list-admin-withdrawals.query";

/** 只读：本期不提供审核、改余额或手动打款（ADR-0020） */
@Controller("admin/withdrawals")
@UseGuards(AdminJwtGuard, RolesGuard)
@Roles(AdminRole.operator, AdminRole.admin)
export class AdminWithdrawalsController {
  constructor(private readonly service: AdminWithdrawalsService) {}

  @Get()
  list(@Query() query: ListAdminWithdrawalsQuery) {
    return this.service.list(query);
  }
}
```

创建 `apps/api/src/admin-withdrawals/admin-withdrawals.module.ts`：

```ts
import { Module } from "@nestjs/common";
import { AdminAuthModule } from "../admin-auth/admin-auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { AdminWithdrawalsController } from "./admin-withdrawals.controller";
import { AdminWithdrawalsService } from "./admin-withdrawals.service";

@Module({
  imports: [PrismaModule, AdminAuthModule],
  controllers: [AdminWithdrawalsController],
  providers: [AdminWithdrawalsService],
})
export class AdminWithdrawalsModule {}
```

在 `apps/api/src/app.module.ts` 中导入并注册 `AdminWithdrawalsModule`（放在 `AdminCommunityModule` 之后）。

- [ ] **Step 4: Admin 前端 API**

在 `apps/admin/src/api/admin.ts` 末尾追加：

```ts
export type AdminWithdrawalRow = {
  id: string;
  userId: string;
  amountCents: number;
  status: string;
  failReason: string | null;
  outBillNo: string;
  transferBillNo: string | null;
  wechatState: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export function listWithdrawals(params: { status?: string; page?: number; pageSize?: number }) {
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (params.page) search.set("page", String(params.page));
  if (params.pageSize) search.set("pageSize", String(params.pageSize));
  const qs = search.toString();
  return apiRequest<{
    items: AdminWithdrawalRow[];
    total: number;
    page: number;
    pageSize: number;
  }>(`/admin/withdrawals${qs ? `?${qs}` : ""}`);
}
```

- [ ] **Step 5: Admin 页面**

创建 `apps/admin/src/views/Withdrawals.vue`，结构参照 `AuditLogs.vue`：`PageHeader`（标题「提现记录」）+ `SearchForm`（状态下拉：全部 / creating / transferring / succeeded / failed）+ `ProTableLite`（列：提现单号 `outBillNo`、用户 `userId`、金额（分转元）、状态（`WITHDRAWAL_STATUS_LABEL`）、微信单号 `transferBillNo`、失败原因 `failReason`、创建时间、完成时间）。页面不提供任何写操作按钮。数据请求使用 `useTable` 并调用 `listWithdrawals`，错误使用 `handleListError`。

- [ ] **Step 6: 路由与菜单**

在 `apps/admin/src/router.ts` 的子路由中，`audit-logs` 之前新增：

```ts
        {
          path: "withdrawals",
          component: () => import("./views/Withdrawals.vue"),
        },
```

在 `apps/admin/src/navigation.ts` 的 `navItems` 中，`审计日志` 之前新增（不设 `capability`，所有登录管理员可见）：

```ts
  { path: "/withdrawals", title: "提现记录", icon: Wallet },
```

并把顶部的 `import { Calendar, ChatDotRound, Document, User } from "@element-plus/icons-vue";` 改为包含 `Wallet`。

- [ ] **Step 7: 类型检查与构建**

Run: `cd apps/api && pnpm type-check && cd ../admin && pnpm type-check && pnpm build`

Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/api/src/admin-withdrawals apps/api/src/app.module.ts apps/admin/src
git commit -m "feat(admin): 提现记录只读列表"
```

---

## Task 12: 环境变量、端到端验证与文档收尾

**Files:**
- Modify: `apps/api/.env.example`（若存在）
- Modify: `docs/roadmap.md`（勾选 P2-提现）
- Modify: `docs/adr/0020-publisher-withdrawal.md`（状态改为 Implemented）
- Modify: `docs/adr/README.md`（状态同步）
- Modify: `docs/superpowers/specs/2026-12-02-publisher-withdrawal-design.md`（状态改为 Implemented）

- [ ] **Step 1: 环境变量**

Run: `ls apps/api/.env.example deploy 2>/dev/null; grep -rn "WECHAT_PAY_NOTIFY_URL" --include=*.example --include=*.yml --include=*.env* . 2>/dev/null | grep -v node_modules`

在找到的示例配置中，紧邻 `WECHAT_PAY_NOTIFY_URL` 增加：

```bash
# 商家转账（提现）：在商户平台申请的转账场景 ID，及公网 HTTPS 回调地址
WECHAT_TRANSFER_SCENE_ID=
WECHAT_TRANSFER_NOTIFY_URL=https://<your-domain>/payments/wechat/transfer-notify
```

- [ ] **Step 2: 全量自动化验证**

Run:

```bash
pnpm --filter @activity/shared build
cd apps/api && pnpm type-check && pnpm exec vitest run
cd ../mp && pnpm type-check
cd ../admin && pnpm type-check && pnpm build
```

Expected: 全部 PASS。

带数据库的集成测试：

Run: `cd apps/api && DATABASE_URL=<测试库> pnpm exec vitest run src/withdrawals src/settlement`

Expected: `withdrawals.service.spec.ts` 全部 PASS，包括并发扣减用例；无 `DATABASE_URL` 时显示 skipped。

- [ ] **Step 3: 手工验收（需人工执行）**

按规格 §11 逐条验证，记录结果：

1. 微信开发者工具 + 测试商户号：发起 10 元提现 → 小程序拉起确认收款页 → 确认 → 钱包页「提现中」归零、流水显示「提现」。
2. 发起后不确认：24 小时后（或在测试环境模拟 FAIL）→ 余额退回，流水显示「提现退回」。
3. 快速双击提交：只产生一笔扣款。
4. 余额不足：提示「超过可用余额」，无流水。
5. 待结算活动金额不可提现（可用余额不含待结算）。

- [ ] **Step 4: 文档收尾**

- `docs/roadmap.md` 中 P2-提现 的 4 个 `- [ ]` 改为 `- [x]`，并在验收行后补充「验收状态（YYYY-MM-DD）：自动化测试通过；手工验收待执行/已执行」。
- `docs/adr/0020-publisher-withdrawal.md`：状态改为 `Implemented`，并在「后果」中补充实际实现的入口（`apps/api/src/withdrawals`、`apps/mp/src/pages/mine/withdraw.vue`、`apps/admin/src/views/Withdrawals.vue`）。
- `docs/adr/README.md`：ADR-0020 状态同步为 `Implemented`。
- 设计规格：状态改为 `Implemented`，待 §10 的核实项逐条记录结论（已核实 / 待生产验证）。

- [ ] **Step 5: 提交**

```bash
git add docs apps/api/.env.example
git commit -m "docs: 发布者提现实现完成，更新 roadmap 与 ADR-0020 状态"
```

---

## 自检记录

**1. 规格覆盖：**
- §2 决策 → Task 3（金额）、Task 4（商家转账）、Task 5（扣减）、Task 6（退款）。
- §3 数据模型 → Task 1、Task 2。
- §4 余额规则（`withdrawingCents`、CHECK 兜底）→ Task 5（行锁与条件）、Task 9（摘要）。CHECK 约束沿用既有 `WalletAccount` 迁移，未新增。
- §5 状态机与映射 → Task 3（映射）、Task 6（`finish` 条件更新）。
- §6.1 发起 → Task 5。§6.2 确认收款 → Task 8（详情返回 `package`）、Task 10（确认按钮）。§6.3 核对与补偿 → Task 6（`syncOne`）、Task 7（回调与扫描）。§6.4 重试 → Task 5（同 requestId 幂等）与 Task 6（失败后可再发起，新单号）。
- §7 API → Task 8（`/me/withdrawals`）、Task 7（回调）、Task 9（`/me/wallet`）、Task 11（Admin 只读）。
- §8 模块 → Task 4、5、7、8、11。
- §9 测试 → Task 3（纯函数）、Task 4（回调验签）、Task 5/6（并发、幂等、退款一次）、Task 7（扫描）、Task 9（摘要）。
- §10 上线前置与待核实 → Task 12。
- §11 验收 → Task 12 Step 3。

**2. 占位检查：** Task 5 Step 3 中保留了两处需要实现者修正的说明（静态导入替换 `await import`、删除末尾临时导出），已在该步骤给出明确指令；Task 6 完成后这些临时写法被替换。Task 10 与 Task 11 的 Vue 模板只给出结构要求，逻辑代码完整。

**3. 类型一致性：**
- `WithdrawalStatus`（Prisma 枚举）用于 API 内部；`WithdrawalStatusCode` / `WithdrawalStatusValue`（shared）用于对外类型，避免同名冲突。
- `WechatTransferState` 定义于 `withdrawal.rules.ts`，被 `wechat-transfer.port.ts` 与客户端引用。
- `applyWechatState` 的 `snapshot` 结构在 Task 5 定义，Task 6 与 `syncOne` 复用相同字段（`transferBillNo`、`state`、`failReason`、可选 `packageInfo`）。
- `finish` 的 `target` 仅接受 `"succeeded" | "failed"`；`applyWechatState` 对 `transferring` 分支单独处理，不调用 `finish`。
- `WalletView.withdrawingCents` 在 shared、settlement 服务与 mp 页面中字段名一致。
