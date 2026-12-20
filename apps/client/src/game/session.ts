import { Client, type Room } from "@colyseus/sdk";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import {
  gameData,
  normaliseIntent,
  stepMovement,
  type CharacterSummary,
  type ZoneChangeMsg,
} from "@mk7/shared";
import type { Api } from "../api.ts";
import { getLocale, t } from "../i18n.ts";
import { h, mount } from "../ui/dom.ts";
import { mountGameUi, type GameUi } from "../ui/game/index.ts";
import { freeBagCells } from "../ui/game/logic.ts";
import {
  AUTO_TICK_MS,
  decideAuto,
  newAutoState,
  type AutoAction,
  type AutoState,
  type AutoView,
} from "./autoplay.ts";
import { GameScene } from "./scene.ts";
import { Input } from "./input.ts";
import {
  CHARACTER_MODELS,
  displayName,
  EntityWorld,
  groundAt,
  type EntityState,
  type EntityView,
} from "./entities.ts";
import { NpcMarkers } from "./npcMarkers.ts";
import { goalPoint, npcQuestMarkers, type NpcMarker, type QuestGoal } from "../ui/game/questNav.ts";
import type { TargetInfo } from "../ui/game/target.ts";
import { applyUiScale, SettingsWindow, SystemMenu } from "../ui/game/system.ts";
import { getSettings, onSettings, type Settings } from "../ui/settings.ts";
import { FloatingText, hitText, isDebuff, skillColor, WorldMarkers, type FxEvent } from "./fx.ts";
import { skillDef, skillName } from "../ui/game/progression.ts";
import { INTERP_DELAY_MS } from "./interp.ts";
import { Predictor } from "./prediction.ts";
import { loadZoneData, type ZoneClientData } from "./zones.ts";
import { Minimap } from "./minimap.ts";
import { PortalMarkers, portalEntered, portalLabel } from "./portals.ts";
import type { ZonePortal } from "./zones.ts";

const GAME_URL = import.meta.env.VITE_GAME_URL ?? "ws://localhost:2567";
/** Own player in follow mode (click-to-move / auto-attack) is rendered only slightly in the past. */
const SELF_FOLLOW_DELAY_MS = 50;

interface SceneHooks {
  onExit: () => void;
  /** Esc with no window open: stop what the character is doing. True when there was something to stop. */
  onEscape: () => boolean;
}

/** Shared HUD + render loop for both the online game and the offline scene test. */
function startScene(canvas: HTMLCanvasElement, ui: HTMLElement, title: string, hooks: SceneHooks) {
  canvas.style.display = "block";
  const game = new GameScene(canvas);
  // Small frame counter in the bottom-right corner (Settings → show fps).
  const fps = h("span", { class: "fps", "aria-hidden": "true" }, "-- fps");
  // Top-left column: the game UI puts the player box (name, level, HP/MP/EXP, money) and buffs here.
  const topSlot = h("div", { class: "hud-left" });
  const notice = h("p", { class: "notice", role: "status" });
  const minimap = new Minimap();
  // Esc menu and settings belong to the scene: they work in the sandbox too and survive zone changes.
  const sceneControls = {
    inkOn: () => game.ink.current > 0,
    setInk: (on: boolean) => game.setInkQuality(on ? 2 : 0),
    leave: () => hooks.onExit(),
  };
  const settingsWin = new SettingsWindow(sceneControls);
  const systemMenu = new SystemMenu(settingsWin, sceneControls);
  const hud = h(
    "div",
    { class: "hud" },
    h("div", { class: "hud-right", "data-title": title }, minimap.el),
    topSlot,
    notice,
    minimap.full,
    fps,
  );
  // The in-game UI (bars, inventory, toasts) mounts here; the world overlay (damage numbers) lives in the HUD.
  const uiRoot = h("div", { class: "game-ui" });
  mount(ui, hud, uiRoot);
  // Above the game UI (tips, dock) so nothing covers the Esc menu or the settings.
  const systemLayer = h("div", { class: "gui gui-system" }, systemMenu.el, settingsWin.el);
  ui.append(systemLayer);
  // Panels below the top HUD start at --hud-top (under the player box + menu) or --hud-right-top (under the
  // settings bar, right column), so a taller or wrapped HUD pushes them down.
  const topBar = hud.querySelector<HTMLElement>(".hud-right")!;
  const syncTop = () => {
    // The panels using these live inside the zoomed UI: convert screen px back to its CSS px.
    const z = getSettings().uiScale;
    const css = document.documentElement.style;
    css.setProperty("--hud-top", `${Math.ceil(topSlot.getBoundingClientRect().bottom / z) + 8}px`);
    css.setProperty("--hud-right-top", `${Math.ceil(topBar.getBoundingClientRect().bottom / z) + 8}px`);
  };
  const topObserver = new ResizeObserver(syncTop);
  topObserver.observe(topBar);
  topObserver.observe(topSlot);
  const fx = new FloatingText(hud, game.scene, canvas);
  const npcMarks = new NpcMarkers(hud, game.scene, canvas);
  const markers = new WorldMarkers(game.scene);
  const applySettings = (st: Settings) => {
    game.cam.rotationEnabled = st.rotateCamera;
    fx.numbers = st.damageNumbers;
    fps.hidden = !st.showFps;
    applyUiScale(st);
    syncTop();
  };
  applySettings(getSettings());
  const offSettings = onSettings(applySettings);
  const input = new Input((key) => {
    if (key === "q") game.cam.rotate(-1);
    else if (key === "e") game.cam.rotate(1);
    else if (key === "+" || key === "=") game.cam.zoom(-1);
    else if (key === "-") game.cam.zoom(1);
    else if (key === "n") minimap.toggleFull();
    else if (key === "escape") {
      // Esc: close the system windows or the big map, else stop / drop the target, else open the menu.
      if (settingsWin.isOpen) settingsWin.close();
      else if (systemMenu.isOpen) systemMenu.close();
      else if (!minimap.closeFull() && !hooks.onEscape()) systemMenu.open();
    }
  });
  const onWheel = (e: WheelEvent) => game.cam.zoom(e.deltaY > 0 ? 1 : -1);
  canvas.addEventListener("wheel", onWheel, { passive: true });
  let fpsTimer = 0;
  let portals: PortalMarkers | null = null;
  return {
    game,
    input,
    notice,
    uiRoot,
    topSlot,
    minimap,
    fx,
    npcMarks,
    markers,
    openSystemMenu: () => systemMenu.toggle(),
    /** Warp gates of the zone just loaded (glowing rings with a label; also shown on the minimap). */
    setPortals(list: readonly ZonePortal[]) {
      portals?.dispose();
      portals = list.length ? new PortalMarkers(game.scene, list) : null;
      minimap.setPortals(list.map((p) => ({ x: p.x, z: p.z, label: portalLabel(p.targetZoneId) })));
    },
    /** Minimap: you, and every other living entity in view, turned to match the camera. */
    tickMinimap(dt: number, world: EntityWorld, quest: ReadonlyMap<string, NpcMarker> = new Map()) {
      portals?.update(dt);
      const me = world.self?.anchor.position ?? null;
      const dots = [...world.views.values()]
        .filter((v) => v !== world.self && v.alive)
        .map((v) => ({
          kind: v.state.kind === "npc" && quest.has(v.state.defId) ? "quest" : v.state.kind,
          x: v.anchor.position.x,
          z: v.anchor.position.z,
        }));
      minimap.update(dt, me, dots, game.cam.camera.alpha);
    },
    tickHud(dt: number) {
      fpsTimer += dt;
      if (fpsTimer > 0.5) {
        fpsTimer = 0;
        fps.textContent = `${game.fps().toFixed(0)} fps`;
      }
    },
    dispose() {
      offSettings();
      settingsWin.dispose();
      systemMenu.dispose();
      systemLayer.remove();
      npcMarks.dispose();
      topObserver.disconnect();
      document.documentElement.style.removeProperty("--hud-top");
      document.documentElement.style.removeProperty("--hud-right-top");
      input.dispose();
      canvas.removeEventListener("wheel", onWheel);
      fx.dispose();
      markers.dispose();
      portals?.dispose();
      game.dispose();
      canvas.style.display = "none";
    },
  };
}
type SceneCtx = ReturnType<typeof startScene>;

