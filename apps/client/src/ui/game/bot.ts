import {
  BotSettings,
  gameData,
  GRADES,
  type BotMsg,
  type Grade,
  type Locale,
  type SkillsMsg,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { formatMultiplier, formatNumber } from "./logic.ts";
import { skillDef, skillName } from "./progression.ts";
import { confirmButton, GameWindow, type UiStore } from "./store.ts";

// ───────────── pure helpers ─────────────

/**
 * Edict-token time left, in whole seconds, for display only. The server owns the clock and drains the tokens;
 * the client merely counts down from the last `storedSeconds` (valid at `asOf`, server time) while active.
 */
export function botSecondsLeft(
  bot: Pick<BotMsg, "active" | "storedSeconds" | "asOf">,
  serverNow: number,
): number {
  const stored = Math.max(0, bot.storedSeconds);
  if (!bot.active) return Math.ceil(stored);
  const drained = Math.max(0, serverNow - bot.asOf) / 1000;
  return Math.max(0, Math.min(Math.ceil(stored), Math.ceil(stored - drained)));
}

/** "3:05:09" style clock for a countdown. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/** Elapsed/stored time as hours + minutes (rounded down) for labels. */
export function durationParts(seconds: number): { key: "time.hm" | "time.m"; vars: Record<string, number> } {
  const totalMin = Math.max(0, Math.floor(seconds / 60));
  const hh = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return hh > 0 ? { key: "time.hm", vars: { h: hh, m } } : { key: "time.m", vars: { m } };
}

/** Active skills the bot may cast: known, usable (not from a resigned school) and not passive. */
export function botSkillChoices(skills: Pick<SkillsMsg, "known"> | null): string[] {
  return (skills?.known ?? [])
    .filter((k) => k.usable && skillDef(k.skillId)?.type === "active")
    .map((k) => k.skillId);
}

/** Monsters that spawn in a zone (spawns.json), weakest first. */
export function zoneMonsterChoices(zoneId: string | undefined): { id: string; level: number }[] {
  const spawns = zoneId ? (gameData().spawns[zoneId] ?? []) : [];
  const ids = [...new Set(spawns.map((s) => s.monsterId))];
  return ids
    .map((id) => ({ id, level: gameData().monsterById.get(id)?.level ?? 0 }))
    .sort((a, b) => a.level - b.level || a.id.localeCompare(b.id));
}

/** Starting values for a character that never saved settings: hotbar skills first, keep blue and better. */
export function defaultBotSettings(skills: Pick<SkillsMsg, "known" | "hotbar"> | null): BotSettings {
  const cfg = gameData().bot;
  const usable = botSkillChoices(skills);
  const fromBar = (skills?.hotbar ?? []).filter((id): id is string => !!id && usable.includes(id));
  const order = [...new Set([...fromBar, ...usable])].slice(0, cfg.maxSkills);
  return {
    huntRadius: Math.min(cfg.huntRadius.max, Math.max(cfg.huntRadius.min, 15)),
    targetMonsterIds: [],
    skillOrder: order,
    useHpPotionBelow: 0.4,
    useMpPotionBelow: 0.3,
    keepGrades: ["blue", "purple", "gold"],
    returnWhenBagFull: true,
  };
}

/** Max potion threshold the protocol accepts (BotSettings: 0–0.9). */
export const MAX_POTION_BELOW = 0.9;

/**
 * Clamp and tidy a settings draft so it always passes `BotSettings` (bot.json limits for radius and skill
 * count, potion thresholds in whole percent within 0–90 %, no duplicates, grades in canonical order).
 */
export function normalizeBotSettings(s: BotSettings): BotSettings {
  const cfg = gameData().bot;
  const pct = (v: number) =>
    Math.min(MAX_POTION_BELOW, Math.max(0, Math.round((Number.isFinite(v) ? v : 0) * 100) / 100));
  const radius = Number.isFinite(s.huntRadius) ? Math.round(s.huntRadius) : cfg.huntRadius.min;
  const ids = (list: readonly string[], max: number) =>
    [...new Set(list.filter((x) => typeof x === "string" && x.length > 0 && x.length <= 64))].slice(0, max);
  return {
    huntRadius: Math.min(cfg.huntRadius.max, Math.max(cfg.huntRadius.min, radius)),
    targetMonsterIds: ids(s.targetMonsterIds, 10),
    skillOrder: ids(s.skillOrder, cfg.maxSkills),
    useHpPotionBelow: pct(s.useHpPotionBelow),
    useMpPotionBelow: pct(s.useMpPotionBelow),
    keepGrades: GRADES.filter((g) => s.keepGrades.includes(g)),
    returnWhenBagFull: !!s.returnWhenBagFull,
  };
}

/** Move an entry up (-1) or down (+1); out-of-range moves return the list unchanged. */
export function moveEntry<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const j = index + delta;
  if (index < 0 || index >= list.length || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[index], out[j]] = [out[j]!, out[index]!];
  return out;
}

