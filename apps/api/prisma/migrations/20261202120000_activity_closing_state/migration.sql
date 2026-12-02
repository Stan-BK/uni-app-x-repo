-- AlterEnum
ALTER TYPE "ActivityLifecycle" ADD VALUE 'closing' BEFORE 'cancelled';

-- CreateEnum
CREATE TYPE "ActivityCloseTarget" AS ENUM ('draft', 'cancelled');

-- AlterTable
ALTER TABLE "Activity" ADD COLUMN "closeTarget" "ActivityCloseTarget";
