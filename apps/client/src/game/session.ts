import { Client, type Room } from "@colyseus/sdk";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { gameData, normaliseIntent, stepMovement, type CharacterSummary } from "@mk7/shared";
import type { Api } from "../api.ts";
import { t } from "../i18n.ts";
import { h, mount } from "../ui/dom.ts";
import { mountGameUi } from "../ui/game/index.ts";
import { GameScene } from "./scene.ts";
import { Input } from "./input.ts";
import { EntityWorld, groundAt, type EntityState, type EntityView } from "./entities.ts";
import { FloatingText, hitText, WorldMarkers, type FxEvent } from "./fx.ts";
import { INTERP_DELAY_MS } from "./interp.ts";
import { Predictor } from "./prediction.ts";
import { loadZoneData, type ZoneClientData } from "./zones.ts";

const GAME_URL = import.meta.env.VITE_GAME_URL ?? "ws://localhost:2567";
/** Own player in follow mode (click-to-move / auto-attack) is rendered only slightly in the past. */
const SELF_FOLLOW_DELAY_MS = 50;

interface SceneHooks {
  onExit: () => void;
  onEscape: () => void;
}

/** Shared HUD + render loop for both the online game and the offline scene test. */
function startScene(canvas: HTMLCanvasElement, ui: HTMLElement, title: string, hooks: SceneHooks) {
  canvas.style.display = "block";
  const game = new GameScene(canvas);
  const fps = h("span", { class: "fps" }, "-- fps");
  const notice = h("p", { class: "notice", role: "status" });
  const rotate = h("input", { type: "checkbox" }) as HTMLInputElement;
  rotate.checked = game.cam.rotationEnabled;
  rotate.addEventListener("change", () => {
    game.cam.rotationEnabled = rotate.checked;
    localStorage.setItem("mk7.rotateCamera", String(rotate.checked));
  });
  const hud = h(
    "div",
    { class: "hud" },
    h(
      "div",
      { class: "hud-top" },
      h("strong", {}, title),
      fps,
      h("label", { class: "check small" }, rotate, h("span", {}, t("settings.rotate"))),
      h("button", { type: "button", class: "small", onclick: () => hooks.onExit() }, t("game.leave")),
    ),
    h("p", { class: "controls" }, t("game.controls")),
    notice,
  );
  // The in-game UI (bars, inventory, toasts) mounts here; the world overlay (damage numbers) lives in the HUD.
  const uiRoot = h("div", { class: "game-ui" });
  mount(ui, hud, uiRoot);
  const fx = new FloatingText(hud, game.scene, canvas);
  const markers = new WorldMarkers(game.scene);
  const input = new Input((key) => {
    if (key === "q") game.cam.rotate(-1);
    else if (key === "e") game.cam.rotate(1);
    else if (key === "+" || key === "=") game.cam.zoom(-1);
    else if (key === "-") game.cam.zoom(1);
    else if (key === "escape") hooks.onEscape();
  });
  const onWheel = (e: WheelEvent) => game.cam.zoom(e.deltaY > 0 ? 1 : -1);
  canvas.addEventListener("wheel", onWheel, { passive: true });
  let fpsTimer = 0;
  return {
    game,
    input,
    notice,
    uiRoot,
    fx,
    markers,
    tickHud(dt: number) {
      fpsTimer += dt;
      if (fpsTimer > 0.5) {
        fpsTimer = 0;
        fps.textContent = `${game.fps().toFixed(0)} fps`;
      }
    },
    dispose() {
      input.dispose();
      canvas.removeEventListener("wheel", onWheel);
      fx.dispose();
      markers.dispose();
      game.dispose();
      canvas.style.display = "none";
    },
  };
}
type SceneCtx = ReturnType<typeof startScene>;

/**
 * Left click: a living monster → `onEntity`, otherwise the ground point → `onGround`. Hovering a monster shows a
 * ring and a pointer cursor. Returns a per-frame hover updater and a disposer.
 */
