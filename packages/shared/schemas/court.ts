import { z } from "zod";
import { LocalizedText } from "./data.ts";

/**
 * GAME_SPEC 7 — ranks, the season emperor, favour, the court and the eunuchs (phase 6).
 * Every number lives in ranks.json / emperors.json / court.json; exam questions (with their answers) live in
 * exam_questions.json, which only the server loads (see examData.ts).
 */

export const RANK_LINES = ["military", "civil"] as const;
export const RankLine = z.enum(RANK_LINES);
export type RankLine = z.infer<typeof RankLine>;

/** Exam grades, lowest first (GAME_SPEC 7.1 สอบจอหงวน). The top three of a period also get a title. */
export const EXAM_GRADES = ["xiucai", "juren", "jinshi"] as const;
export const ExamGrade = z.enum(EXAM_GRADES);
export type ExamGrade = z.infer<typeof ExamGrade>;
export const EXAM_TITLES = ["zhuangyuan", "bangyan", "tanhua"] as const;
export const ExamTitle = z.enum(EXAM_TITLES);
export type ExamTitle = z.infer<typeof ExamTitle>;

/**
 * Favour activities (GAME_SPEC 7.2–7.4). Each emperor has a multiplier per activity ("ตัวคูณคะแนนของแต่ละกิจกรรม"):
 * gains are multiplied for positive activities, losses for negative ones. The daily 1% decay is never multiplied.
 */
// TODO(phase 8): battle_win, city_tax, defense_loss and surrender come from sieges and cities; the multipliers are
// configured now but nothing awards them yet.
export const FAVOR_ACTIVITIES = [
  "edict",
  "tribute",
  "rare_gift",
  "boss_kill",
  "battle_win",
  "city_tax",
  "exam",
  "audience",
  "eunuch",
  "impeachment_success",
  "redemption",
  "edict_missed",
  "defense_loss",
  "impeached",
  "failed_impeachment",
  "surrender",
] as const;
export const FavorActivity = z.enum(FAVOR_ACTIVITIES);
export type FavorActivity = z.infer<typeof FavorActivity>;

// ───────────────────────────── ranks.json ─────────────────────────────

const RankRequirement = z
  .object({
    /** Cumulative merit of the character's line (ผลงานรบ / ผลงานปกครอง). Never spent. */
    merit: z.number().int().min(0),
    /** Civil line only: the best exam grade reached (any of the top three titles counts as jinshi). */
    examGrade: ExamGrade.optional(),
  })
  .strict();

export const RankDef = z
  .object({
    /** 9 = lowest … 1 = highest (GAME_SPEC 7.1). */
    rank: z.number().int().min(1).max(9),
    names: z.object({ military: LocalizedText, civil: LocalizedText }),
    /** What the rank opens (shown in the court window; enforced by the systems that use them). */
    unlocks: z.array(
      z.enum(["small_city", "ur_generals", "large_city", "audience", "memorial", "vote", "unique"]),
    ),
    /** Requirements to reach this rank from the one below (null for rank 9: given when joining a school). */
    promotion: z
      .object({
        levelReq: z.number().int().min(1),
        favorReq: z.number().int().min(0),
        feeSilver: z.number().int().min(0),
        military: RankRequirement,
        civil: RankRequirement,
      })
      .strict()
      .nullable(),
    /**
     * Ranks 1–2 are limited per line and server and re-ranked every week (GAME_SPEC 7.1); `promotion` is then the
     * eligibility to take part in the weekly ranking, not a direct promotion.
     */
    limitPerLine: z.number().int().positive().optional(),
  })
  .strict();
export type RankDef = z.infer<typeof RankDef>;

export const RanksFile = z
  .object({
    /** Rank given in the line chosen when joining a school (GAME_SPEC 4.3.2). */
    joinRank: z.number().int().min(1).max(9),
    /** The lowest rank that can be reached with promoteRank; better ranks come only from the weekly ranking. */
    directPromotionUpTo: z.number().int().min(1).max(9),
    ranks: z.array(RankDef).length(9),
  })
  .strict();
export type RanksFile = z.infer<typeof RanksFile>;

// ───────────────────────────── emperors.json ─────────────────────────────

export const EmperorDef = z
  .object({
    id: z.string(),
    name: LocalizedText,
    era: z.string(),
    /** Real reign, for the court window (e.g. "141–87 BC"). */
    reign: LocalizedText,
    capital: z.object({ cityId: z.string(), name: LocalizedText, regionId: z.string() }).strict(),
    likes: z.array(LocalizedText).min(1),
    dislikes: z.array(LocalizedText).min(1),
    /** Activity → multiplier; activities left out count 1. */
    multipliers: z.partialRecord(FavorActivity, z.number().positive().max(5)),
    /** Short audience lines the emperor speaks (flavour). */
    audienceLines: z.array(LocalizedText).min(1),
  })
  .strict();