export type BuyBlock = "limit" | "full" | "silver" | null;

/** Why buying another block of bot time is not possible right now (the server re-checks everything). */
export function buyBlock(
  bot: Pick<
    BotMsg,
    "purchasesToday" | "maxPurchasesPerDay" | "purchasePriceSilver" | "maxStoredSeconds" | "purchaseSeconds"
  >,
  secondsLeft: number,
  silver: number | null,
): BuyBlock {
  if (bot.purchasesToday >= bot.maxPurchasesPerDay) return "limit";
  if (secondsLeft + bot.purchaseSeconds > bot.maxStoredSeconds) return "full";
  if (silver !== null && silver < bot.purchasePriceSilver) return "silver";
  return null;
}

export function monsterName(id: string, loc: Locale): string {
  return gameData().monsterById.get(id)?.name[loc] ?? id;
}

/** Server time now, as the UI estimates it. */
const serverNow = (store: UiStore) => store.botServerNow();

// ───────────── window ─────────────

export interface BotActions {
  save(settings: BotSettings): void;
  start(): void;
  stop(): void;
  buy(): void;
  upgradeCamp(): void;
  openCamp(): void;
}

/**
 * "Loyal guard" window (B): edict-token time with buy/start/stop, the bot settings form and the training-camp
 * tier. Edits stay in a local draft until saved; a "bot" message replaces the draft only when nothing is edited.
 */
export class BotWindow extends GameWindow {
  private draft: BotSettings | null = null;
  private error = "";
  private readonly unsubs: (() => void)[];
  private leftEl: HTMLElement | null = null;

  constructor(
    private readonly store: UiStore,
    private readonly actions: BotActions,
    private readonly zoneId: string | undefined,
  ) {
    super("bot", "bot.title", "gui-bot");
    this.unsubs = [
      store.subscribe(["bot"], () => {
        if (!this.draft) this.error = "";
        this.render();
      }),
      store.subscribe(["skills", "camp", "inventory"], () => this.render()),
    ];
  }

  /** Settings shown in the form: the unsaved draft, else what the server has, else defaults. */
  current(): BotSettings {
    return this.draft ?? this.store.bot?.settings ?? defaultBotSettings(this.store.skills);
  }

  get dirty() {
    return this.draft !== null;
  }

  private edit(change: (s: BotSettings) => BotSettings, rerender = true) {
    this.draft = change({ ...this.current() });
    this.error = "";
    if (rerender) this.render();
  }

  /** Validated settings ready to send, or null (with an error shown) when they do not pass the schema. */
  private validSettings(): BotSettings | null {
    const parsed = BotSettings.safeParse(normalizeBotSettings(this.current()));
    if (!parsed.success) {
      this.error = t("bot.invalid");
      this.render();
      return null;
    }
    return parsed.data;
  }

  save() {
    const s = this.validSettings();
    if (!s) return;
    this.actions.save(s);
    this.draft = null;
    this.render();
  }

  private start() {
    // Unsaved edits (or never-saved defaults) are saved first; the server handles messages in order.
    if (this.dirty || !this.store.bot?.settings) {
      const s = this.validSettings();
      if (!s) return;
      this.actions.save(s);
      this.draft = null;
    }
    this.actions.start();
  }

  protected override onClose() {
    this.leftEl = null;
  }

  /** Called every second: only the countdown text changes (the form keeps focus and half-typed values). */
  tick() {
    const bot = this.store.bot;
    if (this.leftEl && bot) this.leftEl.textContent = formatClock(botSecondsLeft(bot, serverNow(this.store)));
  }

  protected renderBody(): Node[] {
    const bot = this.store.bot;
    if (!bot) return [h("p", { class: "gui-muted" }, t("skills.loading"))];
    return [this.timeSection(bot), this.settingsSection(bot), this.campSection()];
  }

