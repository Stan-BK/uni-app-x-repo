import {
  createCipheriv,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertPublicKeyIdMatches,
  assertWechatPayResponseSignature,
  buildWechatPayAuthorizationHeader,
  buildWechatPayRequestSignMessage,
  decryptWechatPayResource,
  isWechatPayV3EnvConfigured,
  parseWechatPayNotification,
  verifyWechatPaySignature,
  WechatPayV3Client,
  WechatPayResponseVerifyError,
} from "./wechat-pay-v3.client";

const TEST_PUBLIC_KEY_ID = "PUB_KEY_ID_TEST_0001";
const TEST_KEY_PAIR = generateKeyPairSync("rsa", { modulusLength: 2048 });
const TEST_PRIVATE_KEY_PEM = String(
  TEST_KEY_PAIR.privateKey.export({ type: "pkcs8", format: "pem" }),
);
const TEST_PUBLIC_KEY_PEM = String(
  TEST_KEY_PAIR.publicKey.export({ type: "spki", format: "pem" }),
);

function signHttpMessage(
  privateKeyPem: string,
  timestamp: string,
  nonce: string,
  body: string,
): string {
  return createSign("RSA-SHA256")
    .update(`${timestamp}\n${nonce}\n${body}\n`)
    .sign(privateKeyPem, "base64");
}

function mockConfig(
  overrides: Record<string, string | undefined> = {},
): ConfigService {
  const values: Record<string, string | undefined> = {
    WECHAT_PAY_MCH_ID: "1900000109",
    WECHAT_PAY_APP_ID: "wx1234567890",
    WECHAT_PAY_MCH_SERIAL: "MCH_SERIAL_TEST",
    WECHAT_PAY_PRIVATE_KEY: TEST_PRIVATE_KEY_PEM,
    WECHAT_PAY_API_V3_KEY: "0123456789abcdef0123456789abcdef",
    WECHAT_PAY_NOTIFY_URL: "https://example.com/api/payments/wechat/notify",
    WECHAT_PAY_PUBLIC_KEY: TEST_PUBLIC_KEY_PEM,
    WECHAT_PAY_PUBLIC_KEY_ID: TEST_PUBLIC_KEY_ID,
    ...overrides,
  };
  return {
    get: (key: string) => values[key],
  } as ConfigService;
}

function signedResponse(body: string, status = 200): Response {
  const timestamp = "1609459200";
  const nonce = "response-nonce";
  return new Response(body, {
    status,
    headers: {
      "wechatpay-timestamp": timestamp,
      "wechatpay-nonce": nonce,
      "wechatpay-signature": signHttpMessage(
        TEST_PRIVATE_KEY_PEM,
        timestamp,
        nonce,
        body,
      ),
      "wechatpay-serial": TEST_PUBLIC_KEY_ID,
    },
  });
}

