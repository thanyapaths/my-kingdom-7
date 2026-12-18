import ranksJson from "./data/ranks.json" with { type: "json" };
import emperorsJson from "./data/emperors.json" with { type: "json" };
import courtJson from "./data/court.json" with { type: "json" };
import courtItemsJson from "./data/court_items.json" with { type: "json" };
import { CourtFile, EmperorsFile, RanksFile, EXAM_GRADES, EXAM_TITLES } from "./schemas/court.ts";
import { ItemsFile, type ItemDef } from "./schemas/game.ts";
import { validateEmperors } from "./formulas/court.ts";

/**
 * GAME_SPEC 7 (phase 6) data: ranks.json, emperors.json, court.json and court_items.json. Exam questions are not
 * here on purpose: they carry the answers, so only the game server loads them (examData.ts, "@mk7/shared/exam").
 */
export function loadCourtData(raw: { ranks?: unknown; emperors?: unknown; court?: unknown } = {}) {
  return {
    ranks: RanksFile.parse(raw.ranks ?? ranksJson),
    emperors: EmperorsFile.parse(raw.emperors ?? emperorsJson),
    court: CourtFile.parse(raw.court ?? courtJson),
  };
}
export type CourtData = ReturnType<typeof loadCourtData>;

/** Court items (the bestowed weapon) are appended to items.json by loadGameData. */
export function courtItems(): ItemDef[] {
  return ItemsFile.parse(courtItemsJson);
}

/** Cross-file checks, run by loadGameData so a typo fails at server start (GAME_SPEC 11). */
export function validateCourtData(
  c: CourtData,
  ctx: {
    itemIds: Set<string>;
    monsterIds: Set<string>;
    zoneIds: Set<string>;
    npcIds: Set<string>;
    schoolIds: Set<string>;
  },
): string[] {
  const errors: string[] = [];
  const need = (ok: boolean, msg: string) => ok || errors.push(msg);

  // ranks.json: ranks 9..1 once each; promotions everywhere but rank 9; limits only on ranks above direct promotion.
  const ranks = c.ranks.ranks.map((r) => r.rank).sort((a, b) => a - b);
  need(ranks.join() === "1,2,3,4,5,6,7,8,9", "ranks: ranks 1–9 exactly once");
  for (const r of c.ranks.ranks) {
    need((r.rank === 9) === (r.promotion === null), `rank ${r.rank}: only rank 9 has no promotion`);
    need(
      r.rank < c.ranks.directPromotionUpTo === (r.limitPerLine !== undefined),
      `rank ${r.rank}: limitPerLine is for the weekly-ranked ranks only`,
    );
  }
  need(c.ranks.joinRank === 9, "ranks: joinRank must be 9 (the lowest rank)");
  const byRank = [...c.ranks.ranks].sort((a, b) => b.rank - a.rank);
  for (let i = 1; i < byRank.length; i++) {
    const p = byRank[i]!.promotion;
    const q = byRank[i - 1]!.promotion;
    if (!p || !q) continue;
    need(p.levelReq >= q.levelReq, `rank ${byRank[i]!.rank}: level requirement must not drop`);
    need(p.military.merit >= q.military.merit, `rank ${byRank[i]!.rank}: military merit must not drop`);
    need(p.civil.merit >= q.civil.merit, `rank ${byRank[i]!.rank}: civil merit must not drop`);
  }

  // emperors.json
  errors.push(...validateEmperors(c.emperors));

  // court.json
  const k = c.court;
  for (const n of k.npcs) need(!ctx.npcIds.has(n.id), `court npc ${n.id} clashes with another npc`);
  for (const p of k.placements) {
    need(ctx.zoneIds.has(p.zoneId), `court placement: unknown zone ${p.zoneId}`);
    need(
      k.npcs.some((n) => n.id === p.npcId),
      `court placement: unknown npc ${p.npcId}`,
    );
  }
  need(k.favor.start > k.favor.exileBelow, "favor: start must be above the exile threshold");
  need(k.favor.start <= k.favor.max, "favor: start above max");
  for (const s of Object.keys(k.schoolFavorBonus))
    need(ctx.schoolIds.has(s), `schoolFavorBonus: unknown school ${s}`);
  need(new Set(k.edicts.list.map((e) => e.id)).size === k.edicts.list.length, "edicts: duplicate ids");
  for (const e of k.edicts.list)
    need(ctx.monsterIds.has(e.monsterId), `edict ${e.id}: unknown monster ${e.monsterId}`);
  need(
    k.edicts.list.some((e) => e.minLevel <= k.edicts.levelReq),
    "edicts: no edict open at the edict level requirement",
  );
  for (const t of k.tributes.list) {
    if (t.itemId) need(ctx.itemIds.has(t.itemId) && !!t.qty, `tribute ${t.id}: unknown item or missing qty`);
    need(t.silver > 0 || !!t.itemId, `tribute ${t.id}: costs nothing`);
  }
  for (const id of Object.keys(k.merit.bosses)) need(ctx.monsterIds.has(id), `merit: unknown boss ${id}`);
  const rewardFavors = k.rewards.map((r) => r.favor);
  need(
    rewardFavors.every((f, i) => i === 0 || f > rewardFavors[i - 1]!),
    "rewards: tiers must be in increasing favour order",
  );
  for (const r of k.rewards) {
    need(r.favor <= k.favor.max, `reward ${r.id}: above max favour`);
    if (r.kind === "silver") need(!!r.silver, `reward ${r.id}: silver amount`);
    if (r.kind === "item") need(!!r.itemId && ctx.itemIds.has(r.itemId), `reward ${r.id}: unknown item`);
    if (r.kind === "title" || r.kind === "guard" || r.kind === "marriage")
      need(!!r.title, `reward ${r.id}: title`);
    if (r.kind === "marriage") need(!!r.buff, `reward ${r.id}: marriage needs a buff`);
  }
  if (k.exile.zoneId) need(ctx.zoneIds.has(k.exile.zoneId), `exile: unknown zone ${k.exile.zoneId}`);
  need(
    k.exile.redemption.favorOnRedeem > k.favor.exileBelow,
    "exile: redemption must lift favour above exile",
  );
  const scores = k.exam.grades.map((g) => g.minScore);
  need(
    k.exam.grades.map((g) => g.id).join() === EXAM_GRADES.join(),
    "exam: grades must be xiucai, juren, jinshi in that order",
  );
  need(
    scores.every((s, i) => i === 0 || s > scores[i - 1]!) && scores.at(-1)! <= k.exam.questions,
    "exam: grade scores must rise and fit the question count",
  );
  for (const g of [...EXAM_GRADES, ...EXAM_TITLES]) need(!!k.exam.rewards[g], `exam: no reward for ${g}`);
  need(k.exam.durationMinutes * 60 < 7 * 24 * 3600, "exam: the window must be shorter than a week");
  need(
    new Set(k.eunuchEvents.map((e) => e.id)).size === k.eunuchEvents.length,
    "eunuch events: duplicate ids",
  );
  for (const e of k.eunuchEvents)
    need(
      new Set(e.choices.map((x) => x.id)).size === e.choices.length,
      `eunuch event ${e.id}: duplicate choices`,
    );
  return errors;
}