  private timeSection(bot: BotMsg): HTMLElement {
    const loc = getLocale();
    const left = botSecondsLeft(bot, serverNow(this.store));
    this.leftEl = h("strong", { class: "gui-bot-left", role: "timer" }, formatClock(left));
    const block = buyBlock(bot, left, this.store.silver);
    const capHours = Math.round(bot.maxStoredSeconds / 3600);
    const buyLabel = t("bot.buy", {
      h: formatMultiplier(bot.purchaseSeconds / 3600),
      price: formatNumber(bot.purchasePriceSilver, loc),
    });
    const toggle = bot.active
      ? h(
          "button",
          { type: "button", class: "danger", "data-key": "bot:stop", onclick: () => this.actions.stop() },
          t("bot.stop"),
        )
      : h(
          "button",
          {
            type: "button",
            class: "gui-primary",
            "data-key": "bot:start",
            disabled: left <= 0,
            title: left <= 0 ? t("bot.noTime") : "",
            onclick: () => this.start(),
          },
          t("bot.start"),
        );
    return h(
      "section",
      { class: "gui-bot-time" },
      h("h4", {}, t("bot.tokens")),
      h(
        "div",
        { class: "gui-row" },
        h("span", {}, t("bot.timeLeft")),
        this.leftEl,
        h("span", { class: "gui-muted" }, t("bot.cap", { h: capHours })),
        bot.active ? h("span", { class: "gui-tag done" }, t("bot.running")) : null,
      ),
      h(
        "div",
        { class: "gui-row" },
        h(
          "button",
          {
            type: "button",
            class: "small",
            "data-key": "bot:buy",
            disabled: block !== null,
            title: block ? t(`bot.buyBlock.${block}`) : "",
            onclick: () => this.actions.buy(),
          },
          buyLabel,
        ),
        h(
          "span",
          { class: "gui-muted" },
          t("bot.purchases", { n: bot.purchasesToday, max: bot.maxPurchasesPerDay }),
        ),
        block ? h("span", { class: "gui-req bad" }, t(`bot.buyBlock.${block}`)) : null,
      ),
      h("div", { class: "gui-row" }, toggle),
      h("p", { class: "gui-hint" }, t("bot.gainNote", { pct: Math.round(bot.gainMultiplier * 100) })),
    );
  }

