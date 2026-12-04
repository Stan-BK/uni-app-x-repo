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
  CancelTransferBillResult,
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
    "WECHAT_TRANSFER_REPORT_JOB_CONTENT",
    "WECHAT_TRANSFER_REPORT_PAY_CONTENT",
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

/**
 * 把微信非 200 响应转换为错误。保留 code（供查单判断 NOT_FOUND）、message 与 detail.field，
 * 便于日志直接定位是哪个参数被拒绝。响应体非 JSON 时回落到 HTTP 状态码。
 */
export function buildWechatError(status: number, text: string): Error {
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  const code = typeof payload.code === "string" ? payload.code : undefined;
  const message =
    typeof payload.message === "string" ? payload.message : undefined;
  const detail = payload.detail as { field?: unknown } | undefined;
  const field =
    typeof detail?.field === "string" ? detail.field : undefined;

  const head = code ?? `WECHAT_HTTP_${status}`;
  const detailText = [
    message,
    field ? `(field: ${field})` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  const err = new Error(detailText ? `${head}: ${detailText}` : head) as Error & {
    wechatCode?: string;
    wechatMessage?: string;
    wechatField?: string;
    wechatHttpStatus?: number;
  };
  err.wechatCode = code;
  err.wechatMessage = message;
  err.wechatField = field;
  err.wechatHttpStatus = status;
  return err;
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
  readonly enabled = true;
  private readonly appId: string;
  private readonly mchId: string;
  private readonly mchSerial: string;
  private readonly privateKeyPem: string;
  private readonly apiV3Key: string;
  private readonly publicKeyPem: string;
  private readonly publicKeyId: string;
  private readonly sceneId: string;
  private readonly reportJobContent: string;
  private readonly reportPayContent: string;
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
    this.reportJobContent =
      config.get<string>("WECHAT_TRANSFER_REPORT_JOB_CONTENT") ?? "";
    this.reportPayContent =
      config.get<string>("WECHAT_TRANSFER_REPORT_PAY_CONTENT") ?? "";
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
      // 微信文档（佣金报酬 1005）：必填且固定传两条，info_type 分别为「岗位类型」「报酬说明」，
      // info_content 由 ops 配置（≤32 字）。仅 info_content 可自定义。
      transfer_scene_report_infos: [
        { info_type: "岗位类型", info_content: this.reportJobContent },
        { info_type: "报酬说明", info_content: this.reportPayContent },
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

  async cancelByOutBillNo(outBillNo: string): Promise<CancelTransferBillResult> {
    const urlPath = `${TRANSFER_BILLS_PATH}/out-bill-no/${encodeURIComponent(outBillNo)}/cancel`;
    const res = await this.request("POST", urlPath, "");
    return {
      transferBillNo: String(res.transfer_bill_no),
      state: res.state as WechatTransferState,
    };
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
      throw buildWechatError(response.status, text);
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
