import {
  createCipheriv,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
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
