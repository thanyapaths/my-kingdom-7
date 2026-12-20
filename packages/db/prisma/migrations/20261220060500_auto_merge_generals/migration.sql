-- รวมดาวอัตโนมัติ: duplicate generals merge as soon as they are obtained (on by default, the player can turn it off).
ALTER TABLE "FollowerAccount" ADD COLUMN "autoMergeGenerals" BOOLEAN NOT NULL DEFAULT true;