function bindPointer(
  canvas: HTMLCanvasElement,
  s: SceneCtx,
  world: EntityWorld,
  onEntity: (v: EntityView) => void,
  onGround: (x: number, z: number) => void,
) {
  let hover: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const p = s.game.toRenderPixels(e);
    const v = world.pickAt(p.x, p.y, s.game.cam.camera);
    if (v) return onEntity(v);
    const g = groundAt(s.game.scene, s.game.cam.camera, p.x, p.y);
    if (g) onGround(g.x, g.z);
  };
  const onMove = (e: PointerEvent) => (hover = s.game.toRenderPixels(e));
  const onLeave = () => (hover = null);
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  return {
    update() {
      const v = hover ? world.pickAt(hover.x, hover.y, s.game.cam.camera) : null;
      s.markers.setHover(v ? v.anchor.position : null, v?.look.radius);
      canvas.style.cursor = v ? "pointer" : "";
    },
    dispose() {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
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
  if (ev.t === "death") {
    const v = world.get(ev.id);
    s.markers.death(v?.anchor.position.x ?? ev.x, v?.anchor.position.z ?? ev.z, now);
    return;
  }
  const dst = world.get(ev.dst);
  const at = dst ? dst.headPoint() : new Vector3(ev.x, 2, ev.z);
  let cls = ev.miss ? "miss" : ev.dst === world.selfId ? "hurt" : "dmg";
  if (ev.src !== world.selfId && ev.dst !== world.selfId) cls += " other";
  if (ev.crit && !ev.miss) cls += " crit";
  if (!ev.miss) dst?.hit();
  s.fx.spawn(at, hitText(ev), cls, now);
}

interface WorldStateView {
  entities?: Iterable<[string, EntityState]> & { get(id: string): EntityState | undefined };
}

/** Online: join the character's zone on game-server with the access token (GAME_SPEC 2.4). */
export async function startOnline(
  canvas: HTMLCanvasElement,
  ui: HTMLElement,
  api: Api,
  character: CharacterSummary,
  exit: () => void,
) {
  let room: Room | undefined;
  let leaving = false;
  const cleanups: Array<() => void> = [];
  const s = startScene(canvas, ui, character.name, {
    onExit: () => {
      leaving = true;
      void room?.leave();
      for (const c of cleanups.splice(0)) c();
      s.dispose();
      exit();
    },
    onEscape: () => room?.send("stop", {}),
  });
  s.notice.textContent = t("game.connecting");
  let zone: ZoneClientData;
  try {
    zone = await loadZoneData(character.zoneId);
  } catch {
    zone = await loadZoneData("test_plain");
  }
  await s.game.loadZone(zone.def.scene);
  // Warm the shared models while connecting.
  for (const m of ["characters/humanoid.glb", "monsters/boar.glb", "monsters/wolf.glb", "monsters/dummy.glb"])
    void s.game.models.load(m);

  if (!api.token) await api.refresh();
  const client = new Client(GAME_URL.replace(/^ws/, "http"));
  client.auth.token = api.token ?? "";
  try {
    room = await client.joinOrCreate(`zone:${character.zoneId}`, { characterId: character.id });
  } catch (e) {
    s.notice.textContent = `${t("game.disconnected")} (${(e as Error).message})`;
    return;
  }
  if (leaving) return void room.leave();
  const r = room;
  s.notice.textContent = "";
  r.onMessage("kicked", (m: { reason: string }) => (s.notice.textContent = t(`game.kicked.${m.reason}`)));
  r.onLeave(() => {
    if (!leaving && !s.notice.textContent) s.notice.textContent = t("game.disconnected");
  });
  const gameUi = mountGameUi(s.uiRoot, r);
  cleanups.push(() => gameUi.dispose());

  const world = new EntityWorld(s.game.scene, s.game.models, s.game.shadows);
  world.selfId = r.sessionId;
  cleanups.push(() => world.dispose());
  const cfg = gameData().config.movement;
  // Phase 2 has no slows: AGI and gear only make players faster than the base walk speed.
  const predictor = new Predictor(zone.grid, cfg.walkSpeed, [cfg.walkSpeed, cfg.walkSpeed * 2]);
  let haveSelf = false;
  // The server sends the exact movement speed (base × AGI/gear), so prediction does not have to guess it.
  r.onMessage("me", (m: { speed?: number }) => {
    if (typeof m.speed === "number" && m.speed > 0) predictor.speed = m.speed;
  });
  // Debug handle for manual testing in dev builds only.
  if (import.meta.env.DEV)
    (window as unknown as { mk7?: unknown }).mk7 = { room: r, world, predictor, game: s.game };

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

  const pointer = bindPointer(
    canvas,
    s,
    world,
    (v) => r.send("attack", { targetId: v.id }),
    (x, z) => {
      s.markers.click(x, z, performance.now());
      r.send("moveTo", { x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 });
    },
  );
  cleanups.push(() => pointer.dispose());

  let seq = 0;
  let lastSent = { dx: 0, dz: 0 };
  let resendTimer = 0;
  const follow = { x: 0, z: 0, facing: 0 };

  let lastFrame = performance.now();
  s.game.run((dt) => {
    const now = performance.now();
    // The render dt is capped for animation; prediction must use real elapsed time or it falls behind the
    // server whenever the frame rate drops (and then snaps back).
    const realDt = Math.min(0.5, (now - lastFrame) / 1000);
    lastFrame = now;
    const self = world.self;
    const dead = self?.state.dead ?? false;

    // Movement intent: screen-relative WASD → world direction for the current camera rotation.
    const { right, up } = s.input.axes();
    const dir = s.game.cam.screenToWorld(right, up);
    const n = dead ? { dirX: 0, dirZ: 0 } : normaliseIntent(dir.dx, dir.dz);
    const intent = { dx: Math.round(n.dirX * 1000) / 1000, dz: Math.round(n.dirZ * 1000) / 1000 };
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
    world.update(realDt, now);
    while (fxQueue.length && fxQueue[0]!.at <= now) showFx(s, world, fxQueue.shift()!.ev, now);
    pointer.update();
    updateTargetRing(s, world);
    s.markers.update(now, dt);
    if (self) s.game.cam.update(dt, self.anchor.position);
    s.fx.update(now, s.game.cam.camera);
    s.tickHud(dt);
  });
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
    onEscape: () => (goal = null),
  });
  const zone = await loadZoneData("test_plain");
  await s.game.loadZone(zone.def.scene);
  Object.assign(self, zone.spawn);
  const world = new EntityWorld(s.game.scene, s.game.models, s.game.shadows);
  world.selfId = "self";
  cleanups.push(() => world.dispose());
  if (import.meta.env.DEV) (window as unknown as { mk7?: unknown }).mk7 = { world, game: s.game };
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
    [
      "other",
      base({ kind: "player", name: "Wanderer", level: 3, x: -3, z: -4, weapon: "weapons/spear.glb" }),
    ],
  ]);
  for (const st of states.values()) {
    const def = gameData().monsters.find((m) => m.id === st.defId);
    if (def) Object.assign(st, { name: def.name.en, level: def.level });
  }
  world.sync(states, performance.now());
  let goal: { x: number; z: number } | null = null;
  let target: string | null = null;
  let nextSwing = 0;
  let time = 0;

  const pointer = bindPointer(
    canvas,
    s,
    world,
    (v) => {
      target = v.id;
      goal = null;
    },
    (x, z) => {
      goal = { x, z };
      target = null;
      s.markers.click(x, z, performance.now());
    },
  );
  const onKey = (e: KeyboardEvent) => {
    if (e.key.toLowerCase() !== "t") return;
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
    stepMovement(self, dt, speed, zone.grid);
    Object.assign(me, { x: self.x, z: self.z, facing: self.facing, moving: !!(wish.dirX || wish.dirZ) });
    // The boar trots in a circle so walk/run blending and remote interpolation can be eyeballed.
    const boar = states.get("boar")!;
    if (!boar.dead)
      Object.assign(boar, {
        x: 8 + Math.cos(time * 0.6) * 4,
        z: 6 + Math.sin(time * 0.6) * 4,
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
    s.tickHud(dt);
  });
}