export type EmperorDef = z.infer<typeof EmperorDef>;

export const SeasonDef = z
  .object({
    id: z.string(),
    number: z.number().int().positive(),
    emperorId: z.string(),
    /** ISO 8601 with offset; the server clock decides which season is current. */
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
  })
  .strict();
export type SeasonDef = z.infer<typeof SeasonDef>;

export const EmperorsFile = z
  .object({
    /** GAME_SPEC 1: one season ≈ 8–12 weeks. */
    seasonWeeks: z.object({ min: z.number().positive(), max: z.number().positive() }).strict(),
    emperors: z.array(EmperorDef).min(1),
    seasons: z.array(SeasonDef).min(1),
  })
  .strict();
export type EmperorsFile = z.infer<typeof EmperorsFile>;

// ───────────────────────────── court.json ─────────────────────────────

const Weekday = z.number().int().min(0).max(6);

export const EdictDef = z
  .object({
    id: z.string(),
    name: LocalizedText,
    desc: LocalizedText,
    monsterId: z.string(),
    count: z.number().int().positive(),
    minLevel: z.number().int().min(1),
    favor: z.number().int().positive(),
    merit: z.number().int().min(0),
    silver: z.number().int().min(0),
  })
  .strict();
export type EdictDef = z.infer<typeof EdictDef>;

export const TributeDef = z
  .object({
    id: z.string(),
    name: LocalizedText,
    silver: z.number().int().min(0),
    itemId: z.string().optional(),
    qty: z.number().int().positive().optional(),
    favor: z.number().int().positive(),
    activity: z.enum(["tribute", "rare_gift"]),
  })
  .strict();
export type TributeDef = z.infer<typeof TributeDef>;

export const FavorRewardDef = z
  .object({
    id: z.string(),
    name: LocalizedText,
    favor: z.number().int().positive(),
    kind: z.enum(["title", "silver", "item", "guard", "marriage"]),
    silver: z.number().int().positive().optional(),
    itemId: z.string().optional(),
    /** Title id granted (court titles: shown in the court window). */
    title: z.string().optional(),
    /** Permanent buff for the rest of the season (marriage). Percent of the stat. */
    buff: z.partialRecord(z.enum(["hp", "atk", "matk", "def"]), z.number().positive().max(0.5)).optional(),
  })
  .strict();
export type FavorRewardDef = z.infer<typeof FavorRewardDef>;

const EunuchOutcome = z
  .object({
    /** Relative weight of this outcome (rolled on the server). */
    weight: z.number().positive(),
    favor: z.number().int(),
    silver: z.number().int().optional(),
    text: LocalizedText,
  })
  .strict();

export const EunuchEventDef = z
  .object({
    id: z.string(),
    kind: z.enum(["rumor", "bribe", "plot"]),
    /** A real eunuch from history (GAME_SPEC 0.7: historical people only). */
    eunuch: LocalizedText,
    text: LocalizedText,
    choices: z
      .array(
        z
          .object({
            id: z.string(),
            label: LocalizedText,
            costSilver: z.number().int().min(0),
            outcomes: z.array(EunuchOutcome).min(1),
          })
          .strict(),
      )
      .min(2),
  })
  .strict();
export type EunuchEventDef = z.infer<typeof EunuchEventDef>;

export const CourtNpcDef = z
  .object({ id: z.string(), name: LocalizedText, role: z.literal("court_envoy"), model: z.string() })
  .strict();