  private settingsSection(bot: BotMsg): HTMLElement {
    const loc = getLocale();
    const cfg = gameData().bot;
    const s = this.current();
    const radiusValue = h("span", { class: "gui-bot-radius" }, t("bot.meters", { n: s.huntRadius }));
    const radius = h("input", {
      type: "range",
      min: cfg.huntRadius.min,
      max: cfg.huntRadius.max,
      step: 1,
      value: s.huntRadius,
      "data-key": "bot:radius",
      "aria-label": t("bot.radius"),
    }) as HTMLInputElement;
    radius.addEventListener("input", () => {
      this.edit((d) => ({ ...d, huntRadius: Number(radius.value) }), false);
      radiusValue.textContent = t("bot.meters", { n: radius.value });
    });

    const monsters = zoneMonsterChoices(this.zoneId);
    const monsterList = monsters.length
      ? h(
          "div",
          { class: "gui-bot-checks" },
          ...monsters.map((m) =>
            this.check(
              `bot:mon:${m.id}`,
              t("bot.monster", { name: monsterName(m.id, loc), level: m.level }),
              s.targetMonsterIds.includes(m.id),
              (on) =>
                this.edit((d) => ({
                  ...d,
                  targetMonsterIds: on
                    ? [...d.targetMonsterIds, m.id]
                    : d.targetMonsterIds.filter((x) => x !== m.id),
                })),
            ),
          ),
        )
      : h("p", { class: "gui-muted" }, t("bot.noMonsters"));
    // Saved targets from another zone stay in the settings but are listed so they are not a surprise.
    const elsewhere = s.targetMonsterIds.filter((id) => !monsters.some((m) => m.id === id));

    const choices = botSkillChoices(this.store.skills);
    const order = s.skillOrder;
    const full = order.length >= cfg.maxSkills;
    const orderList = h(
      "ol",
      { class: "gui-bot-order" },
      ...order.map((id, i) =>
        h(
          "li",
          {},
          h("span", { class: "gui-bot-n" }, `${i + 1}.`),
          h(
            "span",
            { class: choices.includes(id) ? "" : "gui-muted" },
            skillName(id, loc),
            choices.includes(id) ? null : ` (${t("bot.skillUnavailable")})`,
          ),
          this.smallButton(`bot:up:${id}`, "↑", t("bot.moveUp"), i === 0, () =>
            this.edit((d) => ({ ...d, skillOrder: moveEntry(d.skillOrder, i, -1) })),
          ),
          this.smallButton(`bot:down:${id}`, "↓", t("bot.moveDown"), i === order.length - 1, () =>
            this.edit((d) => ({ ...d, skillOrder: moveEntry(d.skillOrder, i, 1) })),
          ),
          this.smallButton(`bot:rm:${id}`, "×", t("bot.remove"), false, () =>
            this.edit((d) => ({ ...d, skillOrder: d.skillOrder.filter((x) => x !== id) })),
          ),
        ),
      ),
    );
    const addable = choices.filter((id) => !order.includes(id));
    const addRow = h(
      "div",
      { class: "gui-row" },
      ...addable.map((id) =>
        h(
          "button",
          {
            type: "button",
            class: "small ghost",
            "data-key": `bot:add:${id}`,
            disabled: full,
            title: full ? t("bot.skillsFull", { n: cfg.maxSkills }) : "",
            onclick: () => this.edit((d) => ({ ...d, skillOrder: [...d.skillOrder, id] })),
          },
          `+ ${skillName(id, loc)}`,
        ),
      ),
    );

    const potion = (key: "useHpPotionBelow" | "useMpPotionBelow", label: string) => {
      const input = h("input", {
        type: "number",
        min: 0,
        max: MAX_POTION_BELOW * 100,
        step: 5,
        value: Math.round(s[key] * 100),
        "data-key": `bot:${key}`,
        "aria-label": label,
      }) as HTMLInputElement;
      input.addEventListener("change", () => {
        const v = Math.min(MAX_POTION_BELOW * 100, Math.max(0, Math.round(Number(input.value) || 0)));
        input.value = String(v);
        this.edit((d) => ({ ...d, [key]: v / 100 }), false);
      });
      return h("label", { class: "gui-bot-potion" }, h("span", {}, label), input, h("span", {}, "%"));
    };

    return h(
      "section",
      { class: "gui-bot-settings" },
      h("h4", {}, t("bot.settings")),
      h("label", { class: "gui-row" }, h("span", {}, t("bot.radius")), radius, radiusValue),
      h("p", { class: "gui-hint" }, t("bot.radiusHint")),
      h("h4", {}, t("bot.targets")),
      h("p", { class: "gui-hint" }, t("bot.targetsHint")),
      monsterList,
      elsewhere.length
        ? h(
            "p",
            { class: "gui-hint" },
            t("bot.elsewhere", { names: elsewhere.map((id) => monsterName(id, loc)).join(", ") }),
          )
        : null,
      h("h4", {}, t("bot.skillOrder", { n: order.length, max: cfg.maxSkills })),
      order.length ? orderList : h("p", { class: "gui-muted" }, t("bot.noSkills")),
      addable.length ? addRow : null,
      h("h4", {}, t("bot.potions")),
      h(
        "div",
        { class: "gui-row" },
        potion("useHpPotionBelow", t("bot.hpBelow")),
        potion("useMpPotionBelow", t("bot.mpBelow")),
      ),
      h("p", { class: "gui-hint" }, t("bot.potionHint")),
      h("h4", {}, t("bot.keep")),
      h(
        "div",
        { class: "gui-bot-checks" },
        ...GRADES.map((g: Grade) =>
          this.check(`bot:keep:${g}`, t(`grade.${g}`), s.keepGrades.includes(g), (on) =>
            this.edit((d) => ({
              ...d,
              keepGrades: on ? [...d.keepGrades, g] : d.keepGrades.filter((x) => x !== g),
            })),
          ),
        ),
      ),
      h("p", { class: "gui-hint" }, t("bot.keepHint")),
      this.check("bot:return", t("bot.returnWhenFull"), s.returnWhenBagFull, (on) =>
        this.edit((d) => ({ ...d, returnWhenBagFull: on })),
      ),
      h(
        "div",
        { class: "gui-row" },
        h(
          "button",
          { type: "button", class: "gui-primary", "data-key": "bot:save", onclick: () => this.save() },
          t("bot.save"),
        ),
        this.dirty
          ? h("span", { class: "gui-muted" }, t("bot.unsaved"))
          : bot.settings
            ? h("span", { class: "gui-muted" }, t("bot.saved"))
            : h("span", { class: "gui-muted" }, t("bot.neverSaved")),
        this.error ? h("span", { class: "gui-req bad", role: "alert" }, this.error) : null,
      ),
    );
  }