function buildSignedNotification(input: {
  timestamp: string;
  privateKeyPem?: string;
  publicKeyPem?: string;
  publicKeyId?: string;
  serial?: string;
}) {
  const apiV3Key = "0123456789abcdef0123456789abcdef";
  const associatedData = "transaction";
  const resourceNonce = "test-nonce-12";
  const plaintext = JSON.stringify({
    mchid: "1900000109",
    appid: "wx1234567890",
    out_trade_no: "POabcdef",
    transaction_id: "4200001234",
    trade_state: "SUCCESS",
    amount: { total: 100 },
  });

  const key = Buffer.from(apiV3Key, "utf8");
  const iv = Buffer.from(resourceNonce, "utf8");
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(associatedData, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  const ciphertext = Buffer.concat([encrypted, authTag]).toString("base64");

  const body = JSON.stringify({
    resource: {
      ciphertext,
      nonce: resourceNonce,
      associated_data: associatedData,
    },
  });

  const privateKeyPem = input.privateKeyPem ?? TEST_PRIVATE_KEY_PEM;
  const publicKeyId = input.publicKeyId ?? TEST_PUBLIC_KEY_ID;
  const headerNonce = randomBytes(16).toString("hex");
  const message = `${input.timestamp}\n${headerNonce}\n${body}\n`;
  const signature = createSign("RSA-SHA256")
    .update(message)
    .sign(privateKeyPem, "base64");

  return {
    apiV3Key,
    publicKeyPem: input.publicKeyPem ?? TEST_PUBLIC_KEY_PEM,
    publicKeyId,
    body,
    headers: {
      "wechatpay-signature": signature,
      "wechatpay-timestamp": input.timestamp,
      "wechatpay-nonce": headerNonce,
      "wechatpay-serial": input.serial ?? publicKeyId,
    },
  };
}

describe("wechat pay v3 crypto", () => {
  it("builds stable request authorization with a fixed RSA key", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });

    const input = {
      method: "POST",
      urlPath: "/v3/pay/transactions/jsapi",
      timestamp: "1609459200",
      nonce: "nonce-fixed-123456789012345678",
      body: '{"out_trade_no":"PO123"}',
      privateKeyPem: String(privateKeyPem),
      mchId: "1900000109",
      mchSerial: "3775B6A258AC4C22A7AA6EAE874D42BEC9870785",
    };

    const message = buildWechatPayRequestSignMessage(input);
    expect(message).toBe(
      "POST\n/v3/pay/transactions/jsapi\n1609459200\nnonce-fixed-123456789012345678\n{\"out_trade_no\":\"PO123\"}\n",
    );

    const authorization = buildWechatPayAuthorizationHeader(input);
    const signature = authorization.match(/signature="([^"]+)"/)?.[1];
    expect(signature).toBeTruthy();

    const verified = createVerify("RSA-SHA256")
      .update(message)
      .verify(String(publicKeyPem), signature!, "base64");
    expect(verified).toBe(true);
  });

  it("decrypts notification resource and verifies callback signature", () => {
    const apiV3Key = "0123456789abcdef0123456789abcdef";
    const associatedData = "transaction";
    const nonce = "test-nonce-12";
    const plaintext = JSON.stringify({
      mchid: "1900000109",
      appid: "wx1234567890",
      out_trade_no: "POabcdef",
      transaction_id: "4200001234",
      trade_state: "SUCCESS",
      amount: { total: 100 },
    });

    const key = Buffer.from(apiV3Key, "utf8");
    const iv = Buffer.from(nonce, "utf8");
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(associatedData, "utf8"));
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const ciphertext = Buffer.concat([encrypted, authTag]).toString("base64");

    const decrypted = decryptWechatPayResource({
      ciphertext,
      nonce,
      associatedData,
      apiV3Key,
    });
    expect(JSON.parse(decrypted)).toMatchObject({
      out_trade_no: "POabcdef",
      transaction_id: "4200001234",
      trade_state: "SUCCESS",
    });

    const timestamp = "1609459200";
    const signed = buildSignedNotification({ timestamp });

    const parsed = parseWechatPayNotification(
      signed.headers,
      signed.body,
      {
        apiV3Key: signed.apiV3Key,
        publicKeyPem: signed.publicKeyPem,
        publicKeyId: signed.publicKeyId,
        now: new Date(Number(timestamp) * 1000),
      },
    );

    expect(parsed).toEqual({
      outTradeNo: "POabcdef",
      amountCents: 100,
      transactionId: "4200001234",
      appId: "wx1234567890",
      mchId: "1900000109",
      tradeState: "SUCCESS",
    });
  });

  it("rejects notification when timestamp is outside the 5 minute window", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signed = buildSignedNotification({ timestamp });
    const staleNow = new Date((Number(timestamp) + 6 * 60) * 1000);

    expect(() =>
      parseWechatPayNotification(signed.headers, signed.body, {
        apiV3Key: signed.apiV3Key,
        publicKeyPem: signed.publicKeyPem,
        publicKeyId: signed.publicKeyId,
        now: staleNow,
      }),
    ).toThrow(UnauthorizedException);
  });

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

  it("rejects notification when callback signature is invalid", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signed = buildSignedNotification({ timestamp });

    expect(() =>
      parseWechatPayNotification(
        {
          ...signed.headers,
          "wechatpay-signature": "AAAA",
        },
        signed.body,
        {
          apiV3Key: signed.apiV3Key,
          publicKeyPem: signed.publicKeyPem,
          publicKeyId: signed.publicKeyId,
          now: new Date(Number(timestamp) * 1000),
        },
      ),
    ).toThrow(UnauthorizedException);
  });

  it("verifies signature with publicKeyPem via verifyWechatPaySignature", () => {
    const timestamp = "1609459200";
    const nonce = "nonce-verify-01";
    const body = '{"id":"evt-1"}';
    const signature = createSign("RSA-SHA256")
      .update(`${timestamp}\n${nonce}\n${body}\n`)
      .sign(TEST_PRIVATE_KEY_PEM, "base64");

    expect(
      verifyWechatPaySignature({
        timestamp,
        nonce,
        body,
        signature,
        publicKeyPem: TEST_PUBLIC_KEY_PEM,
      }),
    ).toBe(true);

    expect(
      verifyWechatPaySignature({
        timestamp,
        nonce,
        body: '{"id":"evt-tampered"}',
        signature,
        publicKeyPem: TEST_PUBLIC_KEY_PEM,
      }),
    ).toBe(false);
  });

  it("checks public key id verbatim via assertPublicKeyIdMatches", () => {
    expect(() =>
      assertPublicKeyIdMatches(TEST_PUBLIC_KEY_ID, TEST_PUBLIC_KEY_ID),
    ).not.toThrow();

    expect(() =>
      assertPublicKeyIdMatches(undefined, TEST_PUBLIC_KEY_ID),
    ).toThrow(UnauthorizedException);

    expect(() =>
      assertPublicKeyIdMatches("   ", TEST_PUBLIC_KEY_ID),
    ).toThrow(UnauthorizedException);

    expect(() =>
      assertPublicKeyIdMatches(
        TEST_PUBLIC_KEY_ID.toLowerCase(),
        TEST_PUBLIC_KEY_ID,
      ),
    ).toThrow(UnauthorizedException);
  });

  it("trims WECHAT_PAY_PUBLIC_KEY_ID in WechatPayV3Client.parseNotification", () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signed = buildSignedNotification({
      timestamp,
      serial: TEST_PUBLIC_KEY_ID,
    });

    const parsed = WechatPayV3Client.parseNotification(
      signed.headers,
      signed.body,
      mockConfig({ WECHAT_PAY_PUBLIC_KEY_ID: `${TEST_PUBLIC_KEY_ID}\n` }),
    );

    expect(parsed.outTradeNo).toBe("POabcdef");
  });
});

