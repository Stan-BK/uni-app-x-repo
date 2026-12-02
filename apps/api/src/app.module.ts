import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ActivitiesModule } from "./activities/activities.module";
import { AdminActivitiesModule } from "./admin-activities/admin-activities.module";
import { AdminAuditLogsModule } from "./admin-audit-logs/admin-audit-logs.module";
import { AdminAuthModule } from "./admin-auth/admin-auth.module";
import { AdminCommunityModule } from "./admin-community/admin-community.module";
import { AdminUsersModule } from "./admin-users/admin-users.module";
import { AdminWithdrawalsModule } from "./admin-withdrawals/admin-withdrawals.module";
import { AuthModule } from "./auth/auth.module";
import { CommunityModule } from "./community/community.module";
import { HealthModule } from "./health/health.module";
import { PrismaModule } from "./prisma/prisma.module";
import { PaymentsModule } from "./payments/payments.module";
import { SettlementModule } from "./settlement/settlement.module";
import { PublicActivitiesModule } from "./public-activities/public-activities.module";
import { RegistrationsModule } from "./registrations/registrations.module";
import { SubscribeMessagesModule } from "./subscribe-messages/subscribe-messages.module";
import { UploadsModule } from "./uploads/uploads.module";
import { WithdrawalsModule } from "./withdrawals/withdrawals.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    PrismaModule,
    AuthModule,
    ActivitiesModule,
    PublicActivitiesModule,
    PaymentsModule,
    SettlementModule,
    WithdrawalsModule,
    RegistrationsModule,
    SubscribeMessagesModule,
    UploadsModule,
    CommunityModule,
    AdminAuthModule,
    AdminUsersModule,
    AdminActivitiesModule,
    AdminAuditLogsModule,
    AdminCommunityModule,
    AdminWithdrawalsModule,
  ],
})
export class AppModule {}