  private campSection(): HTMLElement {
    const loc = getLocale();
    const camp = this.store.camp;
    const cfg = gameData().camp;
    if (!camp) return h("section", { class: "gui-bot-camp" }, h("h4", {}, t("camp.title")));
    const maxTier = cfg.tierMultipliers.length;
    const mult = cfg.tierMultipliers[camp.campTier] ?? 1;
    const silver = this.store.silver;
    const cost = camp.nextUpgradeCost;
    return h(
      "section",
      { class: "gui-bot-camp" },
      h("h4", {}, t("camp.title")),
      h(
        "div",
        { class: "gui-row" },
        h("span", {}, t("camp.tier", { n: camp.campTier + 1, max: maxTier })),
        h("span", { class: "gui-muted" }, t("camp.mult", { x: formatMultiplier(mult) })),
        cost === null
          ? h("span", { class: "gui-tag done" }, t("camp.maxTier"))
          : confirmButton(
              {
                class: "small",
                key: "bot:camp-upgrade",
                label: t("camp.upgrade", { cost: formatNumber(cost, loc) }),
                confirmLabel: t("camp.upgradeConfirm"),
                disabled: silver !== null && silver < cost,
              },
              () => this.actions.upgradeCamp(),
            ),
        camp.pending
          ? h(
              "button",
              {
                type: "button",
                class: "small gui-primary",
                "data-key": "bot:camp-open",
                onclick: () => this.actions.openCamp(),
              },
              t("camp.openPending"),
            )
          : null,
      ),
      h("p", { class: "gui-hint" }, t("camp.hint", { h: cfg.capHours })),
    );
  }

  private check(key: string, label: string, checked: boolean, onChange: (on: boolean) => void) {
    const box = h("input", { type: "checkbox", "data-key": key }) as HTMLInputElement;
    box.checked = checked;
    box.addEventListener("change", () => onChange(box.checked));
    return h("label", { class: "check small" }, box, h("span", {}, label));
  }

  private smallButton(key: string, text: string, title: string, disabled: boolean, onclick: () => void) {
    return h(
      "button",
      {
        type: "button",
        class: "small ghost",
        "data-key": key,
        title,
        "aria-label": title,
        disabled,
        onclick,
      },
      text,
    );
  }

  dispose() {
    for (const off of this.unsubs) off();
    this.el.remove();
  }
}

// ───────────── HUD indicator ─────────────

/** Banner while auto mode is on: time left, the reduced EXP/qi note and a stop button. */
export class BotIndicator {
  private readonly left = h("strong", { class: "gui-bot-left", role: "timer" });
  private readonly note = h("span", { class: "gui-bot-note" });
  private readonly label = h("span", { class: "gui-bot-label" });
  private readonly stopBtn: HTMLButtonElement;
  readonly el: HTMLElement;

  constructor(
    private readonly store: UiStore,
    onStop: () => void,
  ) {
    this.stopBtn = h("button", { type: "button", class: "small danger", onclick: onStop });
    this.el = h(
      "div",
      { class: "gui-bot-ind", role: "status", hidden: true },
      h("span", { class: "gui-bot-dot", "aria-hidden": "true" }),
      this.label,
      this.left,
      this.note,
      this.stopBtn,
    );
  }

  render() {
    const bot = this.store.bot;
    this.el.hidden = !bot?.active;
    if (!bot?.active) return;
    this.label.textContent = t("bot.indicator");
    this.note.textContent = t("bot.gainShort", { pct: Math.round(bot.gainMultiplier * 100) });
    this.stopBtn.textContent = t("bot.stop");
    this.tick();
  }

  tick() {
    const bot = this.store.bot;
    if (bot?.active) this.left.textContent = formatClock(botSecondsLeft(bot, serverNow(this.store)));
  }
}