interface PointerHandlers {
  onEntity(v: EntityView): void;
  onGround(x: number, z: number): void;
  /** An area skill waiting for a ground click: its radius (null = not placing). */
  placing?: () => { radius: number } | null;
  onPlace?: (x: number, z: number) => void;
  /** Right click while placing. */
  onCancel?: () => void;
}

/**
 * Left click: a living entity of `kinds` → `onEntity`, otherwise the ground point → `onGround`. While an area
 * skill is being placed the click goes to `onPlace` instead and a preview ring follows the cursor. Hovering an
 * entity shows a ring and a pointer cursor. Returns a per-frame hover updater, the hovered entity and a disposer.
 */
function bindPointer(
  canvas: HTMLCanvasElement,
  s: SceneCtx,
  world: EntityWorld,
  handlers: PointerHandlers,
  kinds: string[] = ["monster"],
) {
  let hover: { x: number; y: number } | null = null;
  let hovered: EntityView | null = null;
  const onDown = (e: PointerEvent) => {
    const placing = handlers.placing?.() ?? null;
    if (e.button === 2 && placing) return handlers.onCancel?.();
    if (e.button !== 0) return;
    const p = s.game.toRenderPixels(e);
    if (placing) {
      const g = groundAt(s.game.scene, s.game.cam.camera, p.x, p.y);
      if (g) handlers.onPlace?.(g.x, g.z);
      return;
    }
    const v = world.pickAt(p.x, p.y, s.game.cam.camera, kinds);
    if (v) return handlers.onEntity(v);
    const g = groundAt(s.game.scene, s.game.cam.camera, p.x, p.y);
    if (g) handlers.onGround(g.x, g.z);
  };
  const onMove = (e: PointerEvent) => (hover = s.game.toRenderPixels(e));
  const onLeave = () => (hover = null);
  const onContext = (e: Event) => {
    if (handlers.placing?.()) e.preventDefault();
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("contextmenu", onContext);
  return {
    get hovered() {
      return hovered && hovered.alive ? hovered : null;
    },
    /** Ground point under the cursor (quick-cast of an area skill with its key). */
    groundUnderCursor() {
      return hover ? groundAt(s.game.scene, s.game.cam.camera, hover.x, hover.y) : null;
    },
    update() {
      const placing = handlers.placing?.() ?? null;
      const v = hover ? world.pickAt(hover.x, hover.y, s.game.cam.camera, kinds) : null;
      hovered = v;
      s.markers.setHover(v ? v.anchor.position : null, v?.look.radius);
      const g = placing && hover ? groundAt(s.game.scene, s.game.cam.camera, hover.x, hover.y) : null;
      s.markers.setPlacement(g, placing?.radius);
      canvas.style.cursor = placing ? "crosshair" : v ? "pointer" : "";
    },
    dispose() {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("contextmenu", onContext);
      canvas.style.cursor = "";
    },
  };
}

/** The target ring follows whatever the own entity is attacking. */
function updateTargetRing(s: SceneCtx, world: EntityWorld) {
  const me = world.self;
  const target = me && me.state.targetId ? world.get(me.state.targetId) : undefined;
  s.markers.setTarget(target && target.alive ? target.anchor.position : null, target?.look.radius);
}

function showFx(s: SceneCtx, world: EntityWorld, ev: FxEvent, now: number) {
  switch (ev.t) {
    case "death": {
      const v = world.get(ev.id);
      s.markers.death(v?.anchor.position.x ?? ev.x, v?.anchor.position.z ?? ev.z, now);
      return;
    }
    case "hit": {
      const dst = world.get(ev.dst);
      const at = dst ? dst.headPoint() : new Vector3(ev.x, 2, ev.z);
      let cls = ev.miss ? "miss" : ev.dst === world.selfId ? "hurt" : "dmg";
      if (ev.src !== world.selfId && ev.dst !== world.selfId) cls += " other";
      if (ev.crit && !ev.miss) cls += " crit";
      if (!ev.miss) dst?.hit();
      s.fx.spawn(at, hitText(ev), cls, now);
      return;
    }
    case "skill": {
      const def = skillDef(ev.skillId);
      const src = world.get(ev.src);
      const target = ev.targetId ? world.get(ev.targetId) : undefined;
      // Area and self skills burst where the server says; single-target ones flash on the target.
      const at =
        def?.target === "enemy" && target
          ? target.anchor.position
          : def?.target === "self" || def?.target === "aoe_self"
            ? (src?.anchor.position ?? { x: ev.x, z: ev.z })
            : { x: ev.x, z: ev.z };
      s.markers.skill(at.x, at.z, now, skillColor(def), def?.target === "enemy" ? undefined : def?.radius);
      if (src && ev.src === world.selfId)
        s.fx.spawn(
          src.headPoint().addInPlaceFromFloats(0, 0.9, 0),
          skillName(ev.skillId, getLocale()),
          "skill",
          now,
        );
      if (ev.combo) {
        const combo = gameData().combos.find((c) => c.id === ev.combo);
        const anchor = target ?? src;
        s.fx.spawn(
          anchor ? anchor.headPoint().addInPlaceFromFloats(0, 0.7, 0) : new Vector3(ev.x, 2.6, ev.z),
          t("toast.combo", {
            name: combo?.name[getLocale()] ?? ev.combo,
            x: combo?.finisherMultiplier ?? "",
          }),
          "combo",
          now,
        );
      }
      return;
    }
    case "heal": {
      const v = world.get(ev.id);
      s.fx.spawn(
        v ? v.headPoint() : new Vector3(ev.x, 2, ev.z),
        t("world.heal", { n: Math.round(ev.amount) }),
        "heal",
        now,
      );
      if (v) s.markers.skill(v.anchor.position.x, v.anchor.position.z, now, "#5fd07a", undefined);
      return;
    }
    case "buff": {
      const v = world.get(ev.id);
      // The fx carries no value; players buff themselves and debuff monsters (phase 3 monsters cast nothing).
      const value = (ev as { value?: number }).value;
      const down =
        typeof value === "number"
          ? isDebuff(ev.stat, value)
          : isDebuff(ev.stat, 0) || v?.state.kind === "monster";
      s.fx.spawn(
        v ? v.headPoint().addInPlaceFromFloats(0, 0.3, 0) : new Vector3(ev.x, 2.3, ev.z),
        `${t(`buff.${ev.stat}`)} ${down ? "▼" : "▲"}`,
        down ? "debuff" : "buff",
        now,
      );
      return;
    }
    case "enlightened":
      return; // a UI toast
  }
}

interface WorldStateView {
  entities?: Iterable<[string, EntityState]> & { get(id: string): EntityState | undefined };
}

/**
 * Client-side talk distance: a little inside the server's npcTalkRange (positions differ slightly between the
 * interpolated view and the server). Read loosely so the client still builds if the config key moves.
 */
const TALK_RANGE =
  ((gameData().config as { skills?: { npcTalkRange?: number } }).skills?.npcTalkRange ?? 4) - 0.75;
/** The NPC dialog closes when the player walks this far away. */
const TALK_CLOSE_RANGE = 8;

/** One joined zone room with everything bound to it; disposed on zone change or exit. */
interface ZoneConnection {
  frame(realDt: number, dt: number, now: number): void;
  /** The player took manual control (Esc / movement / click): stops auto mode if it is on. */
  manual(): void;
  /** Esc: drop the target / stop walking / stop auto. True when there was something to stop. */
  escape(): boolean;
  dispose(): void;
}

/** Online: join the character's zone on game-server with the access token (GAME_SPEC 2.4). */
export async function startOnline(
  canvas: HTMLCanvasElement,
  ui: HTMLElement,
  api: Api,
  character: CharacterSummary,
  exit: () => void,
) {
  let conn: ZoneConnection | null = null;
  let leaving = false;
  let room: Room | undefined;
  const s = startScene(canvas, ui, character.name, {
    onExit: () => {
      leaving = true;
      conn?.dispose();
      conn = null;
      s.dispose();
      exit();
    },
    onEscape: () => {
      const busy = conn?.escape() ?? false;
      room?.send("stop", {});
      return busy;
    },
  });
  // Warm the shared models while connecting.
  for (const m of [
    ...CHARACTER_MODELS,
    "monsters/boar.glb",
    "monsters/wolf.glb",
    "monsters/dummy.glb",
    "mounts/horse.glb",
  ])
    void s.game.models.load(m);
  const client = new Client(GAME_URL.replace(/^ws/, "http"));

  /** Load a zone and join its room; on "zoneChange" this runs again for the new zone. */
  const enter = async (zoneId: string) => {
    s.notice.textContent = conn ? t("game.changingZone") : t("game.connecting");
    conn?.dispose();
    conn = null;
    let zone: ZoneClientData;
    try {
      zone = await loadZoneData(zoneId);
    } catch {
      zone = await loadZoneData("test_plain");
    }
    await s.game.loadZone(zone.def.scene);
    if (leaving) return;
    s.minimap.setZone(zone.grid, zone.def.name[getLocale()]);
    s.setPortals(zone.portals);
    if (!api.token) await api.refresh();
    let r: Room;
    try {
      client.auth.token = api.token ?? "";
      r = await client.joinOrCreate(`zone:${zoneId}`, { characterId: character.id });
    } catch (e) {
      // The access token may have expired while playing; refresh once and retry.
      try {
        await api.refresh();
        client.auth.token = api.token ?? "";
        r = await client.joinOrCreate(`zone:${zoneId}`, { characterId: character.id });
      } catch {
        s.notice.textContent = `${t("game.disconnected")} (${(e as Error).message})`;
        return;
      }
    }
    if (leaving) return void r.leave();
    room = r;
    s.notice.textContent = "";
    conn = connectZone(r, zone, zoneId);
  };

  const connectZone = (r: Room, zone: ZoneClientData, zoneId: string): ZoneConnection => {
    const cleanups: Array<() => void> = [];
    let switching = false;
    r.onMessage("kicked", (m: { reason: string }) => (s.notice.textContent = t(`game.kicked.${m.reason}`)));
    r.onLeave(() => {
      if (!leaving && !switching && !s.notice.textContent) s.notice.textContent = t("game.disconnected");
    });
    r.onMessage("zoneChange", (m: ZoneChangeMsg) => {
      if (!m?.zoneId || leaving) return;
      switching = true;
      void enter(m.zoneId);
    });

    const world = new EntityWorld(s.game.scene, s.game.models, s.game.shadows);
    world.selfId = r.sessionId;
    cleanups.push(() => world.dispose());

    // ── skills: targeting and ground placement ──
    let placing: string | null = null;
    const send = (skillId: string, extra: { targetId?: string; x?: number; z?: number } = {}) =>
      r.send("useSkill", { skillId, ...extra });
    const selectedMonster = () => {
      const me = world.self;
      const v = me?.state.targetId ? world.get(me.state.targetId) : undefined;
      return v && v.alive && v.state.kind === "monster" ? v : null;
    };
    const hoveredMonster = () => {
      const v = pointer.hovered;
      return v && v.state.kind === "monster" ? v : null;
    };
    const setPlacing = (id: string | null) => {
      placing = id;
      s.notice.textContent = id ? t("world.placeHint", { name: skillName(id, getLocale()) }) : "";
    };
    const castSkill = (skillId: string): boolean => {
      const def = skillDef(skillId);
      if (!def) return false;
      switch (def.target) {
        case "self":
        case "aoe_self":
          send(skillId);
          return true;
        case "aoe_cone": {
          // The cone faces the target when there is one, otherwise wherever the character faces.
          const v = selectedMonster() ?? hoveredMonster();
          send(skillId, v ? { targetId: v.id } : {});
          return true;
        }
        case "enemy": {
          const v = selectedMonster() ?? hoveredMonster();
          if (!v) {
            gameUi.error("no_target");
            return false;
          }
          send(skillId, { targetId: v.id });
          return true;
        }
        case "aoe_target": {
          // Pressing the key again while placing casts at the cursor.
          if (placing === skillId) {
            const g = pointer.groundUnderCursor();
            setPlacing(null);
            if (!g) return false;
            send(skillId, { x: round2(g.x), z: round2(g.z) });
            return true;
          }
          const v = hoveredMonster();
          if (v) {
            send(skillId, { targetId: v.id });
            return true;
          }
          setPlacing(skillId);
          return false;
        }
      }
    };
    const isInstance = zone.def.kind === "instance";
    // phase 7: the top-up window talks to the api-server for this character.
    const payments = {
      catalog: () => api.topupCatalog(),
      createOrder: (packageId: string) => api.createPaymentOrder(packageId, character.id),
      order: (id: string) => api.paymentOrder(id),
      simulate: (id: string) => api.simulatePayment(id),
    };
    const gameUi = mountGameUi(s.uiRoot, r, {
      castSkill,
      instance: isInstance,
      zoneId,
      payments,
      topBar: s.topSlot,
      playerName: character.name,
      openSystemMenu: s.openSystemMenu,
      goTo: (goal) => walkToGoal(goal),
      clearTarget: () => {
        manualOverride();
        r.send("stop", {});
      },
    });
    cleanups.push(() => gameUi.dispose());
    // Esc cancels a pending ground placement before anything else.
    const onPlaceKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && placing) {
        setPlacing(null);
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", onPlaceKey, true);
    cleanups.push(() => window.removeEventListener("keydown", onPlaceKey, true));
    // Tab: attack the nearest living monster (again: the next nearest), like clicking it.
    const onTabKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      const me = world.self;
      if (!me || me.state.dead) return;
      const next = nextTabTarget(world, me.state.targetId);
      if (!next) return gameUi.error("no_target");
      manualOverride();
      pendingTalk = null;
      pendingTalkNpc = null;
      r.send("attack", { targetId: next.id });
      gameUi.notify("attack");
    };
    window.addEventListener("keydown", onTabKey);
    cleanups.push(() => window.removeEventListener("keydown", onTabKey));

    const cfg = gameData().config.movement;
    // Phase 2 has no slows: AGI and gear only make players faster than the base walk speed.
    // AGI, gear, stance, buffs and a horse (up to +70%) only make players faster than the base walk speed.
    const predictor = new Predictor(zone.grid, cfg.walkSpeed, [cfg.walkSpeed * 0.5, cfg.walkSpeed * 3.5]);
    let haveSelf = false;
    // The server sends the exact movement speed (base × AGI/gear), so prediction does not have to guess it.
    r.onMessage("me", (m: { speed?: number }) => {
      if (typeof m.speed === "number" && m.speed > 0) predictor.speed = m.speed;
    });
    // Debug handle for manual testing in dev builds only.
    if (import.meta.env.DEV)
      (window as unknown as { mk7?: unknown }).mk7 = { room: r, world, predictor, game: s.game, zoneId };

    const onPatch = () => {
      const entities = (r.state as WorldStateView).entities;
      if (!entities) return;
      const now = performance.now();
      world.sync(entities, now);
      const me = entities.get(r.sessionId);
      if (!me) return;
      if (!haveSelf) {
        haveSelf = true;
        predictor.reset(me.x, me.z, me.facing);
      }
      predictor.onServer(now, me.x, me.z, me.ackSeq);
    };
    r.onStateChange(onPatch);
    onPatch();

    // Combat text is shown when the (interpolated, slightly delayed) world catches up with it.
    const fxQueue: Array<{ at: number; ev: FxEvent }> = [];
    r.onMessage("fx", (list: FxEvent[]) => {
      const at = performance.now() + INTERP_DELAY_MS;
      for (const ev of list) fxQueue.push({ at, ev });
    });

    // ── NPCs: click to talk, walking there first when out of range ──
    let pendingTalk: string | null = null;
    const distTo = (v: EntityView) => {
      const me = world.self;
      return me
        ? Math.hypot(me.anchor.position.x - v.anchor.position.x, me.anchor.position.z - v.anchor.position.z)
        : Infinity;
    };
    const talk = (v: EntityView) => {
      pendingTalk = null;
      pendingTalkNpc = null;
      r.send("npcTalk", { npcId: v.state.defId });
    };
    /** Quest NPC we are walking to that was not in view yet (found by its NPC id once it streams in). */
    let pendingTalkNpc: string | null = null;
    /** School masters already greeted this session (the "talk to every master" quest counts each once). */
    const greeted = new Set<string>();
    const npcViewByDef = (npcId: string) =>
      [...world.views.values()].find((v) => v.state.kind === "npc" && v.state.defId === npcId);
    /** Tracker "go": walk to the quest NPC (and talk on arrival) or to the hunting ground. */
    const walkToGoal = (goal: QuestGoal): boolean => {
      const me = world.self;
      if (!me) return false;
      const at = goalPoint(goal, zoneId, zone.npcs, me.anchor.position, greeted);
      if (!at) return false;
      manualOverride();
      pendingTalk = null;
      pendingTalkNpc = null;
      if (at.npcId) {
        const v = npcViewByDef(at.npcId);
        if (v && distTo(v) <= TALK_RANGE) {
          talk(v);
          return true;
        }
        if (v) pendingTalk = v.id;
        else pendingTalkNpc = at.npcId;
      }
      s.markers.click(at.x, at.z, performance.now());
      r.send("moveTo", { x: round2(at.x), z: round2(at.z) });
      return true;
    };
    // ── loyal-guard auto play (GAME_SPEC 3.3): runs only while the server says the bot is active ──
    let auto: AutoState | null = null;
    let autoTimer = 0;
    /** botStop was sent; the loop stays idle until the server confirms the bot is off. */
    let autoStopping = false;
    /**
     * Any manual movement or attack while auto mode is on stops it (botStop) rather than pausing it: the
     * player is playing by hand again, so edict time is not drained and full manual EXP/qi applies.
     */
    const manualOverride = () => {
      if (!gameUi.store.bot?.active || autoStopping) return;
      autoStopping = true;
      auto = null;
      r.send("botStop", {});
      gameUi.toast({ kind: "info", key: "bot.manualStop", vars: {} });
    };
    const runAction = (a: AutoAction) => {
      switch (a.type) {
        case "attack":
          return r.send("attack", { targetId: a.targetId });
        case "moveTo":
          return r.send("moveTo", { x: a.x, z: a.z });
        case "useItem":
          return r.send("useItem", { itemId: a.itemId });
        case "useSkill":
          gameUi.noteCast(a.skillId);
          return r.send(
            "useSkill",
            a.targetId ? { skillId: a.skillId, targetId: a.targetId } : { skillId: a.skillId },
          );
        case "botStop":
          autoStopping = true;
          gameUi.toast({ kind: "info", key: "bot.bagFull", vars: {} });
          return r.send("botStop", {});
      }
    };
    const stepAuto = (dt: number) => {
      const bot = gameUi.store.bot;
      const self = world.self;
      if (!bot?.active) {
        auto = null;
        autoStopping = false;
        return;
      }
      if (autoStopping || !bot.settings || !self) return;
      // The anchor is where the character stood when auto mode started.
      auto ??= newAutoState({ x: self.state.x, z: self.state.z });
      autoTimer += dt * 1000;
      if (autoTimer < AUTO_TICK_MS) return;
      autoTimer = 0;
      const view = autoView(gameUi, world, zone.spawn);
      if (!view) return;
      for (const a of decideAuto(bot.settings, auto, view)) runAction(a);
    };

    const pointer = bindPointer(
      canvas,
      s,
      world,
      {
        onEntity: (v) => {
          manualOverride();
          if (v.state.kind === "npc") {
            pendingTalkNpc = null;
            if (distTo(v) <= TALK_RANGE) return talk(v);
            pendingTalk = v.id;
            r.send("moveTo", { x: round2(v.anchor.position.x), z: round2(v.anchor.position.z) });
            return;
          }
          pendingTalk = null;
          pendingTalkNpc = null;
          r.send("attack", { targetId: v.id });
          gameUi.notify("attack");
        },
        onGround: (x, z) => {
          manualOverride();
          pendingTalk = null;
          pendingTalkNpc = null;
          gameUi.notify("moved");
          s.markers.click(x, z, performance.now());
          r.send("moveTo", { x: round2(x), z: round2(z) });
        },
        placing: () => {
          const def = placing ? skillDef(placing) : undefined;
          return def ? { radius: def.radius ?? 1 } : null;
        },
        onPlace: (x, z) => {
          const id = placing;
          setPlacing(null);
          if (id) send(id, { x: round2(x), z: round2(z) });
        },
        onCancel: () => setPlacing(null),
      },
      ["monster", "npc"],
    );
    cleanups.push(() => pointer.dispose());

    let seq = 0;
    let lastSent = { dx: 0, dz: 0 };
    let resendTimer = 0;
    const follow = { x: 0, z: 0, facing: 0 };
    /** Warp gate the character is standing in (sent once per entry; see portalEntered). */
    let inPortal: string | null = null;

    return {
      frame(realDt, dt, now) {
        const self = world.self;
        const dead = self?.state.dead ?? false;

        // Movement intent: screen-relative WASD → world direction for the current camera rotation.
        const { right, up } = s.input.axes();
        const dir = s.game.cam.screenToWorld(right, up);
        const n = dead ? { dirX: 0, dirZ: 0 } : normaliseIntent(dir.dx, dir.dz);
        const intent = { dx: Math.round(n.dirX * 1000) / 1000, dz: Math.round(n.dirZ * 1000) / 1000 };
        if (intent.dx || intent.dz) {
          pendingTalk = null;
          pendingTalkNpc = null;
          manualOverride();
          gameUi.notify("moved");
        }
        resendTimer += dt;
        if (
          intent.dx !== lastSent.dx ||
          intent.dz !== lastSent.dz ||
          (resendTimer > 0.5 && (intent.dx || intent.dz))
        ) {
          r.send("move", { ...intent, seq: ++seq });
          predictor.onSent(seq, now);
          lastSent = intent;
          resendTimer = 0;
        }

        if (self && haveSelf) {
          predictor.step(realDt, now, intent.dx, intent.dz);
          if (predictor.mode === "predict") {
            self.setPose(predictor.x, predictor.z, predictor.facing, realDt);
          } else if (self.buffer.sample(now - SELF_FOLLOW_DELAY_MS, follow)) {
            self.setPose(follow.x, follow.z, follow.facing, realDt);
            predictor.reset(follow.x, follow.z, follow.facing);
          }
        }
        // Warp gates: walking into one asks the server to move the character (it checks the distance itself).
        // The loyal-guard bot never warps: a gate it wanders through is ignored until the character steps out.
        if (self && haveSelf && !dead && zone.portals.length) {
          const p = portalEntered(zone.portals, self.anchor.position, inPortal);
          inPortal = p.inside;
          if (p.entered && !gameUi.store.bot?.active) r.send("usePortal", { portalId: p.entered.id });
        }
        // A quest NPC that came into view while walking to it: talk on arrival as for a clicked one.
        if (pendingTalkNpc) {
          const v = npcViewByDef(pendingTalkNpc);
          if (v) {
            pendingTalk = v.id;
            pendingTalkNpc = null;
          }
        }
        // Walking to an NPC: talk once in range (and stop there instead of bumping into them).
        if (pendingTalk) {
          const v = world.get(pendingTalk);
          if (!v) pendingTalk = null;
          else if (distTo(v) <= TALK_RANGE) {
            r.send("stop", {});
            if (gameData().npcs.find((n) => n.id === v.state.defId)?.role === "school_master")
              greeted.add(v.state.defId);
            talk(v);
          }
        }
        // Walked away from the NPC: close its dialog.
        const npcOpen = gameUi.npcOpen;
        if (npcOpen) {
          const v = [...world.views.values()].find(
            (x) => x.state.kind === "npc" && x.state.defId === npcOpen,
          );
          if (!v || distTo(v) > TALK_CLOSE_RANGE) gameUi.closeNpc();
        }
        if (!dead) stepAuto(realDt);
        world.update(realDt, now);
        while (fxQueue.length && fxQueue[0]!.at <= now) showFx(s, world, fxQueue.shift()!.ev, now);
        pointer.update();
        updateTargetRing(s, world);
        gameUi.setTarget(targetInfo(world));
        const questMarks = npcQuestMarkers(gameUi.store.quests, gameUi.store.progress?.school ?? null);
        s.npcMarks.update(
          s.game.cam.camera,
          [...world.views.values()].filter((v) => v.state.kind === "npc"),
          questMarks,
        );
        if (self) s.game.cam.update(dt, self.anchor.position);
        s.tickMinimap(realDt, world, questMarks);
      },
      manual: manualOverride,
      escape() {
        const busy =
          !!world.self?.state.targetId || !!pendingTalk || !!pendingTalkNpc || !!gameUi.store.bot?.active;
        pendingTalk = null;
        pendingTalkNpc = null;
        manualOverride();
        return busy;
      },
      dispose() {
        switching = true;
        setPlacing(null);
        s.markers.setPlacement(null);
        s.markers.setTarget(null);
        s.markers.setHover(null);
        for (const c of cleanups.splice(0)) c();
        void r.leave();
        if (room === r) room = undefined;
      },
    };
  };

  let lastFrame = performance.now();
  s.game.run((dt) => {
    const now = performance.now();
    // The render dt is capped for animation; prediction must use real elapsed time or it falls behind the
    // server whenever the frame rate drops (and then snaps back).
    const realDt = Math.min(0.5, (now - lastFrame) / 1000);
    lastFrame = now;
    conn?.frame(realDt, dt, now);
    s.markers.update(now, dt);
    s.fx.update(now, s.game.cam.camera);
    s.tickHud(dt);
  });
  await enter(character.zoneId);
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Tab reaches this far (metres). */
const TAB_RANGE = 25;

/** Target frame data for what the own character is attacking (null when nothing / it died). */
function targetInfo(world: EntityWorld): TargetInfo | null {
  const me = world.self;
  const v = me?.state.targetId ? world.get(me.state.targetId) : undefined;
  if (!v || !v.alive) return null;
  const s = v.state;
  return {
    id: v.id,
    kind: s.kind,
    name: displayName(s.kind, s.defId, s.name),
    level: s.level,
    hp: s.hp,
    maxHp: s.maxHp,
  };
}

/** Nearest living monster in Tab range, skipping the current target so Tab cycles. */
function nextTabTarget(world: EntityWorld, current: string): EntityView | null {
  const me = world.self;
  if (!me) return null;
  const list = [...world.views.values()]
    .filter((v) => v.state.kind === "monster" && v.alive)
    .map((v) => ({
      v,
      d: Math.hypot(v.anchor.position.x - me.anchor.position.x, v.anchor.position.z - me.anchor.position.z),
    }))
    .filter((x) => x.d <= TAB_RANGE)
    .sort((a, b) => a.d - b.d);
  return (list.find((x) => x.v.id !== current) ?? list[0])?.v ?? null;
}

/** Reach used when no weapon is equipped (skills with range 0 use the weapon's reach). */
const UNARMED_RANGE = 2;

/** Snapshot of what the auto-play decision needs, from the latest server messages and the synced world. */
function autoView(ui: GameUi, world: EntityWorld, spawn: { x: number; z: number }): AutoView | null {
  const self = world.self;
  const me = ui.store.me;
  if (!self || !me) return null;
  const inv = ui.store.inventory;
  const weapon = inv?.items.find((i) => i.location === "equip" && i.equipSlot === "weapon");
  const monsters = [];
  for (const v of world.views.values())
    if (v.state.kind === "monster")
      monsters.push({ id: v.id, defId: v.state.defId, x: v.state.x, z: v.state.z, dead: !v.alive });
  return {
    now: performance.now(),
    serverNow: ui.store.clock.now(Date.now()),
    self: {
      x: self.state.x,
      z: self.state.z,
      hp: me.hp,
      maxHp: me.maxHp,
      mp: me.mp,
      maxMp: me.maxMp,
      level: me.level,
      dead: me.dead,
      targetId: self.state.targetId,
    },
    monsters,
    known: ui.store.skills?.known ?? [],
    cooldowns: ui.store.skills?.cooldowns ?? {},
    bag: inv ? { items: inv.items, free: freeBagCells(inv.items, inv.bagSize) } : null,
    attackRange: (weapon && gameData().itemById.get(weapon.itemDefId)?.range) || UNARMED_RANGE,
    spawn,
  };
}

/** Sandbox stand-ins → the monsters a zone really spawns, matched by model (see startSandbox). */
export function sandboxRecast(zoneId: string): Record<string, string> {
  const data = gameData();
  const here = (data.spawns[zoneId] ?? []).map((s) => data.monsterById.get(s.monsterId)).filter((m) => !!m);
  if (zoneId === "changan_outskirts" || zoneId === "test_plain" || !here.length) return {};
  const byModel = (model: string) => here.find((m) => m.model === model)?.id;
  const out: Record<string, string> = {};
  const want: Record<string, string> = {
    wild_boar: "boar",
    grey_wolf: "wolf",
    bandit_scout: "bandit",
    bandit_chief: "bandit_chief",
    training_dummy: "deserter",
  };
  for (const [from, model] of Object.entries(want)) {
    const to = byModel(model);
    if (to) out[from] = to;
  }
  return out;
}

/**
 * Offline scene test: same scene, camera, models and movement code, simulated locally against the generated
 * navgrid. Used to check rendering and frame rate without running the servers. T cycles the weapon in hand.
 */
export async function startSandbox(canvas: HTMLCanvasElement, ui: HTMLElement, exit: () => void) {
  const self = { x: 0, z: 0, facing: 0, dirX: 0, dirZ: 0 };
  const cleanups: Array<() => void> = [];
  const s = startScene(canvas, ui, t("game.sandbox"), {
    onExit: () => {
      for (const c of cleanups.splice(0)) c();
      s.dispose();
      exit();
    },
    onEscape: () => {
      const busy = goal !== null || target !== null;
      goal = null;
      target = null;
      return busy;
    },
  });
  // `?sandbox&zone=changan_outskirts` previews another zone; the test cast stands around its spawn point.
  const zoneParam = new URLSearchParams(location.search).get("zone");
  const zoneId = zoneParam && gameData().maps.some((m) => m.id === zoneParam) ? zoneParam : "test_plain";
  const zone = await loadZoneData(zoneId);
  await s.game.loadZone(zone.def.scene);
  s.minimap.setZone(zone.grid, zone.def.name[getLocale()]);
  s.setPortals(zone.portals);
  Object.assign(self, zone.spawn);
  // `&x=..&z=..` starts somewhere else (e.g. next to a warp gate).
  const startAt = new URLSearchParams(location.search);
  if (startAt.has("x") && startAt.has("z"))
    Object.assign(self, { x: Number(startAt.get("x")), z: Number(startAt.get("z")) });
  /** Sandbox warp: no server, so walking into a gate reloads the sandbox in the gate's zone. */
  let inPortal: string | null = null;
  const world = new EntityWorld(s.game.scene, s.game.models, s.game.shadows);
  world.selfId = "self";
  cleanups.push(() => world.dispose());
  if (import.meta.env.DEV)
    (window as unknown as { mk7?: unknown }).mk7 = {
      world,
      game: s.game,
      markers: s.markers,
      // Play a server fx event locally (checking skill visuals without a server).
      fx: (ev: FxEvent) => showFx(s, world, ev, performance.now()),
    };
  const base = (over: Partial<EntityState>): EntityState => ({
    kind: "monster",
    defId: "",
    name: "",
    level: 1,
    x: 0,
    z: 0,
    facing: 0,
    moving: false,
    hp: 100,
    maxHp: 100,
    dead: false,
    weapon: "",
    action: 0,
    targetId: "",
    ackSeq: 0,
    ...over,
  });
  const weapons = ["", ...new Set(gameData().items.flatMap((i) => (i.model ? [i.model] : [])))];
  let weaponIndex = 1;
  const states = new Map<string, EntityState>([
    ["self", base({ kind: "player", name: "Sandbox", x: self.x, z: self.z, weapon: weapons[1] ?? "" })],
    ["boar", base({ defId: "wild_boar", x: 8, z: 6, hp: 60, maxHp: 60 })],
    ["wolf", base({ defId: "grey_wolf", x: 11, z: 3, hp: 230, maxHp: 230 })],
    ["boar2", base({ defId: "wild_boar", x: 5, z: -3, hp: 60, maxHp: 60 })],
    ["dummy", base({ defId: "training_dummy", x: 5, z: 9, hp: 5000, maxHp: 5000 })],
    ["bandit", base({ defId: "bandit_scout", x: -6, z: 7, hp: 140, maxHp: 140 })],
    ["chief", base({ defId: "bandit_chief", x: -10, z: 9, hp: 1600, maxHp: 1600 })],
    ["npc", base({ kind: "npc", defId: "drill_instructor", x: 3, z: 3 })],
    ["merchant", base({ kind: "npc", defId: "camp_merchant", x: -2, z: 3.5 })],
    ["master", base({ kind: "npc", defId: "master_taoist", x: 0.5, z: 4.5 })],
    [
      "other",
      base({ kind: "player", name: "Wanderer", level: 3, x: -3, z: -4, weapon: "weapons/spear.glb" }),
    ],
    [
      "rider",
      base({
        kind: "player",
        name: "Rider",
        level: 12,
        x: -7,
        z: -2,
        facing: 1.2,
        weapon: "",
        mount: "ferghana",
      }),
    ],
  ]);
  // Field zones preview their own cast in the same spots: each test monster becomes the zone's monster with the
  // same model (the boss stands in for the chief, a deserter for the dummy).
  const recast = sandboxRecast(zoneId);
  for (const [id, st] of states) {
    if (id !== "self") {
      st.x += zone.spawn.x;
      st.z += zone.spawn.z;
    }
    st.defId = recast[st.defId] ?? st.defId;
    const def = gameData().monsters.find((m) => m.id === st.defId);
    if (def) Object.assign(st, { name: def.name.en, level: def.level, hp: def.hp, maxHp: def.hp });
  }
  world.sync(states, performance.now());
  let goal: { x: number; z: number } | null = null;
  let target: string | null = null;
  let nextSwing = 0;
  let time = 0;

  const pointer = bindPointer(canvas, s, world, {
    onEntity: (v) => {
      target = v.id;
      goal = null;
    },
    onGround: (x, z) => {
      goal = { x, z };
      target = null;
      s.markers.click(x, z, performance.now());
    },
  });
  // Sandbox riding: R cycles on foot → camp horse → ferghana; mounts use the items' speed bonus.
  const mounts = ["", ...gameData().items.flatMap((i) => (i.mount ? [i.mount.model] : []))];
  let mountIndex = 0;
  const mountSpeed = (m: string) =>
    1 + (gameData().items.find((i) => i.mount?.model === m)?.mount?.speedPercent ?? 0);
  const onKey = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (k === "r") {
      mountIndex = (mountIndex + 1) % mounts.length;
      states.get("self")!.mount = mounts[mountIndex]!;
      return;
    }
    if (k !== "t") return;
    weaponIndex = (weaponIndex + 1) % weapons.length;
    states.get("self")!.weapon = weapons[weaponIndex]!;
  };
  window.addEventListener("keydown", onKey);
  cleanups.push(() => {
    pointer.dispose();
    window.removeEventListener("keydown", onKey);
  });

  const speed = gameData().config.movement.walkSpeed;
  s.game.run((dt) => {
    const now = performance.now();
    time += dt;
    const { right, up } = s.input.axes();
    const dir = s.game.cam.screenToWorld(right, up);
    let wish = normaliseIntent(dir.dx, dir.dz);
    if (wish.dirX || wish.dirZ) goal = target = null;
    const me = states.get("self")!;
    const chase = target ? states.get(target) : undefined;
    const dest = chase && !chase.dead ? chase : goal;
    if (dest && !(wish.dirX || wish.dirZ)) {
      const dx = dest.x - self.x;
      const dz = dest.z - self.z;
      const dist = Math.hypot(dx, dz);
      const reach = chase ? 2.2 : 0.1;
      if (dist > reach) wish = { dirX: dx / dist, dirZ: dz / dist };
      else if (chase) {
        wish = { dirX: 0, dirZ: 0 };
        self.facing = Math.atan2(dx, dz);
        if (now >= nextSwing) {
          nextSwing = now + 1000;
          me.action++;
          // Like the server: attacking gets you off the horse.
          me.mount = "";
          mountIndex = 0;
          const dmg = 5 + Math.floor(Math.random() * 10);
          const crit = Math.random() < 0.15;
          const miss = !crit && Math.random() < 0.1;
          if (!miss) chase.hp = Math.max(0, chase.hp - (crit ? dmg * 2 : dmg));
          showFx(
            s,
            world,
            { t: "hit", src: "self", dst: target!, dmg: crit ? dmg * 2 : dmg, crit, miss, x: 0, z: 0 },
            now,
          );
          if (chase.hp === 0) {
            chase.dead = true;
            showFx(s, world, { t: "death", id: target!, x: chase.x, z: chase.z }, now);
            const id = target!;
            const def = gameData().monsters.find((m) => m.id === chase.defId);
            setTimeout(() => Object.assign(states.get(id) ?? {}, { dead: false, hp: def?.hp ?? 100 }), 6000);
            target = null;
          }
        }
      } else goal = null;
    }
    Object.assign(self, wish);
    stepMovement(self, dt, speed * mountSpeed(me.mount ?? ""), zone.grid);
    const gate = portalEntered(zone.portals, self, inPortal);
    inPortal = gate.inside;
    if (gate.entered) {
      const q = new URLSearchParams(location.search);
      q.set("zone", gate.entered.targetZoneId);
      q.delete("x");
      q.delete("z");
      location.search = q.toString();
    }
    Object.assign(me, { x: self.x, z: self.z, facing: self.facing, moving: !!(wish.dirX || wish.dirZ) });
    // The boar trots in a circle so walk/run blending and remote interpolation can be eyeballed.
    const boar = states.get("boar")!;
    if (!boar.dead)
      Object.assign(boar, {
        x: zone.spawn.x + 8 + Math.cos(time * 0.6) * 4,
        z: zone.spawn.z + 6 + Math.sin(time * 0.6) * 4,
        facing: Math.atan2(-Math.sin(time * 0.6), Math.cos(time * 0.6)),
        moving: true,
      });
    world.sync(states, now);
    world.self?.setPose(self.x, self.z, self.facing, dt);
    world.update(dt, now);
    pointer.update();
    const tv = target ? world.get(target) : undefined;
    s.markers.setTarget(tv?.alive ? tv.anchor.position : null, tv?.look.radius);
    s.markers.update(now, dt);
    if (world.self) s.game.cam.update(dt, world.self.anchor.position);
    s.fx.update(now, s.game.cam.camera);
    s.tickMinimap(dt, world);
    s.tickHud(dt);
  });
}
