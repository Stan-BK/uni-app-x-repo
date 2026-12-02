import { Logger, Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { AuthModule } from "../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { DisabledWechatTransfer } from "./disabled-wechat-transfer";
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
      // 配置齐全才走真实微信。缺配置时：
      // - 生产：注入 DisabledWechatTransfer，提现入口直接拒绝（不扣款），应用照常启动；
      // - 非生产：回退 FakeWechatTransfer 便于本地联调。
      // 生产禁止使用 Fake：否则会扣减用户余额却从未真实打款（资金风险）。
      useFactory: (config: ConfigService): WechatTransferPort => {
        if (isWechatTransferConfigured(config)) {
          return new WechatTransferV3Client(config);
        }
        if (process.env.NODE_ENV === "production") {
          new Logger("WithdrawalsModule").error(
            "WeChat transfer env incomplete in production; withdrawals are disabled",
          );
          return new DisabledWechatTransfer();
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
