import { Module } from "@nestjs/common";
import { ActivitiesModule } from "../activities/activities.module";
import { AdminAuthModule } from "../admin-auth/admin-auth.module";
import { SubscribeMessagesModule } from "../subscribe-messages/subscribe-messages.module";
import { AdminActivitiesController } from "./admin-activities.controller";
import { AdminActivitiesService } from "./admin-activities.service";

@Module({
  imports: [AdminAuthModule, ActivitiesModule, SubscribeMessagesModule],
  controllers: [AdminActivitiesController],
  providers: [AdminActivitiesService],
})
export class AdminActivitiesModule {}
