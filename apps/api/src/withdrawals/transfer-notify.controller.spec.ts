import { UnauthorizedException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const parseMock = vi.fn();
vi.mock("./wechat-transfer.client", () => ({
  parseWechatTransferNotification: (...args: unknown[]) => parseMock(...args),
}));

import { TransferNotifyController } from "./transfer-notify.controller";

describe("TransferNotifyController", () => {
  const service = { syncByOutBillNo: vi.fn() };
  const config = {
    get: (key: string) =>
      ({
        WECHAT_PAY_API_V3_KEY: "k",
        WECHAT_PAY_PUBLIC_KEY: "line1\\nline2",
        WECHAT_PAY_PUBLIC_KEY_ID: " PUB_KEY_ID_1 ",
      })[key],
  };
  let controller: TransferNotifyController;

  beforeEach(() => {
    vi.clearAllMocks();
    service.syncByOutBillNo.mockResolvedValue(undefined);
    controller = new TransferNotifyController(service as never, config as never);
  });

  const req = (rawBody?: Buffer) =>
    ({ rawBody, headers: { "wechatpay-serial": "x" } }) as never;

  it("rejects when raw body is missing", async () => {
    await expect(controller.notify(req())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(service.syncByOutBillNo).not.toHaveBeenCalled();
  });

  it("rejects when verification fails and does not sync", async () => {
    parseMock.mockImplementation(() => {
      throw new Error("bad signature");
    });

    await expect(controller.notify(req(Buffer.from("{}")))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(service.syncByOutBillNo).not.toHaveBeenCalled();
  });

  it("syncs only by trusted outBillNo and returns SUCCESS", async () => {
    parseMock.mockReturnValue({
      outBillNo: "WD123",
      transferBillNo: "tb",
      state: "SUCCESS",
      failReason: null,
    });

    const res = await controller.notify(req(Buffer.from("{}")));

    expect(res).toEqual({ code: "SUCCESS" });
    expect(service.syncByOutBillNo).toHaveBeenCalledWith("WD123");
    const cfg = parseMock.mock.calls[0]![2] as Record<string, string>;
    expect(cfg.publicKeyPem).toBe("line1\nline2");
    expect(cfg.publicKeyId).toBe("PUB_KEY_ID_1");
  });

  it("propagates sync failures so WeChat retries", async () => {
    parseMock.mockReturnValue({ outBillNo: "WD123" });
    service.syncByOutBillNo.mockRejectedValue(new Error("wechat down"));

    await expect(controller.notify(req(Buffer.from("{}")))).rejects.toThrow(
      "wechat down",
    );
  });
});
