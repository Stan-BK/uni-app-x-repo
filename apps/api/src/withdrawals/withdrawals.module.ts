import { Logger, Module } from "@nestjs/common";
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
import { WithdrawalsController } from "./withdrawals.controller";
import { WithdrawalsScanner } from "./withdrawals.scanner";
import { WithdrawalsService } from "./withdrawals.service";

@Module({
  imports: [PrismaModule, ConfigModule, AuthModule],
  controllers: [WithdrawalsController, TransferNotifyController],
  providers: [
    {
      provide: WECHAT_TRANSFER_PORT,
      // 配置齐全才走真实微信；否则仅本地开发/测试回退 Fake。
      // 生产环境禁止回退：否则会扣减用户余额却从未真实打款（资金风险）。
      useFactory: (config: ConfigService): WechatTransferPort => {
        if (isWechatTransferConfigured(config)) {
          return new WechatTransferV3Client(config);
        }
        if (process.env.NODE_ENV === "production") {
          throw new Error(
            "WeChat transfer env incomplete in production: refuse to start withdrawals with FakeWechatTransfer",
          );
        }
        new Logger("WithdrawalsModule").warn(
          "WeChat transfer env incomplete; using FakeWechatTransfer (non-production only)",
        );
        return new FakeWechatTransfer();
      },
      inject: [ConfigService],
    },
    WithdrawalsService,
    WithdrawalsScanner,
  ],
  exports: [WithdrawalsService],
})
export class WithdrawalsModule {}
