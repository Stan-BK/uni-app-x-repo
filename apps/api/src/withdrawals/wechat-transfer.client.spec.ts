import {
  createCipheriv,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isWechatTransferConfigured,
  parseWechatTransferNotification,
  WechatTransferV3Client,
} from "./wechat-transfer.client";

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

describe("WechatTransferV3Client.createBill", () => {
  const configMap: Record<string, string> = {
    WECHAT_PAY_MCH_ID: "1900000001",
    WECHAT_PAY_APP_ID: "wx_app_id",
    WECHAT_PAY_MCH_SERIAL: "MCH_SERIAL",
    WECHAT_PAY_PRIVATE_KEY: privateKey,
    WECHAT_PAY_API_V3_KEY: API_V3_KEY,
    WECHAT_PAY_PUBLIC_KEY: publicKey,
    WECHAT_PAY_PUBLIC_KEY_ID: "PUB_KEY_ID_TEST",
    WECHAT_TRANSFER_SCENE_ID: "1005",
    WECHAT_TRANSFER_NOTIFY_URL: "https://example.com/notify",
    WECHAT_TRANSFER_REPORT_JOB_CONTENT: "活动组织者",
    WECHAT_TRANSFER_REPORT_PAY_CONTENT: "活动奖励",
  };
  const fakeConfig = {
    get: (key: string) => configMap[key],
  } as unknown as ConfigService;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends transfer_scene_report_infos from config and a timeout signal", async () => {
    const responseBody = JSON.stringify({
      transfer_bill_no: "tb1",
      state: "WAIT_USER_CONFIRM",
      package_info: "pkg",
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(6).toString("hex");
    const signature = createSign("RSA-SHA256")
      .update(`${ts}\n${nonce}\n${responseBody}\n`)
      .sign(privateKey, "base64");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(responseBody, {
        status: 200,
        headers: {
          "wechatpay-serial": "PUB_KEY_ID_TEST",
          "wechatpay-timestamp": ts,
          "wechatpay-nonce": nonce,
          "wechatpay-signature": signature,
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await new WechatTransferV3Client(fakeConfig).createBill({
      outBillNo: "WDabc",
      openid: "openid1",
      amountCents: 1000,
      remark: "提现",
    });

    expect(result).toEqual({
      transferBillNo: "tb1",
      state: "WAIT_USER_CONFIRM",
      packageInfo: "pkg",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toMatchObject({
      out_bill_no: "WDabc",
      transfer_scene_id: "1005",
      transfer_scene_report_infos: [
        { info_type: "岗位类型", info_content: "活动组织者" },
        { info_type: "报酬说明", info_content: "活动奖励" },
      ],
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("requires report info keys to be configured", () => {
    expect(isWechatTransferConfigured(fakeConfig)).toBe(true);
    for (const key of [
      "WECHAT_TRANSFER_REPORT_JOB_CONTENT",
      "WECHAT_TRANSFER_REPORT_PAY_CONTENT",
    ]) {
      const partial = {
        get: (k: string) => (k === key ? undefined : configMap[k]),
      } as unknown as ConfigService;
      expect(isWechatTransferConfigured(partial)).toBe(false);
    }
  });

  it("surfaces WeChat error message and invalid field on rejection", async () => {
    const errorBody = JSON.stringify({
      code: "INVALID_REQUEST",
      message: "参数错误",
      detail: {
        field: "transfer_scene_report_infos",
        issue: "INVALID",
        value: "岗位类型",
        location: "body",
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(errorBody, { status: 400 })),
    );

    const promise = new WechatTransferV3Client(fakeConfig).createBill({
      outBillNo: "WDabc",
      openid: "openid1",
      amountCents: 1000,
      remark: "提现",
    });

    await expect(promise).rejects.toThrow(
      "INVALID_REQUEST: 参数错误 (field: transfer_scene_report_infos)",
    );
    await expect(promise).rejects.toMatchObject({
      wechatCode: "INVALID_REQUEST",
      wechatMessage: "参数错误",
      wechatField: "transfer_scene_report_infos",
      wechatHttpStatus: 400,
    });
  });

  it("falls back to HTTP status when error body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 502 })),
    );

    await expect(
      new WechatTransferV3Client(fakeConfig).createBill({
        outBillNo: "WDabc",
        openid: "openid1",
        amountCents: 1000,
        remark: "提现",
      }),
    ).rejects.toThrow("WECHAT_HTTP_502");
  });
});
