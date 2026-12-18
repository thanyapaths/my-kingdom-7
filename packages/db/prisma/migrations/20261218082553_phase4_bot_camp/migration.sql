-- AlterEnum
ALTER TYPE "Currency" ADD VALUE 'bot_seconds';

-- AlterTable
ALTER TABLE "Character" ADD COLUMN     "botLastGrantDay" TEXT,
ADD COLUMN     "botPurchaseDay" TEXT,
ADD COLUMN     "botPurchasesToday" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "botSettings" JSONB,
ADD COLUMN     "campPending" JSONB;
