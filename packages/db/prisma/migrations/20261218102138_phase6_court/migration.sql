-- CreateEnum
CREATE TYPE "CourtStatus" AS ENUM ('loyal', 'exiled', 'rebel');

-- CreateEnum
CREATE TYPE "CourtLedgerKind" AS ENUM ('favor', 'merit_military', 'merit_civil', 'rank_military', 'rank_civil', 'status');

-- CreateEnum
CREATE TYPE "ImpeachmentStatus" AS ENUM ('open', 'resolved');

-- CreateTable
CREATE TABLE "CourtState" (
    "characterId" UUID NOT NULL,
    "meritMilitary" INTEGER NOT NULL DEFAULT 0,
    "meritCivil" INTEGER NOT NULL DEFAULT 0,
    "favorSinceDay" TEXT,
    "lastSettledDay" TEXT,
    "lastEdictDay" TEXT,
    "edictDay" TEXT,
    "edictId" TEXT,
    "edictCount" INTEGER NOT NULL DEFAULT 0,
    "edictDone" BOOLEAN NOT NULL DEFAULT false,
    "tributeDay" TEXT,
    "tributesToday" INTEGER NOT NULL DEFAULT 0,
    "audienceDay" TEXT,
    "killMeritDay" TEXT,
    "killMeritToday" INTEGER NOT NULL DEFAULT 0,
    "status" "CourtStatus" NOT NULL DEFAULT 'loyal',
    "statusSince" TIMESTAMP(3),
    "exilePath" TEXT,
    "redemptionKills" INTEGER NOT NULL DEFAULT 0,
    "bestExamGrade" TEXT,
    "titles" JSONB NOT NULL DEFAULT '[]',
    "rewardsClaimed" JSONB NOT NULL DEFAULT '[]',
    "seasonBuff" JSONB,
    "eunuchWeek" TEXT,
    "eunuchEventId" TEXT,
    "eunuchChoice" TEXT,
    "eunuchOutcome" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourtState_pkey" PRIMARY KEY ("characterId")
);

-- CreateTable
CREATE TABLE "CourtLedger" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "kind" "CourtLedgerKind" NOT NULL,
    "delta" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "refId" TEXT,
    "seasonId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourtLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExamAttempt" (
    "id" UUID NOT NULL,
    "characterId" UUID NOT NULL,
    "serverId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "questionIds" JSONB NOT NULL,
    "orders" JSONB NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '[]',
    "current" INTEGER NOT NULL DEFAULT 0,
    "score" INTEGER NOT NULL DEFAULT 0,
    "deadline" TIMESTAMP(3) NOT NULL,
    "askedAt" TIMESTAMP(3) NOT NULL,
    "totalMs" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "grade" TEXT,
    "title" TEXT,

    CONSTRAINT "ExamAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Impeachment" (
    "id" UUID NOT NULL,
    "serverId" TEXT NOT NULL,
    "accuserId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "periodKey" TEXT NOT NULL,
    "charge" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "costSilver" INTEGER NOT NULL,
    "status" "ImpeachmentStatus" NOT NULL DEFAULT 'open',
    "resolveAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Impeachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImpeachmentVote" (
    "impeachmentId" UUID NOT NULL,
    "voterId" UUID NOT NULL,
    "support" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImpeachmentVote_pkey" PRIMARY KEY ("impeachmentId","voterId")
);

-- CreateTable
CREATE TABLE "BattleTrophy" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "victimId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedIn" UUID,

    CONSTRAINT "BattleTrophy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourtJobRun" (
    "key" TEXT NOT NULL,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "result" JSONB,

    CONSTRAINT "CourtJobRun_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "CourtState_status_idx" ON "CourtState"("status");

-- CreateIndex
CREATE INDEX "CourtLedger_characterId_createdAt_idx" ON "CourtLedger"("characterId", "createdAt");

-- CreateIndex
CREATE INDEX "CourtLedger_kind_reason_createdAt_idx" ON "CourtLedger"("kind", "reason", "createdAt");

-- CreateIndex
CREATE INDEX "ExamAttempt_serverId_periodId_idx" ON "ExamAttempt"("serverId", "periodId");

-- CreateIndex
CREATE UNIQUE INDEX "ExamAttempt_characterId_periodId_key" ON "ExamAttempt"("characterId", "periodId");

-- CreateIndex
CREATE INDEX "Impeachment_status_resolveAt_idx" ON "Impeachment"("status", "resolveAt");

-- CreateIndex
CREATE INDEX "Impeachment_targetId_idx" ON "Impeachment"("targetId");

-- CreateIndex
CREATE UNIQUE INDEX "Impeachment_accuserId_periodKey_key" ON "Impeachment"("accuserId", "periodKey");

-- CreateIndex
CREATE INDEX "BattleTrophy_ownerId_victimId_idx" ON "BattleTrophy"("ownerId", "victimId");

-- AddForeignKey
ALTER TABLE "CourtState" ADD CONSTRAINT "CourtState_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourtLedger" ADD CONSTRAINT "CourtLedger_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamAttempt" ADD CONSTRAINT "ExamAttempt_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Impeachment" ADD CONSTRAINT "Impeachment_accuserId_fkey" FOREIGN KEY ("accuserId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Impeachment" ADD CONSTRAINT "Impeachment_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImpeachmentVote" ADD CONSTRAINT "ImpeachmentVote_impeachmentId_fkey" FOREIGN KEY ("impeachmentId") REFERENCES "Impeachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImpeachmentVote" ADD CONSTRAINT "ImpeachmentVote_voterId_fkey" FOREIGN KEY ("voterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BattleTrophy" ADD CONSTRAINT "BattleTrophy_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BattleTrophy" ADD CONSTRAINT "BattleTrophy_victimId_fkey" FOREIGN KEY ("victimId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