export const CourtFile = z
  .object({
    /** Server days and weeks (decay, edicts, tributes, exams, memorials) use this timezone. */
    timezone: z.string(),
    npcs: z.array(CourtNpcDef).min(1),
    placements: z.array(
      z.object({ zoneId: z.string(), npcId: z.string(), x: z.number(), z: z.number() }).strict(),
    ),
    favor: z
      .object({
        min: z.literal(0),
        max: z.number().int().positive(),
        /** Favour given the first time a daily edict is completed (tutorial lesson 8 unlocks favour). */
        start: z.number().int().positive(),
        /** ลดลงเอง 1%/วัน, applied once per server day. */
        dailyDecayRate: z.number().min(0).max(0.5),
        /** Days of absence settled at most (older days are skipped). */
        maxCatchUpDays: z.number().int().positive(),
        /** ต่ำกว่า 500 → ถูกเนรเทศ. */
        exileBelow: z.number().int().positive(),
        /** ไม่ทำราชโองการติดกันหลายวัน: after `graceDays` missed days in a row, `penalty` per further day. */
        missedEdict: z.object({
          graceDays: z.number().int().positive(),
          penalty: z.number().int().positive(),
        }),
      })
      .strict(),
    /** School → extra favour gain (สำนักขงจื๊อ: โบนัสงานราชสำนัก). */
    schoolFavorBonus: z.record(z.string(), z.number().min(0).max(1)),
    edicts: z.object({ levelReq: z.number().int().min(1), list: z.array(EdictDef).min(1) }).strict(),
    tributes: z.object({ perDay: z.number().int().positive(), list: z.array(TributeDef).min(1) }).strict(),
    merit: z
      .object({
        /** Military merit per kill of a monster no more than levelWindow below the character, capped per day. */
        monsterKill: z.object({
          points: z.number().int().min(0),
          levelWindow: z.number().int().min(0),
          dailyCap: z.number().int().min(0),
        }),
        bosses: z.record(
          z.string(),
          z.object({ merit: z.number().int().min(0), favor: z.number().int().min(0) }),
        ),
        /** Kill merit is kept in memory and written at most this often (and on leave / before court actions). */
        flushSeconds: z.number().int().positive(),
      })
      .strict(),
    audience: z
      .object({ maxRank: z.number().int().min(1).max(9), favor: z.number().int().positive() })
      .strict(),
    rewards: z.array(FavorRewardDef).min(1),
    exile: z
      .object({
        /** Exile destination (หลิงหนาน). null until the nine-region map exists (phase 8). */
        zoneId: z.string().nullable(),
        redemption: z.object({
          kills: z.number().int().positive(),
          levelWindow: z.number().int().min(0),
          favorOnRedeem: z.number().int().positive(),
        }),
      })
      .strict(),
    exam: z
      .object({
        weekday: Weekday,
        hour: z.number().int().min(0).max(23),
        minute: z.number().int().min(0).max(59),
        durationMinutes: z.number().int().positive(),
        levelReq: z.number().int().min(1),
        questions: z.number().int().positive(),
        secondsPerQuestion: z.number().int().positive(),
        /** Network slack added to each question's deadline. */
        graceMs: z.number().int().min(0),
        grades: z.array(z.object({ id: ExamGrade, minScore: z.number().int().min(0) }).strict()).length(3),
        rewards: z.record(
          z.enum([...EXAM_GRADES, ...EXAM_TITLES]),
          z.object({
            merit: z.number().int().min(0),
            favor: z.number().int().min(0),
            silver: z.number().int().min(0),
          }),
        ),
      })
      .strict(),
    memorial: z
      .object({
        /** ยศขั้น 3+ ถวายฎีกาได้ (rank number ≤ maxRank). */
        maxRank: z.number().int().min(1).max(9),
        costSilver: z.number().int().positive(),
        voteHours: z.number().positive(),
        /** Ranks allowed to vote (โหวตของขั้น 2). */
        voterMaxRank: z.number().int().min(1).max(9),
        evidenceMax: z.number().int().min(0),
        weights: z.object({
          evidence: z.number().min(0),
          favor: z.number().min(0),
          vote: z.number().min(0),
          defense: z.number().min(0),
        }),
        success: z.object({ targetFavor: z.number().int().max(0), accuserFavor: z.number().int().min(0) }),
        failure: z.object({ accuserFavor: z.number().int().max(0) }),
        charges: z.array(z.object({ id: z.string(), name: LocalizedText }).strict()).min(1),
      })
      .strict(),
    eunuchEvents: z.array(EunuchEventDef).min(1),
  })
  .strict();
export type CourtFile = z.infer<typeof CourtFile>;

// ───────────────────────────── exam_questions.json (server only) ─────────────────────────────

export const ExamQuestionDef = z
  .object({
    id: z.string(),
    /** Era or topic, for balancing the draw. */
    topic: z.string(),
    question: LocalizedText,
    choices: z.array(LocalizedText).length(4),
    /** Index into `choices`. Never sent to the client. */
    answer: z.number().int().min(0).max(3),
    /** Source note for reviewers (real history only, GAME_SPEC 0.7). */
    source: z.string(),
  })
  .strict();
export type ExamQuestionDef = z.infer<typeof ExamQuestionDef>;
export const ExamQuestionsFile = z.array(ExamQuestionDef).min(1);
