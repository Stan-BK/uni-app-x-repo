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
