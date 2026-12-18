-- AlterEnum
ALTER TYPE "Currency" ADD VALUE 'summon_points';

-- CreateTable
CREATE TABLE "FollowerAccount" (
    "characterId" UUID NOT NULL,
    "barracksCapacity" INTEGER NOT NULL,
    "summonPoints" INTEGER NOT NULL DEFAULT 0,
    "lastWageDay" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FollowerAccount_pkey" PRIMARY KEY ("characterId")
);

-- CreateTable
CREATE TABLE "Mercenary" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "appearanceSeed" INTEGER NOT NULL,
    "classId" TEXT NOT NULL,
    "tier" INTEGER NOT NULL DEFAULT 1,
    "level" INTEGER NOT NULL DEFAULT 1,
    "exp" INTEGER NOT NULL DEFAULT 0,
    "quality" INTEGER NOT NULL,
    "traits" JSONB NOT NULL,
    "originRegionId" TEXT NOT NULL,
    "morale" INTEGER NOT NULL,
    "unpaidDays" INTEGER NOT NULL DEFAULT 0,
    "stats" JSONB NOT NULL,
    "equipment" JSONB NOT NULL DEFAULT '{}',
    "tonic" BOOLEAN NOT NULL DEFAULT false,
    "injuredUntil" TIMESTAMP(3),
    "activeSlot" INTEGER,
    "hiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mercenary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "General" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "generalDefId" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "exp" INTEGER NOT NULL DEFAULT 0,
    "stars" INTEGER NOT NULL DEFAULT 1,
    "loyalty" INTEGER NOT NULL,
    "injuredUntil" TIMESTAMP(3),
    "activeSlot" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "General_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecruitPool" (
    "characterId" UUID NOT NULL,
    "campId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "candidate" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecruitPool_pkey" PRIMARY KEY ("characterId","campId","slot")
);

-- CreateTable
CREATE TABLE "GachaPity" (
    "characterId" UUID NOT NULL,
    "bannerId" TEXT NOT NULL,
    "pullsSinceSSR" INTEGER NOT NULL DEFAULT 0,
    "pullsSinceUR" INTEGER NOT NULL DEFAULT 0,
    "totalPulls" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "GachaPity_pkey" PRIMARY KEY ("characterId","bannerId")
);

-- CreateTable
CREATE TABLE "GachaLog" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "bannerId" TEXT NOT NULL,
    "resultDefId" TEXT NOT NULL,
    "rarity" TEXT NOT NULL,
    "forced" TEXT,
    "paidWith" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GachaLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Mercenary_characterId_idx" ON "Mercenary"("characterId");

-- CreateIndex
CREATE INDEX "General_characterId_generalDefId_idx" ON "General"("characterId", "generalDefId");

-- CreateIndex
CREATE INDEX "GachaLog_characterId_createdAt_idx" ON "GachaLog"("characterId", "createdAt");

-- AddForeignKey
ALTER TABLE "FollowerAccount" ADD CONSTRAINT "FollowerAccount_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mercenary" ADD CONSTRAINT "Mercenary_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "General" ADD CONSTRAINT "General_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitPool" ADD CONSTRAINT "RecruitPool_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GachaPity" ADD CONSTRAINT "GachaPity_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GachaLog" ADD CONSTRAINT "GachaLog_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
