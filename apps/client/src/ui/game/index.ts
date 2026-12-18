import type { Room } from "@colyseus/sdk";
import {
  gameData,
  type NpcMsg,
  type ProgressMsg,
  type QuestsMsg,
  type RateEvent,
  type SkillFx,
  type SkillsMsg,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { CharacterWindow } from "./character.ts";
import { DeathOverlay } from "./death.ts";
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
} from "./logic.ts";
import { MeridiansWindow } from "./meridians.ts";
import { NpcDialog, SchoolChooser } from "./npc.ts";
import {
  autoFillHotbar,
  hotbarKeyIndex,
  progressToasts,
  questToasts,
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
  });
  const meridians = new MeridiansWindow(store, (meridianId) => room.send("openMeridian", { meridianId }));
  const questLog = new QuestLog(store);
  const tracker = new QuestTracker(store, (id) => questLog.show(id));
  const schools = new SchoolChooser(store, (schoolId) => room.send("joinSchool", { schoolId }));
  const npc = new NpcDialog(
    store,
    {
      accept: (questId) => room.send("acceptQuest", { questId }),
      turnIn: (questId) => room.send("turnInQuest", { questId }),
      buy: (npcId, itemId, qty) => room.send("buy", { npcId, itemId, qty }),
      sell: (itemId, qty) => room.send("sell", { itemId, qty }),
      joinSchool: (schoolId) => room.send("joinSchool", { schoolId }),
      advanceTier: () => room.send("advanceTier", {}),
      trySchoolSkill: (schoolId) => room.send("trySchoolSkill", { schoolId }),
      startGraduation: () => room.send("startGraduation", {}),
      requestInventory,
    },
    (offered) => schools.show(offered),
  );

  // Esc closes the most recently opened window first.
  const windows: GameWindow[] = [skills, character, meridians, questLog, npc, schools];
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
  );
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
    tracker.el,
    hud.frame,
    hotbar.el,
    menu,
    toasts.el,
    inventory.el,
    ...windows.map((w) => w.el),
    inventory.tooltip,
    death.el,
  );
  root.append(gui);

  const loc = () => getLocale();
  const unsubs = [
    room.onMessage("me", (m: MeMsg) => {
      hud.setMe(m);
      inventory.setLevel(m.level);
      death.set(m.dead, m.respawnAt);
      store.set("me", m);
    }),
    room.onMessage("inventory", (m: InventoryMsg) => {
      hud.setSilver(m.silver);
      inventory.setInventory(m);
      store.set("inventory", m);
    }),
    room.onMessage("loot", (m: LootMsg) => {
      for (const spec of lootToasts(m, (id) => gameData().itemById.get(id), loc())) toasts.push(spec);
    }),
    room.onMessage("gain", (m: GainMsg) => {
      for (const spec of gainToasts(m, loc())) toasts.push(spec);
    }),
    room.onMessage("error", (m: ErrorMsg) => toasts.error(gameErrorKey(String(m?.code ?? "")))),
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
      else if (!closeTop()) return;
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
    const w = keyWindows[e.key.toLowerCase()];
    if (!w) return;
    if (w === "inventory") toggleInventory();
    else w.toggle();
    e.preventDefault();
  };
  window.addEventListener("keydown", onKey, true);
  const ticker = setInterval(() => hud.tick(Date.now()), 30_000);

  return {
    store,
    get npcOpen() {
      return npc.isOpen ? npc.npcId : null;
    },
    closeNpc() {
      npc.close();
      schools.close();
    },
    error(code: string) {
      toasts.error(gameErrorKey(code));
    },
    dispose() {
      window.removeEventListener("keydown", onKey, true);
      clearInterval(ticker);
      for (const off of unsubs) off();
      toasts.dispose();
      death.dispose();
      hotbar.dispose();
      skills.dispose();
      character.dispose();
      meridians.dispose();
      questLog.dispose();
      tracker.dispose();
      npc.dispose();
      gui.remove();
    },
  };
}
