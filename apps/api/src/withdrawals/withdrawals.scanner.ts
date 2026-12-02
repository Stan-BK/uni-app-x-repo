import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { WithdrawalStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { WithdrawalsService } from "./withdrawals.service";

const SCAN_INTERVAL_MS = 60_000;
const BATCH_SIZE = 50;

/**
 * 每分钟对未终态提现单查单补偿（进程内定时器，模式与 SettlementScanner 一致；
 * 不引入 Redis / MQ，ADR-0020）。
 */
@Injectable()
export class WithdrawalsScanner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WithdrawalsScanner.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  /** 进程内互斥：上一轮未结束时跳过本轮，避免重叠扫描 */
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly withdrawals: WithdrawalsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === "test" || process.env.VITEST) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.error("withdrawal scan tick failed", error);
      });
    }, SCAN_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** 带重叠保护的一轮扫描；上一轮仍在运行则直接跳过 */
  async tick(now = new Date()): Promise<void> {
    if (this.running) {
      this.logger.warn("withdrawal scan skipped: previous tick still running");
      return;
    }
    this.running = true;
    try {
      await this.scan(now);
    } finally {
      this.running = false;
    }
  }

  /**
   * creating 与 transferring 分开各取一批（每批最多 50 条）：
   * transferring 单据最长可停留 24h（等用户确认收款），积压时若与 creating 共用
   * 同一个 take 窗口，会挤占「1h 查不到单 → 失败退款」所需的扫描名额。
   * 因此先处理 creating，再处理 transferring。
   */
  async scan(now = new Date()): Promise<void> {
    await this.scanStatus(WithdrawalStatus.creating, now);
    await this.scanStatus(WithdrawalStatus.transferring, now);
  }

  private async scanStatus(
    status: typeof WithdrawalStatus.creating | typeof WithdrawalStatus.transferring,
    now: Date,
  ): Promise<void> {
    let rows: Array<{ id: string }>;
    try {
      rows = await this.prisma.withdrawal.findMany({
        where: { status },
        orderBy: { createdAt: "asc" },
        take: BATCH_SIZE,
        select: { id: true },
      });
    } catch (error) {
      this.logger.error(`withdrawal scan query failed status=${status}`, error);
      return;
    }
    for (const row of rows) {
      try {
        await this.withdrawals.syncOne(row.id, now);
      } catch (error) {
        this.logger.warn(`withdrawal sync failed id=${row.id}`, error);
      }
    }
  }
}
