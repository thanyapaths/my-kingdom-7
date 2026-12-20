import type { Room } from "@colyseus/sdk";
import {
  gameData,
  type BotMsg,
  type CampMsg,
  // phase 6: court
  type CourtEventMsg,
  type CourtMsg,
  type CourtNpcMsg,
  type ExamMsg,
  // phase 5: equipment
  type CraftingMsg,
  type CraftResultMsg,
  type DismantleResultMsg,
  type EnhanceAnnounceMsg,
  type EnhanceResultMsg,
  type RefineResultMsg,
  type FollowerEventMsg,
  type FollowerGrowthMsg,
  type FollowerNpcMsg,
  type FollowersMsg,
  type NpcMsg,
  type ProgressMsg,
  type QuestsMsg,
  type RateEvent,
  type RecruitCampMsg,
  type SkillFx,
  type ShopDoneMsg,
  type SkillsMsg,
  type SummonResultMsg,
  // phase 7
  type MallMsg,
  type MallResultMsg,
  type TopupCreditedMsg,
  type WalletMsg,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { BotIndicator, BotWindow } from "./bot.ts";
import { CampModal } from "./camp.ts";
import { CharacterWindow } from "./character.ts";
import { DeathOverlay } from "./death.ts";
import { ForgeWindow, forgeToasts } from "./forge.ts"; // phase 5: equipment
// ── phase 5: followers ──
import {
  BarracksWindow,
  DrillWindow,
  followerToasts,
  FollowerUiState,
  growthToast,
  RecruitWindow,
  SummonWindow,
} from "./followers.ts";
import { GeneralProfileWindow } from "./generalProfile.ts";
// ── end phase 5: followers ──
import { courtToasts, CourtUiState, CourtWindow } from "./court.ts"; // phase 6: court
// ── phase 7: Item Mall, top-up, wallet ──
import { mallToasts, MallUiState, MallWindow, TopupWindow, WalletChip, type TopupApi } from "./mall.ts";
// ── end phase 7 ──
import { Hotbar } from "./hotbar.ts";
import { Hud } from "./hud.ts";
import { InventoryWindow } from "./inventory.ts";
import {
  gainToasts,
  gameErrorKey,
  lootToasts,
  type ErrorMsg,
  type GainMsg,
  type InventoryMsg,
  type LootMsg,
  type MeMsg,
  type ToastSpec,
} from "./logic.ts";
import { MeridiansWindow } from "./meridians.ts";
import { NpcDialog, SchoolChooser } from "./npc.ts";
import {
  autoFillHotbar,
  hotbarKeyIndex,
  progressToasts,
  questToasts,
  shopDoneToasts,
  skillDef,
  skillName,
  skillToasts,
} from "./progression.ts";
import { QuestLog, QuestTracker } from "./quests.ts";
import { SkillsWindow } from "./skills.ts";
import { confirmButton, UiStore, type GameWindow } from "./store.ts";
import { Toasts } from "./toasts.ts";

/** The part of a Colyseus room the UI needs (lets tests and harnesses pass a fake). */
export interface UiRoom {
  onMessage(type: string, cb: (payload: never) => void): () => void;
  send(type: string, payload?: unknown): void;
}

export interface GameUiOptions {
  /**
   * Cast a hotbar skill. The world layer picks the target (selected/hovered monster, ground point) and sends
   * "useSkill"; it returns false when nothing was sent (e.g. waiting for a ground click). Defaults to sending
   * `useSkill { skillId }` without a target.
   */
  castSkill?: (skillId: string) => boolean;
  /** The current zone is an instance: show a "leave" button that sends "leaveInstance". */
  instance?: boolean;
  /** Current zone id: the loyal-guard window lists this zone's monsters as targets. */
  zoneId?: string;
  /** Phase 7: top-up REST calls for the playing character (no top-up window content without it). */
  payments?: TopupApi;
  /** Top-left HUD slot: when given, the player box (level, HP/MP/EXP) and the menu row below it sit here. */
  topBar?: HTMLElement;
}

export interface GameUi {
  dispose(): void;
  /** NPC whose dialog is open, if any (the world closes it when the player walks away). */
  readonly npcOpen: string | null;
  closeNpc(): void;
  /** Local feedback (e.g. "no target") without a server round-trip. */
  error(code: string): void;
  /** Latest "me" (the world layer reads MP / dead state for targeting). */
  readonly store: UiStore;
  /** Show a toast (auto-play notices from the world layer). */
  toast(spec: ToastSpec): void;
  /** A skill cast sent by the world layer outside the hotbar (auto play): used to sync the server clock. */
  noteCast(skillId: string): void;
}

/**
 * In-game HTML UI: HUD (bars, level, qi, silver, rate events), inventory, skills/hotbar, character, meridians,
 * quests, NPC dialogs, toasts and the death overlay. Mounts into the HUD container; only its own panels take
 * pointer events so the canvas behind stays clickable. The world renderer owns "kicked", "zoneChange" and the
 * visual side of "fx"; the UI only turns enlightenment/combo fx into toasts.
 */
export function mountGameUi(root: HTMLElement, room: Room, options: GameUiOptions = {}): GameUi {
  return mountGameUiOn(root, room as unknown as UiRoom, options);
}

/** How long after a cast/stance switch a changed timestamp is trusted as "caused by us" (clock sync). */
const SYNC_WINDOW_MS = 3000;

export function mountGameUiOn(root: HTMLElement, room: UiRoom, options: GameUiOptions = {}): GameUi {
  const store = new UiStore();
  const toasts = new Toasts();
  const requestInventory = () => room.send("inventory", {});
  const inventory = new InventoryWindow({
    request: requestInventory,
    equip: (itemId) => room.send("equip", { itemId }),
    unequip: (slot) => room.send("unequip", { slot }),
    use: (itemId) => room.send("useItem", { itemId }),
    discard: (itemId) => room.send("discardItem", { itemId }),
    // NPC shop: right-click → Sell while a merchant's dialog is open.
    canSell: () => npc.shopOpen,
    sell: (itemId, qty) => room.send("sell", { itemId, qty }),
    claimOverflow: () => room.send("claimOverflow", {}),
    setDropFilter: (convertGrades) => room.send("setDropFilter", { convertGrades }),
    error: (code) => toasts.error(gameErrorKey(code)),
  });

  // Casts we sent recently, to recognise the cooldown they started (server clock offset).
  const recentCasts = new Map<string, number>();
  let stanceSentAt = 0;
  const cast = (skillId: string) => {
    const sent = options.castSkill ? options.castSkill(skillId) : (room.send("useSkill", { skillId }), true);
    if (sent) recentCasts.set(skillId, Date.now());
  };
  const hotbar = new Hotbar(store, {
    cast,
    setHotbar: (slots) => room.send("setHotbar", { slots }),
    blocked: (code) => toasts.error(gameErrorKey(code)),
  });
  const skills = new SkillsWindow(store, {
    upgrade: (skillId) => room.send("upgradeSkill", { skillId }),
    study: (itemId) => room.send("study", { itemId }),
    pick: (skillId) => hotbar.pick(skillId),
    pickedSkill: () => hotbar.pickingSkill,
    requestInventory,
  });
  hotbar.onPickChange = () => skills.render();
  const character = new CharacterWindow(store, {
    allocate: (points) => room.send("allocateStats", points),
    resetStats: () => room.send("resetStats", {}),
    setStance: (stance) => {
      stanceSentAt = Date.now();
      room.send("setStance", { stance });
    },
    resign: () => room.send("resignSchool", {}),
    choosePath: (slot, pathId) => room.send("choosePath", { slot, pathId }),
    unequip: (slot) => room.send("unequip", { slot }),
    requestInventory,
    toggleMount: () => room.send("toggleMount", {}),
  });
  const camp = new CampModal({
    claim: () => room.send("claimCamp", {}),
    upgrade: () => room.send("upgradeCamp", {}),
  });
  const bot = new BotWindow(
    store,
    {
      save: (settings) => room.send("setBotSettings", { settings }),
      start: () => {
        if (!store.inventory) requestInventory();
        room.send("botStart", {});
      },
      stop: () => room.send("botStop", {}),
      buy: () => room.send("buyBotTime", {}),
      upgradeCamp: () => room.send("upgradeCamp", {}),
      openCamp: () => camp.open(),
    },
    options.zoneId,
  );
  const botIndicator = new BotIndicator(store, () => room.send("botStop", {}));
  const meridians = new MeridiansWindow(store, (meridianId) => room.send("openMeridian", { meridianId }));
  const questLog = new QuestLog(store);
  const tracker = new QuestTracker(store, (id) => questLog.show(id));
  // phase 6: the rank line (military / civil) is chosen with the school.
  const schools = new SchoolChooser(store, (schoolId, line) => room.send("joinSchool", { schoolId, line }));
  // phase 5: equipment — the blacksmith's forge.
  const forge = new ForgeWindow(store, {
    enhance: (itemId, protect, fortune) => room.send("enhance", { itemId, protect, fortune }),
    craft: (recipeId, catalystItemId) =>
      room.send("craft", catalystItemId ? { recipeId, catalystItemId } : { recipeId }),
    refine: (itemId, locks) => room.send("refine", { itemId, locks }),
    dismantle: (itemId) => room.send("dismantle", { itemId }),
    learnProfession: (craftType) => room.send("learnProfession", { craftType }),
    learnRecipe: (recipeId) => room.send("learnRecipe", { recipeId }),
    request: () => {
      requestInventory();
      room.send("crafting", {});
    },
  });
  const npc = new NpcDialog(
    store,
    {
      accept: (questId) => room.send("acceptQuest", { questId }),
      turnIn: (questId) => room.send("turnInQuest", { questId }),
      buy: (npcId, itemId, qty) => room.send("buy", { npcId, itemId, qty }),
      sell: (itemId, qty) => room.send("sell", { itemId, qty }),
      sellMany: (items) => room.send("sellMany", { items }),
      buyback: (itemId) => room.send("buyback", { itemId }),
      joinSchool: (schoolId) => room.send("joinSchool", { schoolId }),
      advanceTier: () => room.send("advanceTier", {}),
      trySchoolSkill: (schoolId) => room.send("trySchoolSkill", { schoolId }),
      startGraduation: () => room.send("startGraduation", {}),
      requestInventory,
      openForge: () => forge.openAt(npc.npcId), // phase 5: equipment
    },
    (offered) => schools.show(offered),
  );

  // ── phase 5: followers ──
  const followerState = new FollowerUiState();
  const generalProfile = new GeneralProfileWindow();
  const followerActions = {
    send: (type: string, payload: unknown) => room.send(type, payload),
    showGeneral: (id: string) => generalProfile.show(id),
  };
  const barracks = new BarracksWindow(followerState, followerActions);
  const recruit = new RecruitWindow(followerState, followerActions);
  const drill = new DrillWindow(followerState, followerActions);
  const summon = new SummonWindow(followerState, followerActions);
  const followerWindows = [barracks, recruit, drill, summon, generalProfile];
  // ── end phase 5: followers ──
  // ── phase 6: court ──
  const courtState = new CourtUiState();
  const courtWin = new CourtWindow(courtState, { send: (type, payload) => room.send(type, payload) });
  // ── end phase 6: court ──
  // ── phase 7: Item Mall, top-up, wallet ──
  const mallState = new MallUiState();
  const topup = new TopupWindow(options.payments ?? null);
  const mall = new MallWindow(mallState, {
    send: (type, payload) => room.send(type, payload),
    openTopup: () => topup.open(),
  });
  const wallet = new WalletChip(mallState, () => mall.toggle());
  // ── end phase 7 ──

  // Esc closes the most recently opened window first.
  const windows: GameWindow[] = [
    skills,
    character,
    meridians,
    questLog,
    bot,
    npc,
    schools,
    forge,
    ...followerWindows,
    courtWin, // phase 6
    mall, // phase 7
    topup, // phase 7
  ];
  const stack: (GameWindow | InventoryWindow)[] = [];
  const track = (w: GameWindow | InventoryWindow, open: boolean) => {
    const i = stack.indexOf(w);
    if (i !== -1) stack.splice(i, 1);
    if (open) stack.push(w);
  };
  for (const w of windows) w.onToggle = track;
  const toggleInventory = () => {
    inventory.toggle();
    track(inventory, inventory.isOpen);
  };

  const hud = new Hud(toggleInventory);
  const death = new DeathOverlay(() => room.send("respawn", {}));
  const menuButton = (key: string, hint: string, w: GameWindow) =>
    h("button", { type: "button", class: "small", title: t(hint), onclick: () => w.toggle() }, t(key));
  const menu = h(
    "nav",
    { class: "gui-menu", "aria-label": t("menu.label") },
    menuButton("menu.skills", "menu.skillsHint", skills),
    menuButton("menu.character", "menu.characterHint", character),
    menuButton("menu.meridians", "menu.meridiansHint", meridians),
    menuButton("menu.quests", "menu.questsHint", questLog),
    menuButton("menu.bot", "menu.botHint", bot),
    menuButton("menu.followers", "menu.followersHint", barracks), // phase 5
    menuButton("menu.summon", "menu.summonHint", summon), // phase 5
    h(
      "button",
      { type: "button", class: "small", title: t("menu.courtHint"), onclick: () => courtWin.show(null) },
      t("menu.court"),
    ), // phase 6
    menuButton("menu.mall", "menu.mallHint", mall), // phase 7
    wallet.el, // phase 7
  );
  const top = options.topBar ? h("div", { class: "gui-top" }, hud.frame) : null;
  if (top) {
    // Top-left box: the bag button joins the menu row, and the whole menu sits inside the player box.
    menu.classList.add("gui-menu-top");
    menu.prepend(hud.bagButton);
    hud.frame.append(menu);
    options.topBar!.append(top);
  }
  const instanceBar = options.instance
    ? h(
        "div",
        { class: "gui-instance" },
        h("span", {}, t("instance.inside")),
        confirmButton(
          {
            class: "small danger",
            key: "leaveInstance",
            label: t("instance.leave"),
            confirmLabel: t("instance.leaveConfirm"),
          },
          () => room.send("leaveInstance", {}),
        ),
      )
    : null;
  const gui = h(
    "div",
    { class: "gui" },
    hud.events,
    instanceBar,
    botIndicator.el,
    tracker.el,
    top ? null : hud.frame,
    hotbar.el,
    top ? null : menu,
    toasts.el,
    inventory.el,
    ...windows.map((w) => w.el),
    inventory.tooltip,
    camp.el,
    death.el,
  );
  root.append(gui);

  const loc = () => getLocale();
  const unsubs = [
    room.onMessage("me", (m: MeMsg) => {
      hud.setMe(m);
      courtState.level = m.level; // phase 6
      inventory.setLevel(m.level);
      inventory.setRiding(m.mount ?? null);
      death.set(m.dead, m.respawnAt);
      store.set("me", m);
    }),
    room.onMessage("inventory", (m: InventoryMsg) => {
      hud.setSilver(m.silver);
      inventory.setInventory(m);
      store.set("inventory", m);
      followerState.inventory = m; // phase 5: bag counts for tokens, souls, tickets
      followerState.changed();
      courtState.inventory = m; // phase 6: tribute items
      courtState.changed();
    }),
    room.onMessage("loot", (m: LootMsg) => {
      for (const spec of lootToasts(m, (id) => gameData().itemById.get(id), loc())) toasts.push(spec);
    }),
    room.onMessage("gain", (m: GainMsg) => {
      for (const spec of gainToasts(m, loc())) toasts.push(spec);
    }),
    room.onMessage("shopDone", (m: ShopDoneMsg) => {
      for (const spec of shopDoneToasts(m, getLocale())) toasts.push(spec);
    }),
    room.onMessage("error", (m: ErrorMsg) => {
      toasts.error(gameErrorKey(String(m?.code ?? "")));
      camp.failed();
    }),
    room.onMessage("rateEvents", (m: RateEvent[]) => hud.setEvents(Array.isArray(m) ? m : [])),
    room.onMessage("skills", (m: SkillsMsg) => {
      const now = Date.now();
      const prev = store.skills;
      for (const [id, at] of recentCasts) {
        if (now - at > SYNC_WINDOW_MS) {
          recentCasts.delete(id);
          continue;
        }
        const readyAt = m.cooldowns?.[id];
        if (readyAt && readyAt !== prev?.cooldowns?.[id]) {
          store.clock.fromCooldown(readyAt, skillDef(id)?.cooldownMs ?? 0, now);
          recentCasts.delete(id);
        }
      }
      if (prev) for (const spec of skillToasts(prev, m, loc())) toasts.push(spec);
      const filled = autoFillHotbar(prev, m);
      if (filled) room.send("setHotbar", { slots: filled });
      store.set("skills", filled ? { ...m, hotbar: filled } : m);
    }),
    room.onMessage("progress", (m: ProgressMsg) => {
      const now = Date.now();
      const prev = store.progress;
      if (stanceSentAt && now - stanceSentAt < SYNC_WINDOW_MS && m.stanceReadyAt !== prev?.stanceReadyAt) {
        store.clock.fromCooldown(m.stanceReadyAt, gameData().stances.switchCooldownMs, now);
        stanceSentAt = 0;
      }
      if (prev) for (const spec of progressToasts(prev, m, loc())) toasts.push(spec);
      store.set("progress", m);
    }),
    room.onMessage("quests", (m: QuestsMsg) => {
      const prev = store.quests;
      if (prev) for (const spec of questToasts(prev, m, loc())) toasts.push(spec);
      store.set("quests", m);
    }),
    room.onMessage("npc", (m: NpcMsg) => npc.show(m)),
    room.onMessage("bot", (m: BotMsg) => {
      if (!m || typeof m.storedSeconds !== "number") return;
      // asOf is server time: a clock sample for the countdown only (a stale asOf must not skew cooldowns).
      store.botClock.add(m.asOf - Date.now());
      const prev = store.bot;
      store.set("bot", m);
      botIndicator.render();
      for (const spec of botToasts(prev, m)) toasts.push(spec);
    }),
    room.onMessage("camp", (m: CampMsg) => {
      if (!m || typeof m.campTier !== "number") return;
      const prev = store.camp;
      store.set("camp", m);
      camp.set(m);
      if (prev?.pending && !m.pending) toasts.push({ kind: "gain", key: "camp.claimed", vars: {} });
      else if (prev && m.campTier > prev.campTier)
        toasts.push({ kind: "level", key: "camp.upgraded", vars: { n: m.campTier + 1 }, rare: true });
    }),
    // ── phase 5: equipment ──
    room.onMessage("crafting", (m: CraftingMsg) => {
      if (m && Array.isArray(m.professions)) store.set("crafting", m);
    }),
    room.onMessage("enhanceResult", (m: EnhanceResultMsg) => {
      for (const spec of forgeToasts({ t: "enhance", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("craftResult", (m: CraftResultMsg) => {
      for (const spec of forgeToasts({ t: "craft", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("refineResult", (m: RefineResultMsg) => {
      for (const spec of forgeToasts({ t: "refine", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("dismantleResult", (m: DismantleResultMsg) => {
      for (const spec of forgeToasts({ t: "dismantle", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("enhanceAnnounce", (m: EnhanceAnnounceMsg) => {
      for (const spec of forgeToasts({ t: "announce", m }, loc())) toasts.push(spec);
    }),
    // ── end phase 5: equipment ──
    // ── phase 5: followers ──
    room.onMessage("followers", (m: FollowersMsg) => {
      if (!m || !Array.isArray(m.mercenaries)) return;
      followerState.roster = m;
      followerState.changed();
    }),
    room.onMessage("recruitCamp", (m: RecruitCampMsg) => {
      if (!m || !Array.isArray(m.applicants)) return;
      followerState.camp = m;
      followerState.changed();
    }),
    room.onMessage("summonResult", (m: SummonResultMsg) => {
      if (!m || !Array.isArray(m.results)) return;
      followerState.lastSummon = m;
      followerState.changed();
      const best = m.results.filter((x) => x.rarity === "SSR" || x.rarity === "UR");
      for (const x of best)
        toasts.push({
          kind: "level",
          key: "fol.toast.summoned",
          vars: {
            rarity: x.rarity,
            name: gameData().followers.generalById.get(x.generalId)?.name[loc()] ?? "",
          },
          rare: true,
        });
    }),
    room.onMessage("followerGrowth", (m: FollowerGrowthMsg) => {
      if (m && typeof m.level === "number") toasts.push(growthToast(m, followerState.roster, loc()));
    }),
    room.onMessage("followerEvent", (m: FollowerEventMsg) => {
      if (m && typeof m.kind === "string") for (const spec of followerToasts(m, loc())) toasts.push(spec);
    }),
    room.onMessage("followerNpc", (m: FollowerNpcMsg) => {
      if (m?.role === "recruiter") recruit.show(m.npcId);
      else if (m?.role === "drill_master") drill.show(m.npcId);
    }),
    // ── end phase 5: followers ──
    // ── phase 6: court ──
    room.onMessage("court", (m: CourtMsg) => {
      if (!m || typeof m.favor !== "number") return;
      courtState.court = m;
      courtState.stamp(m.asOf);
      courtState.changed();
    }),
    room.onMessage("exam", (m: ExamMsg) => {
      if (!m || typeof m.status !== "string") return;
      courtState.exam = m;
      courtState.stamp(m.asOf);
      courtState.changed();
    }),
    room.onMessage("courtEvent", (m: CourtEventMsg) => {
      if (m && typeof m.kind === "string") for (const spec of courtToasts(m, loc())) toasts.push(spec);
    }),
    room.onMessage("courtNpc", (m: CourtNpcMsg) => {
      if (typeof m?.npcId === "string") courtWin.show(m.npcId);
    }),
    // ── end phase 6: court ──
    // ── phase 7: Item Mall, top-up, wallet ──
    room.onMessage("wallet", (m: WalletMsg) => {
      if (!m || typeof m.jade !== "number") return;
      mallState.wallet = m;
      mallState.changed();
    }),
    room.onMessage("mall", (m: MallMsg) => {
      if (!m || !m.wallet) return;
      mallState.mall = m;
      mallState.wallet = m.wallet;
      mallState.changed();
    }),
    room.onMessage("mallResult", (m: MallResultMsg) => {
      if (!m || typeof m.idempotencyKey !== "string") return;
      mall.settled(m.idempotencyKey);
      for (const spec of mallToasts({ t: "result", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("mallFailed", (m: { idempotencyKey?: string }) => {
      if (typeof m?.idempotencyKey === "string") mall.settled(m.idempotencyKey);
    }),
    room.onMessage("monthlyClaimed", (m: { amount: number }) => {
      if (typeof m?.amount === "number")
        for (const spec of mallToasts({ t: "monthly", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("expBoost", (m: { until: number; multiplier: number; resumed?: boolean }) => {
      if (typeof m?.multiplier !== "number" || typeof m.until !== "number") return;
      hud.setExpBoost({ until: m.until, multiplier: m.multiplier });
      if (!m.resumed) for (const spec of mallToasts({ t: "boost", m }, loc())) toasts.push(spec);
    }),
    room.onMessage("topupCredited", (m: TopupCreditedMsg) => {
      if (!m || typeof m.orderId !== "string") return;
      topup.credited(m);
      for (const spec of mallToasts({ t: "credited", m }, loc())) toasts.push(spec);
      if (mall.isOpen) room.send("mallOpen", {});
    }),
    // ── end phase 7 ──
    room.onMessage("fx", (list: SkillFx[]) => {
      if (!Array.isArray(list)) return;
      const selfId = store.me?.id;
      for (const ev of list) {
        if (ev?.t === "enlightened")
          toasts.push({
            kind: "level",
            key: "toast.enlightened",
            vars: { name: skillName(ev.skillId, loc()) },
            rare: true,
          });
        else if (ev?.t === "skill" && ev.combo && ev.src === selfId) {
          const combo = gameData().combos.find((c) => c.id === ev.combo);
          toasts.push({
            kind: "gain",
            key: "toast.combo",
            vars: { name: combo?.name[loc()] ?? ev.combo, x: combo?.finisherMultiplier ?? "" },
            rare: true,
          });
        }
      }
    }),
  ];

  const closeTop = () => {
    if (camp.isOpen) {
      camp.close();
      return true;
    }
    while (stack.length) {
      const top = stack.pop()!;
      if (top.isOpen) {
        top.close();
        return true;
      }
    }
    if (!inventory.isOpen) return false;
    inventory.close();
    return true;
  };
  const keyWindows: Record<string, GameWindow | "inventory"> = {
    i: "inventory",
    k: skills,
    c: character,
    m: meridians,
    l: questLog,
    b: bot,
    f: barracks, // phase 5
    g: summon, // phase 5
    o: courtWin, // phase 6: court (ราชสำนัก)
    j: mall, // phase 7: Item Mall (หยก = jade)
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (typing) {
      // Still let Escape close a window from its own inputs.
      if (!(e.key === "Escape" && gui.contains(target))) return;
    }
    if (e.key === "Escape") {
      // Close a window (or cancel a hotbar pick) instead of reaching the session's Esc handler.
      if (hotbar.pickingSkill) hotbar.pick(null);
      else if (inventory.closeMenu()) {
        // The item right-click menu goes first.
      } else if (!closeTop()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.repeat) return;
    const slot = hotbarKeyIndex(e.key);
    if (slot !== null) {
      hotbar.activate(slot);
      e.preventDefault();
      return;
    }
    if (e.key.toLowerCase() === "r") {
      // ขี่ม้า: get on the fastest horse in the bag, or off.
      room.send("toggleMount", {});
      e.preventDefault();
      return;
    }
    const w = keyWindows[e.key.toLowerCase()];
    if (!w) return;
    if (w === "inventory") toggleInventory();
    else w.toggle();
    e.preventDefault();
  };
  window.addEventListener("keydown", onKey, true);
  const ticker = setInterval(() => hud.tick(Date.now()), 30_000);
  // Edict-token countdown (display only; the server drains the tokens).
  const botTicker = setInterval(() => {
    if (!store.bot?.active) return;
    botIndicator.tick();
    bot.tick();
  }, 1000);

  return {
    store,
    get npcOpen() {
      if (recruit.isOpen && recruit.npcId) return recruit.npcId; // phase 5: followers
      if (drill.isOpen && drill.npcId) return drill.npcId; // phase 5: followers
      if (courtWin.isOpen && courtWin.npcId) return courtWin.npcId; // phase 6: court envoy
      return npc.isOpen ? npc.npcId : forge.isOpen ? forge.npcId : null; // phase 5: the forge counts too
    },
    closeNpc() {
      npc.close();
      schools.close();
      forge.close(); // phase 5: equipment
      recruit.close(); // phase 5
      drill.close(); // phase 5
      if (courtWin.npcId) courtWin.close(); // phase 6: opened at the envoy
    },
    error(code: string) {
      toasts.error(gameErrorKey(code));
    },
    toast(spec: ToastSpec) {
      toasts.push(spec);
    },
    noteCast(skillId: string) {
      recentCasts.set(skillId, Date.now());
    },
    dispose() {
      window.removeEventListener("keydown", onKey, true);
      clearInterval(ticker);
      clearInterval(botTicker);
      for (const off of unsubs) off();
      toasts.dispose();
      death.dispose();
      hotbar.dispose();
      skills.dispose();
      character.dispose();
      meridians.dispose();
      questLog.dispose();
      bot.dispose();
      camp.dispose();
      tracker.dispose();
      npc.dispose();
      forge.dispose(); // phase 5: equipment
      for (const w of followerWindows) w.dispose(); // phase 5
      courtWin.dispose(); // phase 6
      mall.dispose(); // phase 7
      wallet.dispose(); // phase 7
      gui.remove();
      top?.remove();
    },
  };
}

/** Toasts for a bot state change: started, stopped (and why, when the server stopped it). */
export function botToasts(prev: BotMsg | null, next: BotMsg): ToastSpec[] {
  if (!prev) return [];
  if (!prev.active && next.active) return [{ kind: "info", key: "bot.started", vars: {} }];
  if (prev.active && !next.active)
    return [
      next.stoppedReason
        ? { kind: "error", key: `bot.stopped.${next.stoppedReason}`, vars: {} }
        : { kind: "info", key: "bot.stoppedPlain", vars: {} },
    ];
  if (next.storedSeconds > prev.storedSeconds + 1 && next.purchasesToday > prev.purchasesToday)
    return [
      { kind: "gain", key: "bot.bought", vars: { n: next.purchasesToday, max: next.maxPurchasesPerDay } },
    ];
  return [];
}
