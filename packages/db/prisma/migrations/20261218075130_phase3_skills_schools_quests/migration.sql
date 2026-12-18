-- CreateEnum
CREATE TYPE "QuestStatus" AS ENUM ('active', 'completed');

-- AlterTable
ALTER TABLE "Character" ADD COLUMN     "formerSchools" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "freeStatResets" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "hotbar" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "stance" TEXT NOT NULL DEFAULT 'balanced';

-- CreateTable
CREATE TABLE "Skill" (
    "characterId" UUID NOT NULL,
    "skillDefId" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "enlightened" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Skill_pkey" PRIMARY KEY ("characterId","skillDefId")
);

-- CreateTable
CREATE TABLE "Meridian" (
    "characterId" UUID NOT NULL,
    "meridianId" TEXT NOT NULL,
    "pointsOpened" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Meridian_pkey" PRIMARY KEY ("characterId","meridianId")
);

-- CreateTable
CREATE TABLE "QuestProgress" (
    "characterId" UUID NOT NULL,
    "questId" TEXT NOT NULL,
    "status" "QuestStatus" NOT NULL DEFAULT 'active',
    "progress" JSONB NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuestProgress_pkey" PRIMARY KEY ("characterId","questId")
);

-- CreateIndex
CREATE INDEX "QuestProgress_characterId_status_idx" ON "QuestProgress"("characterId", "status");

-- AddForeignKey
ALTER TABLE "Skill" ADD CONSTRAINT "Skill_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Meridian" ADD CONSTRAINT "Meridian_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuestProgress" ADD CONSTRAINT "QuestProgress_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