describe("assertWechatPayResponseSignature", () => {
  it("accepts a valid success response signature", () => {
    const body = '{"prepay_id":"wx123"}';
    const timestamp = "1609459200";
    const nonce = "resp-nonce";
    const signature = signHttpMessage(
      TEST_PRIVATE_KEY_PEM,
      timestamp,
      nonce,
      body,
    );

    expect(() =>
      assertWechatPayResponseSignature({
        headers: {
          "wechatpay-timestamp": timestamp,
          "wechatpay-nonce": nonce,
          "wechatpay-signature": signature,
          "wechatpay-serial": TEST_PUBLIC_KEY_ID,
        },
        body,
        publicKeyPem: TEST_PUBLIC_KEY_PEM,
        publicKeyId: TEST_PUBLIC_KEY_ID,
      }),
    ).not.toThrow();
  });

  it("accepts a valid signature when response body is empty (e.g. 204)", () => {
    const body = "";
    const timestamp = "1609459200";
    const nonce = "resp-nonce-empty";
    const signature = signHttpMessage(
      TEST_PRIVATE_KEY_PEM,
      timestamp,
      nonce,
      body,
    );

    expect(() =>
      assertWechatPayResponseSignature({
        headers: {
          "wechatpay-timestamp": timestamp,
          "wechatpay-nonce": nonce,
          "wechatpay-signature": signature,
          "wechatpay-serial": TEST_PUBLIC_KEY_ID,
        },
        body,
        publicKeyPem: TEST_PUBLIC_KEY_PEM,
        publicKeyId: TEST_PUBLIC_KEY_ID,
      }),
    ).not.toThrow();
  });

  it("rejects wrong serial (including case mismatch) without accepting body", () => {
    const body = '{"prepay_id":"wx123"}';
    const timestamp = "1609459200";
    const nonce = "resp-nonce";
    const signature = signHttpMessage(
      TEST_PRIVATE_KEY_PEM,
      timestamp,
      nonce,
      body,
    );

    for (const wrongSerial of [
      "PUB_KEY_ID_OTHER",
      TEST_PUBLIC_KEY_ID.toLowerCase(),
    ]) {
      let caught: unknown;
      try {
        assertWechatPayResponseSignature({
          headers: {
            "wechatpay-timestamp": timestamp,
            "wechatpay-nonce": nonce,
            "wechatpay-signature": signature,
            "wechatpay-serial": wrongSerial,
          },
          body,
          publicKeyPem: TEST_PUBLIC_KEY_PEM,
          publicKeyId: TEST_PUBLIC_KEY_ID,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(WechatPayResponseVerifyError);
      expect((caught as WechatPayResponseVerifyError).message).toBe(
        "WECHAT_RESPONSE_VERIFY_FAILED",
      );
      expect((caught as WechatPayResponseVerifyError).wechatCode).toBe(
        "WECHAT_RESPONSE_VERIFY_FAILED",
      );
    }
  });

  it("rejects bad signature and WECHATPAY/SIGNTEST/ probe traffic", () => {
    const body = '{"prepay_id":"wx123"}';
    const timestamp = "1609459200";
    const nonce = "resp-nonce";

    for (const badSig of ["AAAA", "WECHATPAY/SIGNTEST/probe-sig"]) {
      let caught: unknown;
      try {
        assertWechatPayResponseSignature({
          headers: {
            "wechatpay-timestamp": timestamp,
            "wechatpay-nonce": nonce,
            "wechatpay-signature": badSig,
            "wechatpay-serial": TEST_PUBLIC_KEY_ID,
          },
          body,
          publicKeyPem: TEST_PUBLIC_KEY_PEM,
          publicKeyId: TEST_PUBLIC_KEY_ID,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(WechatPayResponseVerifyError);
      expect((caught as WechatPayResponseVerifyError).message).toBe(
        "WECHAT_RESPONSE_VERIFY_FAILED",
      );
      expect((caught as WechatPayResponseVerifyError).wechatCode).toBe(
        "WECHAT_RESPONSE_VERIFY_FAILED",
      );
    }
  });

  it("rejects missing wechatpay-* verification headers", () => {
    const body = '{"prepay_id":"wx123"}';
    const timestamp = "1609459200";
    const nonce = "resp-nonce";
    const signature = signHttpMessage(
      TEST_PRIVATE_KEY_PEM,
      timestamp,
      nonce,
      body,
    );
    const fullHeaders = {
      "wechatpay-timestamp": timestamp,
      "wechatpay-nonce": nonce,
      "wechatpay-signature": signature,
      "wechatpay-serial": TEST_PUBLIC_KEY_ID,
    };

    for (const missingKey of [
      "wechatpay-signature",
      "wechatpay-timestamp",
      "wechatpay-nonce",
      "wechatpay-serial",
    ] as const) {
      const headers = { ...fullHeaders };
      delete headers[missingKey];

      let caught: unknown;
      try {
        assertWechatPayResponseSignature({
          headers,
          body,
          publicKeyPem: TEST_PUBLIC_KEY_PEM,
          publicKeyId: TEST_PUBLIC_KEY_ID,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(WechatPayResponseVerifyError);
      expect((caught as WechatPayResponseVerifyError).message).toBe(
        "WECHAT_RESPONSE_VERIFY_FAILED",
      );
      expect((caught as WechatPayResponseVerifyError).wechatCode).toBe(
        "WECHAT_RESPONSE_VERIFY_FAILED",
      );
    }
  });
});

describe("isWechatPayV3EnvConfigured", () => {
  it("is false when only the legacy platform certificate is set", () => {
    expect(
      isWechatPayV3EnvConfigured(
        mockConfig({
          WECHAT_PAY_PUBLIC_KEY: undefined,
          WECHAT_PAY_PUBLIC_KEY_ID: undefined,
          WECHAT_PAY_PLATFORM_CERT:
            "-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----",
        }),
      ),
    ).toBe(false);
  });

  it("is true when public key env vars are set without a platform certificate", () => {
    expect(
      isWechatPayV3EnvConfigured(
        mockConfig({ WECHAT_PAY_PLATFORM_CERT: undefined }),
      ),
    ).toBe(true);
  });
});

describe("WechatPayV3Client.request headers and verify", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the public key id and verifies an ok response before parsing", async () => {
    let requestInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        requestInit = init;
        return signedResponse('{"prepay_id":"wx123"}');
      }),
    );

    await expect(
      new WechatPayV3Client(mockConfig()).createJsapi({
        outTradeNo: "PO123",
        amountCents: 100,
        description: "活动报名",
        payerOpenId: "openid-1",
        expireAt: new Date("2026-12-01T08:00:00.000Z"),
      }),
    ).resolves.toEqual({ prepayId: "wx123" });

    expect(new Headers(requestInit?.headers).get("Wechatpay-Serial")).toBe(
      TEST_PUBLIC_KEY_ID,
    );
  });

  it("trims WECHAT_PAY_PUBLIC_KEY_ID when constructing client", async () => {
    let requestInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        requestInit = init;
        return signedResponse('{"prepay_id":"wx123"}');
      }),
    );

    const client = new WechatPayV3Client(
      mockConfig({ WECHAT_PAY_PUBLIC_KEY_ID: ` ${TEST_PUBLIC_KEY_ID}\r\n` }),
    );

    await expect(
      client.createJsapi({
        outTradeNo: "PO123",
        amountCents: 100,
        description: "活动报名",
        payerOpenId: "openid-1",
        expireAt: new Date("2026-12-01T08:00:00.000Z"),
      }),
    ).resolves.toEqual({ prepayId: "wx123" });

    expect(new Headers(requestInit?.headers).get("Wechatpay-Serial")).toBe(
      TEST_PUBLIC_KEY_ID,
    );
  });

  it("throws WECHAT_RESPONSE_VERIFY_FAILED for a bad ok-response signature", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const response = signedResponse('{"prepay_id":"wx123"}');
        response.headers.set("wechatpay-signature", "AAAA");
        return response;
      }),
    );

    await expect(
      new WechatPayV3Client(mockConfig()).createJsapi({
        outTradeNo: "PO123",
        amountCents: 100,
        description: "活动报名",
        payerOpenId: "openid-1",
        expireAt: new Date("2026-12-01T08:00:00.000Z"),
      }),
    ).rejects.toMatchObject({
      message: "WECHAT_RESPONSE_VERIFY_FAILED",
      wechatCode: "WECHAT_RESPONSE_VERIFY_FAILED",
    });
  });

  it("verifies an empty 2xx body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => signedResponse("")));

    await expect(
      new WechatPayV3Client(mockConfig()).close("PO123"),
    ).resolves.toBe("closed");
  });

  it("does not require response signature headers on non-2xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('{"code":"OUT_TRADE_NO_USED"}', { status: 400 }),
      ),
    );

    await expect(
      new WechatPayV3Client(mockConfig()).createJsapi({
        outTradeNo: "PO123",
        amountCents: 100,
        description: "活动报名",
        payerOpenId: "openid-1",
        expireAt: new Date("2026-12-01T08:00:00.000Z"),
      }),
    ).rejects.toMatchObject({
      message: "OUT_TRADE_NO_USED",
      wechatCode: "OUT_TRADE_NO_USED",
    });
  });

  it("maps ORDER_NOT_EXIST from query HTTP error to NOTPAY", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('{"code":"ORDER_NOT_EXIST"}', { status: 404 }),
      ),
    );

    await expect(
      new WechatPayV3Client(mockConfig()).query("PO-new-order"),
    ).resolves.toEqual({
      tradeState: "NOTPAY",
      transactionId: null,
      amountCents: null,
    });
  });
  it.each(["ORDER_NOT_EXIST", "ORDERCLOSED"])(
    "maps %s from close HTTP error to closed",
    async (code) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () => new Response(JSON.stringify({ code }), { status: 400 }),
        ),
      );

      await expect(
        new WechatPayV3Client(mockConfig()).close("PO-never-created"),
      ).resolves.toBe("closed");
    },
  );

  it("maps ORDERPAID from close HTTP error to paid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('{"code":"ORDERPAID"}', { status: 400 }),
      ),
    );

    await expect(
      new WechatPayV3Client(mockConfig()).close("PO-paid"),
    ).resolves.toBe("paid");
  });
});
