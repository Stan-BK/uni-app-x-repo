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
import { WithdrawalsScanner } from "./withdrawals.scanner";
import { WithdrawalsService } from "./withdrawals.service";

@Module({
  imports: [PrismaModule, ConfigModule, AuthModule],
  controllers: [TransferNotifyController],
  providers: [
    {
      provide: WECHAT_TRANSFER_PORT,
      // 与 PaymentsModule 一致：配置齐全才走真实微信；否则回退 Fake（仅本地开发/测试）
      useFactory: (config: ConfigService): WechatTransferPort => {
        if (isWechatTransferConfigured(config)) {
          return new WechatTransferV3Client(config);
        }
        if (process.env.NODE_ENV === "production") {
          new Logger("WithdrawalsModule").error(
            "WeChat transfer env incomplete in production; falling back to FakeWechatTransfer",
          );
        }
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
