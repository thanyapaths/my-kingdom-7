-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'REFUNDED');

-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "characterId" UUID,
    "packageId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "provider" TEXT NOT NULL,
    "providerRef" TEXT,
    "providerTxnId" TEXT,
    "jadeGranted" INTEGER NOT NULL DEFAULT 0,
    "bonusJade" INTEGER NOT NULL DEFAULT 0,
    "firstTopup" BOOLEAN NOT NULL DEFAULT false,
    "failReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopPurchase" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "productId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "priceJade" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopPurchase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonthlyPass" (
    "characterId" UUID NOT NULL,
    "startDay" TEXT NOT NULL,
    "endDay" TEXT NOT NULL,
    "boundJadePerDay" INTEGER NOT NULL,
    "lastClaimDay" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonthlyPass_pkey" PRIMARY KEY ("characterId")
);

-- CreateTable
CREATE TABLE "CharacterPerks" (
    "characterId" UUID NOT NULL,
    "bagSlotsBonus" INTEGER NOT NULL DEFAULT 0,
    "campManualUntil" TIMESTAMP(3),
    "expBoostUntil" TIMESTAMP(3),
    "expBoostMultiplier" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CharacterPerks_pkey" PRIMARY KEY ("characterId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_providerTxnId_key" ON "PaymentOrder"("providerTxnId");

-- CreateIndex
CREATE INDEX "PaymentOrder_accountId_status_idx" ON "PaymentOrder"("accountId", "status");

-- CreateIndex
CREATE INDEX "PaymentOrder_characterId_idx" ON "PaymentOrder"("characterId");

-- CreateIndex
CREATE INDEX "ShopPurchase_accountId_productId_day_idx" ON "ShopPurchase"("accountId", "productId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "ShopPurchase_characterId_idempotencyKey_key" ON "ShopPurchase"("characterId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "PaymentOrder" ADD CONSTRAINT "PaymentOrder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentOrder" ADD CONSTRAINT "PaymentOrder_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopPurchase" ADD CONSTRAINT "ShopPurchase_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopPurchase" ADD CONSTRAINT "ShopPurchase_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyPass" ADD CONSTRAINT "MonthlyPass_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CharacterPerks" ADD CONSTRAINT "CharacterPerks_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
