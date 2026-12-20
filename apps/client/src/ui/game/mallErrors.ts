// phase 7: kept apart from mall.ts so logic.ts can import it without a cycle.
/** Error codes the game server sends for mall requests; each has a gerr.* text. */
export const PHASE7_MALL_ERRORS = [
  "unknown_product",
  "not_on_sale",
  "bad_quantity",
  "bound_jade_not_accepted",
  "not_enough_jade",
  "not_enough_bound_jade",
  "purchase_limit",
  "bag_slots_max",
  "general_roster_max",
  "idempotency_key_reused",
  "no_monthly",
  "monthly_expired",
  "monthly_claimed",
  "boost_stronger_active",
] as const;
