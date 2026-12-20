-- ช่องขุนพล: historical generals get their own roster, separate from the mercenary barracks.
ALTER TABLE "FollowerAccount" ADD COLUMN "generalCapacity" INTEGER NOT NULL DEFAULT 10;

-- Generals used to share the barracks; give every character at least as many slots as generals it already holds
-- (rounded up to the 5-slot step, at most 60 = followers.json generalRoster.max) so nobody starts over capacity.
UPDATE "FollowerAccount" a
SET "generalCapacity" = LEAST(60, GREATEST(10, CEIL(g.n / 5.0)::int * 5))
FROM (SELECT "characterId", COUNT(*) AS n FROM "General" GROUP BY "characterId") g
WHERE g."characterId" = a."characterId";

-- Tiered pity: pulls since the last SR or better (the "SR every 10 pulls" tier).
ALTER TABLE "GachaPity" ADD COLUMN "pullsSinceSR" INTEGER NOT NULL DEFAULT 0;
