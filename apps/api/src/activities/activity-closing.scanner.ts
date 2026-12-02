import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ActivityLifecycle } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { ActivitiesService } from "./activities.service";

const SCAN_INTERVAL_MS = 60_000;

/** 每分钟推进 closing 活动：重试退款，全部成功后落到 closeTarget（ADR-0019） */
@Injectable()
export class ActivityClosingScanner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivityClosingScanner.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activitiesService: ActivitiesService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === "test" || process.env.VITEST) {
      return;
    }
    this.timer = setInterval(() => {
      void this.scan().catch((error: unknown) => {
        this.logger.error("activity closing scan tick failed", error);
      });
    }, SCAN_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async scan(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const activities = await this.prisma.activity.findMany({
        where: { lifecycle: ActivityLifecycle.closing },
        select: { id: true },
      });
      for (const activity of activities) {
        try {
          await this.activitiesService.finishClosing(activity.id);
        } catch (error) {
          this.logger.warn(
            `finish closing failed for activity ${activity.id}`,
            error,
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
