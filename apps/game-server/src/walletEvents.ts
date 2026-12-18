import type { Redis } from "ioredis";
import { WALLET_CHANNEL, type WalletEvent } from "@mk7/shared";
import { z } from "zod";
import { liveRooms } from "./rooms/WorldRoom.ts";

// ── phase 7: top-up notifications (GAME_SPEC 3.6 step 5 "แจ้ง client ผ่าน WebSocket ว่ายอดเข้าแล้ว") ──

const WalletEventSchema = z.object({
  characterId: z.uuid(),
  kind: z.enum(["topup", "refund"]),
  orderId: z.uuid(),
  packageId: z.string().min(1).max(64),
  jade: z.number().int(),
  bonusJade: z.number().int(),
  monthly: z.boolean(),
});

/** Forward a wallet event to the room holding the character (if it is online in this process). */
export async function dispatchWalletEvent(ev: WalletEvent): Promise<boolean> {
  for (const room of liveRooms) if (await room.walletEvent(ev)) return true;
  return false;
}

/** Subscribe to the api-server's wallet channel (a dedicated subscriber connection). */
export async function subscribeWalletEvents(
  sub: Redis,
  log: (msg: string, extra?: Record<string, unknown>) => void = () => {},
): Promise<void> {
  await sub.subscribe(WALLET_CHANNEL);
  sub.on("message", (channel, raw) => {
    if (channel !== WALLET_CHANNEL) return;
    let parsed;
    try {
      parsed = WalletEventSchema.safeParse(JSON.parse(raw));
    } catch {
      parsed = null;
    }
    if (!parsed?.success) return log("dropped malformed wallet event", { sample: raw.slice(0, 200) });
    void dispatchWalletEvent(parsed.data).catch((err) => log("wallet event failed", { err: String(err) }));
  });
}
