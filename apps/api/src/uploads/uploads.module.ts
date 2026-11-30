import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CanPublishGuard } from "../common/guards/can-publish.guard";
import { createObjectStorage } from "./create-object-storage";
import { OBJECT_STORAGE } from "./object-storage";
import { UploadsController } from "./uploads.controller";

@Module({
  imports: [AuthModule],
  controllers: [UploadsController],
  providers: [
    CanPublishGuard,
    {
      provide: OBJECT_STORAGE,
      useFactory: () => {
        const publicApiBase =
          process.env.PUBLIC_API_BASE?.replace(/\/$/, "") ||
          "http://127.0.0.1:3000/api";
        return createObjectStorage({ publicApiBase });
      },
    },
  ],
})
export class UploadsModule {}
