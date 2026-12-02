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
import type { TransferNotification } from "./wechat-transfer.port";
import { WithdrawalsService } from "./withdrawals.service";

/** 微信商家转账回调（公开，靠验签）。与 PaymentsController 一致使用 main.ts 的 rawBody */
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
    const rawBody = req.rawBody;
    if (!rawBody) {
      throw new UnauthorizedException("微信支付回调验签失败");
    }

    let parsed: TransferNotification;
    try {
      parsed = parseWechatTransferNotification(req.headers, rawBody, {
        apiV3Key: this.config.get<string>("WECHAT_PAY_API_V3_KEY") ?? "",
        publicKeyPem: (
          this.config.get<string>("WECHAT_PAY_PUBLIC_KEY") ?? ""
        ).replace(/\\n/g, "\n"),
        publicKeyId:
          this.config.get<string>("WECHAT_PAY_PUBLIC_KEY_ID")?.trim() ?? "",
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException("微信支付回调验签失败");
    }

    this.logger.log(`transfer notify outBillNo=${parsed.outBillNo}`);
    // 只信任 outBillNo；状态一律以主动查单为准。查单失败抛 5xx，让微信按退避重试
    await this.withdrawals.syncByOutBillNo(parsed.outBillNo);
    return { code: "SUCCESS" };
  }
}
