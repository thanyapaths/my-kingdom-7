import { z } from "zod";
import { LocalizedText } from "./data.ts";

// ───────────────────────────── phase 7: Item Mall and top-up (GAME_SPEC 3.2, 3.5, 3.6) ─────────────────────────────

const Id = z.string().min(1).max(64);
const IsoTime = z.iso.datetime();

/** What a mall product does when bought. Applied by the game server inside the purchase transaction. */
export const MallEffect = z.discriminatedUnion("kind", [
  /** Items into the bag (overflow rules as for drops). */
  z.object({ kind: z.literal("item"), itemId: Id, qty: z.number().int().positive() }),
  /** ป้ายราชโองการ: bot seconds, refused when they would pass bot.json maxStoredSeconds. */
  z.object({ kind: z.literal("bot_seconds"), seconds: z.number().int().positive() }),
  /** ตำราเร่งฝึก: offline-camp cap camp.json capHoursWithManual for `days` (extends a running manual). */
  z.object({ kind: z.literal("camp_manual"), days: z.number().int().positive() }),
  /** ขยายค่ายทหาร: followers.json barracks.step per step, up to barracks.max. */
  z.object({ kind: z.literal("barracks_expand"), steps: z.number().int().positive() }),
  /** ช่องขุนพล: extra general roster slots, up to followers.json generalRoster.max. */
  z.object({ kind: z.literal("general_slots"), slots: z.number().int().positive() }),
  /** ช่องกระเป๋า: extra bag slots, up to shop.json maxBagSlotsBonus. */
  z.object({ kind: z.literal("bag_slots"), slots: z.number().int().positive() }),
]);
export type MallEffect = z.infer<typeof MallEffect>;

export const LimitPeriod = z.enum(["day", "week", "lifetime"]);
export type LimitPeriod = z.infer<typeof LimitPeriod>;

export const MallProduct = z.object({
  id: Id,
  category: Id,
  /** Display name; defaults to the item's name for "item" effects. */
  name: LocalizedText.optional(),
  /** Unit price in jade before any discount. */
  priceJade: z.number().int().positive(),
  /** หยกผูกมัด accepted too (GAME_SPEC 3.2: "Item Mall บางหมวด"). */
  boundJade: z.boolean().default(false),
  effect: MallEffect,
  /** Purchase cap per account (all its characters on this server), counted by server day / ISO week. */
  limit: z.object({ max: z.number().int().positive(), period: LimitPeriod }).optional(),
  /** Time-limited products: on sale in [availableFrom, availableUntil). */
  availableFrom: IsoTime.optional(),
  availableUntil: IsoTime.optional(),
  /** Percentage off while the optional window is open (the product window when omitted). */
  discount: z
    .object({ percent: z.number().int().min(1).max(90), from: IsoTime.optional(), until: IsoTime.optional() })
    .optional(),
  /** Listed but not for sale yet (e.g. outfits and mounts until appearance/mount systems exist, phase 9). */
  comingSoon: z.boolean().default(false),
});
export type MallProduct = z.infer<typeof MallProduct>;

export const ShopFile = z.object({
  timezone: z.string().min(1),
  maxQuantityPerPurchase: z.number().int().positive(),
  maxBagSlotsBonus: z.number().int().min(0),
  categories: z.array(z.object({ id: Id, name: LocalizedText })).min(1),
  products: z.array(MallProduct),
});
export type ShopFile = z.infer<typeof ShopFile>;

export const TopupPackage = z.object({
  id: Id,
  /** jade: premium jade now. monthly: เบี้ยหวัดขุนนาง, bound jade claimed once per server day. */
  kind: z.enum(["jade", "monthly"]),
  /** Price in minor units of topup.json currency (satang for THB). */
  amount: z.number().int().positive(),
  jade: z.number().int().min(0),
  monthly: z
    .object({ days: z.number().int().positive(), boundJadePerDay: z.number().int().positive() })
    .optional(),
});
export type TopupPackage = z.infer<typeof TopupPackage>;

