-- USR rarity: the premium Heavenly Court banner guarantees a USR at its `pity.usr`-th pull without one.
ALTER TABLE "GachaPity" ADD COLUMN "pullsSinceUSR" INTEGER NOT NULL DEFAULT 0;
