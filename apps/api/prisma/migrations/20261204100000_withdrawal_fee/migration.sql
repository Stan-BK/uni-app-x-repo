-- AlterTable
ALTER TABLE "Withdrawal"
  ADD COLUMN "feeCents"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "payoutCents" INTEGER NOT NULL DEFAULT 0;

-- 迁移前发起的提现单没有手续费，到账金额即提现金额
UPDATE "Withdrawal" SET "payoutCents" = "amountCents";