export const TopupFile = z.object({
  currency: z.string().length(3),
  timezone: z.string().min(1),
  /** GAME_SPEC 3.1 "ยืนยันอีเมลก่อนเติมเงินได้". TODO(GAME_SPEC 3.1): turn on once the email verification flow exists. */
  requireVerifiedEmail: z.boolean(),
  /** Unpaid orders an account may have open at once (orders older than orderTtlMinutes do not count). */
  maxPendingOrders: z.number().int().positive(),
  orderTtlMinutes: z.number().int().positive(),
  /** โปรเติมครั้งแรก: the first paid order of these kinds per account gets jade × multiplier. */
  firstTopup: z.object({ multiplier: z.number().int().min(1), kinds: z.array(z.enum(["jade", "monthly"])) }),
  packages: z.array(TopupPackage).min(1),
});
export type TopupFile = z.infer<typeof TopupFile>;

// ───────────────────────────── API bodies (api-server) ─────────────────────────────

export const CreatePaymentOrderBody = z.object({ packageId: Id, characterId: z.uuid() });
export type CreatePaymentOrderBody = z.infer<typeof CreatePaymentOrderBody>;
export const PaymentOrderIdParam = z.object({ id: z.uuid() });

export type PaymentOrderStatus = "PENDING" | "PAID" | "FAILED" | "REFUNDED";

export interface PaymentOrderView {
  id: string;
  packageId: string;
  characterId: string;
  amount: number;
  currency: string;
  status: PaymentOrderStatus;
  /** Jade credited (package + first top-up bonus), once paid. */
  jadeGranted: number;
  bonusJade: number;
  /** Provider checkout page / QR payload (the mock provider has none: use the dev "simulate" button). */
  checkoutUrl: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface TopupCatalog {
  currency: string;
  packages: TopupPackage[];
  firstTopupBonusAvailable: boolean;
  firstTopupMultiplier: number;
  /** Payments are configured on this server. */
  enabled: boolean;
  /** Dev only: the mock provider's "simulate payment" endpoint is available. */
  mockPayments: boolean;
}

// ───────────────────────────── game-server messages ─────────────────────────────

export const MallBuyMsg = z.object({
  productId: Id,
  quantity: z.number().int().min(1).max(999),
  /** One per confirmed purchase (client generated). Repeats return the original result and charge nothing. */
  idempotencyKey: z
    .string()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  pay: z.enum(["jade", "bound_jade"]),
});
export type MallBuyMsg = z.infer<typeof MallBuyMsg>;

/** "wallet": premium balances; sent on join and after every jade change (purchase, claim, top-up). */
export interface WalletMsg {
  jade: number;
  boundJade: number;
}

export interface MonthlyPassView {
  /** First and last claimable server day (YYYY-MM-DD, topup.json timezone). */
  startDay: string;
  endDay: string;
  boundJadePerDay: number;
  claimedToday: boolean;
  /** Claimable days left including today (0 = expired). */
  daysLeft: number;
}

/** "mall": state for the Item Mall window (reply to mallOpen, and after purchases / claims). */
export interface MallMsg {
  wallet: WalletMsg;
  /** productId → units bought in the product's current limit period by this account. */
  bought: Record<string, number>;
  monthly: MonthlyPassView | null;
  perks: { campManualUntil: number | null; expBoostUntil: number | null; bagSlotsBonus: number };
  serverDay: string;
  /** Server clock when built (sale windows, countdowns). */
  asOf: number;
}

/** "mallResult": reply to mallBuy (also for a repeated idempotency key: replayed = true). */
export interface MallResultMsg {
  idempotencyKey: string;
  purchaseId: string;
  productId: string;
  quantity: number;
  pay: "jade" | "bound_jade";
  price: number;
  replayed: boolean;
}

/** "topupCredited": a paid order was credited (pushed by the game server after the api-server webhook). */
export interface TopupCreditedMsg {
  orderId: string;
  packageId: string;
  jade: number;
  bonusJade: number;
  monthly: boolean;
}

/** Redis channel the api-server publishes credited orders on; game servers forward them to the character. */
export const WALLET_CHANNEL = "mk7:wallet";
export interface WalletEvent {
  characterId: string;
  kind: "topup" | "refund";
  orderId: string;
  packageId: string;
  jade: number;
  bonusJade: number;
  monthly: boolean;
}
