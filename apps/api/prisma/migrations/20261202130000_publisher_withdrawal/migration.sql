-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('creating', 'transferring', 'succeeded', 'failed');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LedgerEntryType" ADD VALUE 'withdrawal_debit';
ALTER TYPE "LedgerEntryType" ADD VALUE 'withdrawal_refund';

-- CreateTable
CREATE TABLE "Withdrawal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "outBillNo" TEXT NOT NULL,
    "transferBillNo" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" "WithdrawalStatus" NOT NULL,
    "packageInfo" TEXT,
    "wechatState" TEXT,
    "failReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Withdrawal_pkey" PRIMARY KEY ("id"),
    -- Prisma cannot express CHECK constraints; enforced here.
    CONSTRAINT "Withdrawal_amountCents_positive" CHECK ("amountCents" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "Withdrawal_outBillNo_key" ON "Withdrawal"("outBillNo");

-- CreateIndex
CREATE UNIQUE INDEX "Withdrawal_transferBillNo_key" ON "Withdrawal"("transferBillNo");

-- CreateIndex
CREATE INDEX "Withdrawal_status_createdAt_idx" ON "Withdrawal"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Withdrawal_userId_requestId_key" ON "Withdrawal"("userId", "requestId");

-- AddForeignKey
ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
