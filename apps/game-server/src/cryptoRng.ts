import { randomBytes } from "node:crypto";
import type { Rng } from "@mk7/shared";

const BATCH = 4096;
let pool = Buffer.alloc(0);
let offset = 0;

/**
 * Phase 5: equipment — crypto-backed RNG in [0, 1) for enhancement, crafting, refining and option rolls
 * (GAME_SPEC 3.7 "สุ่มทุกอย่างฝั่ง server"). 53 random bits per value, read from a pre-filled crypto buffer.
 */
export const cryptoRng: Rng = () => {
  if (offset + 8 > pool.length) {
    pool = randomBytes(BATCH);
    offset = 0;
  }
  const hi = pool.readUInt32BE(offset) >>> 5; // 27 bits
  const lo = pool.readUInt32BE(offset + 4) >>> 6; // 26 bits
  offset += 8;
  return (hi * 67108864 + lo) / 9007199254740992;
};
