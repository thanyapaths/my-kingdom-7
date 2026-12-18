import { Client, type Room } from "@colyseus/sdk";
import {
  gameData,
  NavGrid,
  NavGridFile,
  normaliseIntent,
  stepMovement,
  type CharacterSummary,
} from "@mk7/shared";
import navgridJson from "@mk7/shared/data/zones/test_plain.navgrid.json";
import metaJson from "@mk7/shared/data/zones/test_plain.meta.json";
import type { Api } from "../api.ts";
import { t } from "../i18n.ts";
import { h, mount } from "../ui/dom.ts";
import { Avatar, GameScene } from "./scene.ts";
import { Input } from "./input.ts";

const GAME_URL = import.meta.env.VITE_GAME_URL ?? "ws://localhost:2567";

interface PlayerView {
  name: string;
  x: number;
  z: number;
  facing: number;
}

/** Shared HUD + render loop for both the online game and the offline scene test. */
function startScene(canvas: HTMLCanvasElement, ui: HTMLElement, title: string, onExit: () => void) {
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
  mount(
    ui,
    h(
      "div",
      { class: "hud" },
      h(
        "div",
        { class: "hud-top" },
        h("strong", {}, title),
        fps,
        h("label", { class: "check small" }, rotate, h("span", {}, t("settings.rotate"))),
        h("button", { type: "button", class: "small", onclick: () => onExit() }, t("game.leave")),
      ),
      h("p", { class: "controls" }, t("game.controls")),
      notice,
    ),
  );
  const input = new Input((key) => {
    if (key === "q") game.cam.rotate(-1);
    else if (key === "e") game.cam.rotate(1);
    else if (key === "+" || key === "=") game.cam.zoom(-1);
    else if (key === "-") game.cam.zoom(1);
    else if (key === "escape") onExit();
  });
  const onWheel = (e: WheelEvent) => game.cam.zoom(e.deltaY > 0 ? 1 : -1);
  canvas.addEventListener("wheel", onWheel, { passive: true });
  let fpsTimer = 0;
  return {
    game,
    input,
    notice,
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
      game.dispose();
      canvas.style.display = "none";
    },
  };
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
  const s = startScene(canvas, ui, character.name, () => {
    leaving = true;
    void room?.leave();
    s.dispose();
    exit();
  });
  s.notice.textContent = t("game.connecting");
  const zone = gameData().maps.find((m) => m.id === character.zoneId);
  await s.game.loadZone(zone?.scene ?? "assets/zones/test_plain.glb");

  if (!api.token) await api.refresh();
  const client = new Client(GAME_URL.replace(/^ws/, "http"));
  client.auth.token = api.token ?? "";
  try {
    room = await client.joinOrCreate(`zone:${character.zoneId}`, { characterId: character.id });
  } catch (e) {
    s.notice.textContent = `${t("game.disconnected")} (${(e as Error).message})`;
    return;
  }
  s.notice.textContent = "";
  room.onMessage("kicked", (m: { reason: string }) => (s.notice.textContent = t(`game.kicked.${m.reason}`)));
  room.onLeave(() => {
    if (!leaving && !s.notice.textContent) s.notice.textContent = t("game.disconnected");
  });

  const avatars = new Map<string, Avatar>();
  let colorSeq = 0;
  let seq = 0;
  let lastSent = { dx: 0, dz: 0 };
  let resendTimer = 0;

  s.game.run((dt) => {
    const players = (room!.state as { players?: Map<string, PlayerView> }).players;
    if (players) {
      for (const [id, p] of players) {
        let a = avatars.get(id);
        if (!a) {
          a = new Avatar(s.game.scene, p.name, colorSeq++, id === room!.sessionId, s.game.shadows);
          a.root.position.set(p.x, 0.65, p.z);
          avatars.set(id, a);
        }
        a.target.set(p.x, 0, p.z);
        a.facing = p.facing;
      }
      for (const [id, a] of avatars)
        if (!players.has(id)) {
          a.dispose();
          avatars.delete(id);
        }
    }
    for (const a of avatars.values()) a.update(dt);

    // Send the movement intent when it changes (and re-send periodically in case a packet was dropped).
    const { right, up } = s.input.axes();
    const dir = s.game.cam.screenToWorld(right, up);
    const n = normaliseIntent(dir.dx, dir.dz);
    const intent = { dx: Math.round(n.dirX * 1000) / 1000, dz: Math.round(n.dirZ * 1000) / 1000 };
    resendTimer += dt;
    if (
      intent.dx !== lastSent.dx ||
      intent.dz !== lastSent.dz ||
      (resendTimer > 0.5 && (intent.dx || intent.dz))
    ) {
      room!.send("move", { ...intent, seq: ++seq });
      lastSent = intent;
      resendTimer = 0;
    }
    const me = avatars.get(room!.sessionId);
    if (me) s.game.cam.update(dt, me.root.position);
    s.tickHud(dt);
  });
}

/**
 * Offline scene test (phase 0): same scene, camera and movement code, simulated locally against the
 * generated navgrid. Used to check rendering and frame rate without running the servers.
 */
export async function startSandbox(canvas: HTMLCanvasElement, ui: HTMLElement, exit: () => void) {
  const s = startScene(canvas, ui, t("game.sandbox"), () => {
    s.dispose();
    exit();
  });
  await s.game.loadZone("assets/zones/test_plain.glb");
  const grid = NavGrid.decode(NavGridFile.parse(navgridJson));
  const spawn = metaJson.spawnPoints[0] ?? { x: 0, z: 0 };
  const self = { x: spawn.x, z: spawn.z, facing: 0, dirX: 0, dirZ: 0 };
  const me = new Avatar(s.game.scene, "Sandbox", 0, true, s.game.shadows);
  // A few idle dummies to judge scale and draw-call cost.
  const dummies = Array.from({ length: 12 }, (_, i) => {
    const a = new Avatar(s.game.scene, `NPC${i + 1}`, i + 1, false, s.game.shadows);
    const ang = (i / 12) * Math.PI * 2;
    a.target.set(Math.cos(ang) * 8, 0, Math.sin(ang) * 8 + 4);
    a.root.position.set(a.target.x, 0.65, a.target.z);
    return a;
  });
  const speed = gameData().config.movement.walkSpeed;
  s.game.run((dt) => {
    const { right, up } = s.input.axes();
    const dir = s.game.cam.screenToWorld(right, up);
    Object.assign(self, normaliseIntent(dir.dx, dir.dz));
    stepMovement(self, dt, speed, grid);
    me.target.set(self.x, 0, self.z);
    me.facing = self.facing;
    me.update(dt);
    for (const d of dummies) d.update(dt);
    s.game.cam.update(dt, me.root.position);
    s.tickHud(dt);
  });
}
