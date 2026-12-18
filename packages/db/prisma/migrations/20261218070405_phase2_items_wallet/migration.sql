-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('silver', 'jade', 'bound_jade');

-- CreateEnum
CREATE TYPE "ItemLocation" AS ENUM ('bag', 'bank', 'equip', 'market', 'overflow');

-- AlterTable
ALTER TABLE "Character" ADD COLUMN     "dropFilter" JSONB NOT NULL DEFAULT '{"convertGrades":[]}',
ADD COLUMN     "hp" INTEGER,
ADD COLUMN     "mp" INTEGER;

-- CreateTable
CREATE TABLE "Wallet" (
    "characterId" UUID NOT NULL,
    "silver" BIGINT NOT NULL DEFAULT 0,
    "jade" BIGINT NOT NULL DEFAULT 0,
    "boundJade" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("characterId")
);

-- CreateTable
CREATE TABLE "CurrencyLedger" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "currency" "Currency" NOT NULL,
    "delta" BIGINT NOT NULL,
    "balanceAfter" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "refId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CurrencyLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemInstance" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "itemDefId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 1,
    "grade" TEXT NOT NULL,
    "enhance" INTEGER NOT NULL DEFAULT 0,
    "enhanceFailStack" INTEGER NOT NULL DEFAULT 0,
    "bound" BOOLEAN NOT NULL DEFAULT false,
    "options" JSONB,
    "craftedBy" TEXT,
    "location" "ItemLocation" NOT NULL,
    "slot" INTEGER,
    "equipSlot" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ItemInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemLedger" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "itemDefId" TEXT NOT NULL,
    "itemInstanceId" UUID,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "refId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemLedger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CurrencyLedger_characterId_createdAt_idx" ON "CurrencyLedger"("characterId", "createdAt");

-- CreateIndex
CREATE INDEX "ItemInstance_ownerId_location_idx" ON "ItemInstance"("ownerId", "location");

-- CreateIndex
CREATE UNIQUE INDEX "ItemInstance_ownerId_equipSlot_key" ON "ItemInstance"("ownerId", "equipSlot");

-- CreateIndex
CREATE INDEX "ItemLedger_characterId_createdAt_idx" ON "ItemLedger"("characterId", "createdAt");

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurrencyLedger" ADD CONSTRAINT "CurrencyLedger_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemInstance" ADD CONSTRAINT "ItemInstance_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemLedger" ADD CONSTRAINT "ItemLedger_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
