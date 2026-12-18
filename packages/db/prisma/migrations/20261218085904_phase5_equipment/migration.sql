-- CreateTable
CREATE TABLE "CraftingSkill" (
    "characterId" UUID NOT NULL,
    "craftType" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "exp" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CraftingSkill_pkey" PRIMARY KEY ("characterId","craftType")
);

-- CreateTable
CREATE TABLE "KnownRecipe" (
    "characterId" UUID NOT NULL,
    "recipeId" TEXT NOT NULL,
    "learnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnownRecipe_pkey" PRIMARY KEY ("characterId","recipeId")
);

-- AddForeignKey
ALTER TABLE "CraftingSkill" ADD CONSTRAINT "CraftingSkill_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnownRecipe" ADD CONSTRAINT "KnownRecipe_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;
