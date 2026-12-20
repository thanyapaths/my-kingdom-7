import type { Scene } from "@babylonjs/core/scene.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Node } from "@babylonjs/core/node.js";
import { gameData, mercenaryName } from "@mk7/shared";
import { getLocale } from "../i18n.ts";
import { INTERP_DELAY_MS, lerpAngle, SnapshotBuffer } from "./interp.ts";
import type { ModelInstance, ModelLibrary } from "./models.ts";
import { OVERLAY_GROUP } from "./inkStyle.ts";

/** Client view of the server's shared `Entity` schema (apps/game-server/src/state.ts). */
export interface EntityState {
  kind: string;
  defId: string;
  name: string;
  level: number;
  x: number;
  z: number;
  facing: number;
  moving: boolean;
  hp: number;
  maxHp: number;
  dead: boolean;
  weapon: string;
  action: number;
  targetId: string;
  ackSeq: number;
  /** Phase 5: equipment — +10 weapon glow. */
  weaponGlow?: boolean;
  /** Players: ridden horse model (assets/mounts/<mount>.glb), "" on foot. */
  mount?: string;
}

/** How an entity looks: which .glb, how big, which tint and (for bandits) a cosmetic weapon. */
export interface Look {
  model: string;
  /** Approximate height in metres after scaling (labels, picking). */
  height: number;
  /** Picking half-width in metres. */
  radius: number;
  scale: number;
  tint?: string;
  weapon?: string;
  animated: boolean;
}

/**
 * Schema fields the server never assigned (e.g. an NPC's facing) arrive as undefined; a NaN rotation would
 * make the whole model vanish while its label stays.
 */
function finite(v: number | undefined, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * KayKit Adventurers characters (CC0, Kay Lousberg; converted by tools/map-pipeline/src/kaykit.ts). All share
 * one rig, so animations and the `attach_hand_R` weapon slot work the same on each. Their bodies use a
 * texture atlas; only the cape (material "cloth") takes the per-NPC / class / general tint.
 */
const ROGUE = "characters/rogue.glb";
const ROGUE_HOODED = "characters/rogue_hooded.glb";
const KNIGHT = "characters/knight.glb";
const MAGE = "characters/mage.glb";
const BARBARIAN = "characters/barbarian.glb";
/** Every character model, for preloading. */
export const CHARACTER_MODELS = [ROGUE, ROGUE_HOODED, KNIGHT, MAGE, BARBARIAN];
/** Which character each NPC model id wears. */
const NPC_OUTFITS: Record<string, string> = {
  officer: KNIGHT,
  merchant: MAGE,
  master: MAGE,
  smith: BARBARIAN,
};
/** Cape colours. */
const NPC_TINTS: Record<string, string> = {
  officer: "#2e5c8a",
  merchant: "#c9a227",
  master: "#6b4a8a",
  smith: "#8a3b2e", // phase 5: equipment
};

export function lookFor(kind: string, defId: string): Look {
  if (kind === "monster") {
    const def = gameData().monsters.find((m) => m.id === defId);
    const scale = def?.scale ?? 1;
    switch (def?.model) {
      case "boar":
        return {
          model: "monsters/boar.glb",
          height: 1.1 * scale,
          radius: 0.8 * scale,
          scale,
          animated: true,
        };
      case "wolf":
        return {
          model: "monsters/wolf.glb",
          height: 1.3 * scale,
          radius: 0.8 * scale,
          scale,
          animated: true,
        };
      case "dummy":
        return {
          model: "monsters/dummy.glb",
          height: 1.9 * scale,
          radius: 0.5 * scale,
          scale,
          animated: false,
        };
      case "bandit_chief":
        return {
          ...humanoid(scale, BARBARIAN),
          tint: def.tint ?? "#5a1f1a",
          weapon: "weapons/spear.glb",
        };
      case "deserter": // a soldier who ran from the army: knight rig, spear, faded cape
        return { ...humanoid(scale, KNIGHT), tint: def.tint ?? "#5a6470", weapon: "weapons/spear.glb" };
      default: // bandit and anything without its own model yet
        return {
          ...humanoid(scale, ROGUE_HOODED),
          tint: def?.tint ?? "#7a6248",
          weapon: "weapons/sword.glb",
        };
    }
  }
  if (kind === "npc") {
    const def = gameData().npcs.find((n) => n.id === defId);
    // phase 5: recruiters and drill masters come from followers.json
    const model =
      def?.model ??
      gameData().followers.config.npcs.find((n) => n.id === defId)?.model ??
      gameData().court.court.npcs.find((n) => n.id === defId)?.model; // phase 6: court envoy
    return {
      ...humanoid(1, NPC_OUTFITS[model ?? ""] ?? MAGE),
      tint: NPC_TINTS[model ?? ""] ?? "#6b6b5a",
    };
  }
  if (kind === "follower") return followerLook(defId); // phase 5
  return humanoid(1);
}

// ── phase 5: followers ──
/**
 * Followers are knights with a cape in their class / general tint and their weapon (defId merc:/gen:);
 * fan-wielding generals (strategists) wear the mage's robe instead.
 */
export function followerLook(defId: string): Look {
  const f = gameData().followers;
  const [prefix, id = ""] = defId.split(":");
  if (prefix === "gen") {
    const g = f.generalById.get(id);
    const scale = g?.rarity === "USR" ? 1.18 : g?.rarity === "UR" ? 1.12 : g?.rarity === "SSR" ? 1.06 : 1;
    return {
      ...humanoid(scale, g?.weaponModel === "weapons/fan.glb" ? MAGE : KNIGHT),
      tint: g?.tint ?? "#7a5c2e",
      weapon: g?.weaponModel || undefined,
    };
  }
  const c = f.classById.get(id);
  return { ...humanoid(0.95, KNIGHT), tint: c?.tint ?? "#5c6b4a", weapon: c?.weaponModel || undefined };
}

/** Follower names: a general's historical name, or the mercenary name built from the seed (sent as name). */
export function followerName(defId: string, serverName: string): string {
  const loc = getLocale();
  const f = gameData().followers;
  const [prefix, id = ""] = defId.split(":");
  if (prefix === "gen") return f.generalById.get(id)?.name[loc] ?? serverName;
  const seed = Number(serverName);
  return Number.isFinite(seed) && serverName !== "" ? mercenaryName(seed, f.recruit.names, loc) : serverName;
}
// ── end phase 5: followers ──

function humanoid(scale: number, model = ROGUE): Look {
  return { model, height: 2.0 * scale, radius: 0.45 * scale, scale, animated: true };
}

/** Localised display name: monsters and NPCs come from the data files, players use their own name. */
export function displayName(kind: string, defId: string, serverName: string): string {
  const loc = getLocale();
  if (kind === "monster") return gameData().monsters.find((m) => m.id === defId)?.name[loc] ?? serverName;
  if (kind === "npc")
    return (
      gameData().npcs.find((n) => n.id === defId)?.name[loc] ??
      gameData().followers.config.npcs.find((n) => n.id === defId)?.name[loc] ?? // phase 5
      gameData().court.court.npcs.find((n) => n.id === defId)?.name[loc] ?? // phase 6
      serverName
    );
  if (kind === "follower") return followerName(defId, serverName); // phase 5
  return serverName;
}

/**
 * Overhead name plate: a dark ink pill with the name in paper white, and a level seal in the entity's accent
 * colour (red for monsters, blue for NPCs, gold for you). The pill sits in the lower part of the texture so it
 * clears the HP bar beneath it.
 */
function drawNamePlate(ctx: CanvasRenderingContext2D, name: string, level: number | null, accent: string) {
  ctx.clearRect(0, 0, LABEL_W, LABEL_H);
  ctx.font = "600 38px 'Sarabun', 'Noto Sans Thai', sans-serif";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  const h = 56;
  const cy = LABEL_H - h / 2 - 6;
  const seal = level === null ? 0 : h + 6;
  const textW = Math.min(ctx.measureText(name).width, LABEL_W - 40 - seal);
  const w = textW + 36 + seal;
  const x0 = (LABEL_W - w) / 2;
  ctx.beginPath();
  ctx.roundRect(x0, cy - h / 2, w, h, h / 2);
  ctx.fillStyle = "rgba(24,18,13,0.78)";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = accent;
  ctx.stroke();
  if (level !== null) {
    ctx.beginPath();
    ctx.arc(x0 + h / 2, cy, h / 2 - 2, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.fillStyle = "#fff8e8";
    ctx.textAlign = "center";
    ctx.font = `700 ${level >= 100 ? 22 : 28}px 'Sarabun', sans-serif`;
    ctx.fillText(String(level), x0 + h / 2, cy + 1);
    ctx.font = "600 38px 'Sarabun', 'Noto Sans Thai', sans-serif";
  }
  ctx.fillStyle = "#f6efe0";
  ctx.textAlign = "left";
  ctx.fillText(name, x0 + seal + 18, cy + 2, textW);
}

/** Shared bar materials (one per colour for the whole scene). */
class BarMaterials {
  readonly bg: StandardMaterial;
  readonly enemy: StandardMaterial;
  readonly friend: StandardMaterial;
  constructor(scene: Scene) {
    const mk = (name: string, hex: string) => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.emissiveColor = Color3.FromHexString(hex);
      m.backFaceCulling = false;
      return m;
    };
    this.bg = mk("hpbar_bg", "#1a1410");
    this.enemy = mk("hpbar_enemy", "#d2442f");
    this.friend = mk("hpbar_friend", "#4fae57");
  }
  dispose() {
    this.bg.dispose();
    this.enemy.dispose();
    this.friend.dispose();
  }
}

const LABEL_W = 512;
const LABEL_H = 80;
const LABEL_PLANE_W = 2.4;
const BAR_W = 1.0;
const GLOW_COLOR = new Color3(1, 0.82, 0.3); // phase 5: equipment
const BAR_H = 0.08;
type AnimName = "idle" | "walk" | "run" | "attack" | "die";

/**
 * Riding (GAME_SPEC 9.4). The horses (assets/mounts/*.glb, converted by import_monsters.py) carry their saddle top
 * about 1.69 m up, just behind the withers. The rider is the normal character model lifted into the saddle with
 * thighs swung forward and shins hanging down; the rest of the body keeps playing its idle clip.
 */
const RIDER_LIFT = 0.92;
const RIDER_FORWARD = -0.05;
/** Overhead label / HP bar lift while riding. */
const MOUNT_EXTRA_HEIGHT = 0.95;
/** Leg bone → extra local rotation applied on top of its rest pose (KayKit rig: thigh rest points down). */
const RIDER_LEGS: [string, Quaternion][] = [
  [
    "upperleg.l",
    Quaternion.RotationYawPitchRoll(0, -1.45, 0).multiply(Quaternion.RotationYawPitchRoll(0, 0, 0.32)),
  ],
  [
    "upperleg.r",
    Quaternion.RotationYawPitchRoll(0, -1.45, 0).multiply(Quaternion.RotationYawPitchRoll(0, 0, -0.32)),
  ],
  ["lowerleg.l", Quaternion.RotationYawPitchRoll(0, 1.35, 0)],
  ["lowerleg.r", Quaternion.RotationYawPitchRoll(0, 1.35, 0)],
];

export function mountModelPath(mount: string): string {
  return `mounts/${mount}.glb`;
}

/**
 * One rendered entity (player, monster or NPC): a model instance with animations, a weapon in the right
 * hand, a name label and an HP bar. Position comes either from the snapshot buffer (remote entities,
 * rendered INTERP_DELAY_MS in the past) or from the caller (own player: prediction).
 */
export class EntityView {
  readonly anchor: TransformNode;
  private body: TransformNode;
  readonly look: Look;
  readonly buffer = new SnapshotBuffer();
  /** When false the caller sets the pose (own player). */
  interpolate = true;
  state: EntityState;
  private model: ModelInstance | null = null;
  private weaponModel: ModelInstance | null = null;
  private weaponPath = "";
  private weaponToken = 0;
  /** Phase 5: equipment — +10 weapons glow gold (per-mesh overlay, materials stay shared). */
  private glow = false;
  private label: Mesh;
  private labelTex: DynamicTexture;
  private labelText = "";
  private barRoot: TransformNode | null = null;
  private barFg: Mesh | null = null;
  private current: AnimName | null = null;
  private attackUntil = 0;
  private lastAction: number;
  private deadSince = 0;
  private speed = 0;
  private flinch = 0;
  private disposed = false;
  facing = 0;
  private readonly tmp = { x: 0, z: 0, facing: 0 };
  // Riding: the horse model, its current clip, and the rider's leg pose override.
  private mountName = "";
  private mountModel: ModelInstance | null = null;
  private mountToken = 0;
  private mountAnim: AnimName | null = null;
  private riderLegs: { node: TransformNode; rest: Quaternion; offset: Quaternion }[] = [];
  private riderObs: Observer<Scene> | null = null;
  /** The horse's back bone and its height above the hooves at rest: the rider bobs with the gallop. */
  private saddleBone: TransformNode | null = null;
  private saddleRestY = 0;

  constructor(
    private scene: Scene,
    private lib: ModelLibrary,
    private shadows: ShadowGenerator,
    bars: BarMaterials,
    readonly id: string,
    s: EntityState,
    readonly isSelf: boolean,
  ) {
    this.state = { ...s };
    this.glow = !!s.weaponGlow; // phase 5: equipment
    this.look = lookFor(s.kind, s.defId);
    this.lastAction = s.action;
    this.anchor = new TransformNode(`ent_${id}`, scene);
    this.anchor.position.set(s.x, 0, s.z);
    this.body = new TransformNode(`body_${id}`, scene);
    this.body.parent = this.anchor;
    this.body.scaling.setAll(this.look.scale);
    this.facing = finite(s.facing);
    this.body.rotation.y = s.facing;

    this.labelTex = new DynamicTexture(`label_${id}`, { width: LABEL_W, height: LABEL_H }, scene, true);
    this.labelTex.hasAlpha = true;
    this.label = CreatePlane(
      `labelPlane_${id}`,
      { width: LABEL_PLANE_W, height: LABEL_PLANE_W * (LABEL_H / LABEL_W) },
      scene,
    );
    this.label.billboardMode = TransformNode.BILLBOARDMODE_ALL;
    this.label.parent = this.anchor;
    this.label.isPickable = false;
    this.label.renderingGroupId = OVERLAY_GROUP; // drawn after the ink pass: never outlined or inked over
    const lmat = new StandardMaterial(`labelMat_${id}`, scene);
    lmat.diffuseTexture = this.labelTex;
    lmat.emissiveColor = Color3.White();
    lmat.disableLighting = true;
    lmat.useAlphaFromDiffuseTexture = true;
    lmat.backFaceCulling = false;
    this.label.material = lmat;

    const wantsBar = s.kind === "monster" || s.kind === "follower" || (s.kind === "player" && !isSelf);
    if (wantsBar) {
      this.barRoot = new TransformNode(`bar_${id}`, scene);
      this.barRoot.parent = this.anchor;
      this.barRoot.billboardMode = TransformNode.BILLBOARDMODE_ALL;
      const bg = CreatePlane(`barBg_${id}`, { width: BAR_W + 0.05, height: BAR_H + 0.05 }, scene);
      bg.material = bars.bg;
      bg.parent = this.barRoot;
      bg.isPickable = false;
      bg.renderingGroupId = OVERLAY_GROUP;
      this.barFg = CreatePlane(`barFg_${id}`, { width: BAR_W, height: BAR_H }, scene);
      this.barFg.material = s.kind === "monster" ? bars.enemy : bars.friend;
      this.barFg.parent = this.barRoot;
      this.barFg.position.z = -0.01;
      this.barFg.isPickable = false;
      this.barFg.renderingGroupId = OVERLAY_GROUP;
    }
    this.layoutOverhead();
    this.refreshLabel();
    this.refreshBar();
    void this.loadModel();
    this.setWeapon(this.look.weapon ?? s.weapon);
    if (s.kind === "player") this.setMount(s.mount ?? "");
    this.buffer.push({ t: performance.now(), x: s.x, z: s.z, facing: s.facing, moving: s.moving });
  }

  get alive() {
    return !this.state.dead;
  }

  /** World point at the top of the entity (damage numbers, labels). */
  headPoint(out = new Vector3()) {
    return out.set(this.anchor.position.x, this.height + 0.2, this.anchor.position.z);
  }

  /** Height to the top of the head, on the horse when riding. */
  get height() {
    return this.look.height + (this.mountName ? MOUNT_EXTRA_HEIGHT : 0);
  }

  /** Ridden horse model name ("" on foot). */
  get mount() {
    return this.mountName;
  }

  private layoutOverhead() {
    const top = this.height + 0.3;
    // The plate is drawn in the lower part of its texture: lift the plane so the pill clears the bar.
    this.label.position.y = top + (this.barRoot ? 0.34 : 0.1);
    if (this.barRoot) this.barRoot.position.y = top;
  }

  private async loadModel() {
    const inst = await this.lib.instantiate(this.look.model, { clothTint: this.look.tint });
    if (!inst) return;
    if (this.disposed) return inst.dispose();
    this.model = inst;
    inst.root.parent = this.body;
    for (const m of inst.meshes) this.shadows.addShadowCaster(m, false);
    this.current = null;
    this.riderLegs = [];
    for (const [bone, offset] of RIDER_LEGS) {
      const node = inst.root.getDescendants(
        false,
        (n: Node) => n.name === bone || n.name.startsWith(`${bone}#`),
      )[0] as TransformNode | undefined;
      if (node?.rotationQuaternion)
        this.riderLegs.push({ node, rest: node.rotationQuaternion.clone(), offset });
    }
    this.placeRider();
    this.applyAnim(performance.now());
    this.attachWeapon();
  }

  /** Get on (model name) or off ("") a horse. Players only. */
  private setMount(name: string) {
    if (name === this.mountName) return;
    this.mountName = name;
    const token = ++this.mountToken;
    this.disposeMount();
    this.layoutOverhead();
    this.placeRider();
    if (!name) return;
    void this.lib.instantiate(mountModelPath(name)).then((inst) => {
      if (!inst) return;
      if (this.disposed || token !== this.mountToken) return inst.dispose();
      this.mountModel = inst;
      inst.root.parent = this.body;
      for (const m of inst.meshes) this.shadows.addShadowCaster(m, false);
      this.saddleBone =
        (inst.root.getDescendants(false, (n: Node) => n.name.startsWith("Torso2"))[0] as
          TransformNode | undefined) ?? null;
      this.saddleRestY = this.saddleHeight();
      this.mountAnim = null;
      this.applyMountAnim();
    });
  }

  /** Height of the horse's back bone above the entity's feet, with this frame's animated bone transforms. */
  private saddleHeight(): number {
    if (!this.saddleBone) return 0;
    const chain: Node[] = [];
    for (let n: Node | null = this.saddleBone; n && n !== this.anchor; n = n.parent) chain.push(n);
    let y = 0;
    for (let i = chain.length - 1; i >= 0; i--) y = chain[i]!.computeWorldMatrix(true).getTranslation().y;
    return y - this.anchor.position.y;
  }

  private disposeMount() {
    this.saddleBone = null;
    if (!this.mountModel) return;
    for (const m of this.mountModel.meshes) this.shadows.removeShadowCaster(m, false);
    this.mountModel.dispose();
    this.mountModel = null;
  }

  /** Lift the rider into the saddle and hold the seated leg pose (or put everything back on foot). */
  private placeRider() {
    if (!this.model) return;
    const riding = !!this.mountName;
    this.model.root.position.set(0, riding ? RIDER_LIFT : 0, riding ? RIDER_FORWARD : 0);
    if (riding && !this.riderObs) {
      // After the clips have posed the skeleton this frame: swing the legs into the seated pose.
      this.riderObs = this.scene.onAfterAnimationsObservable.add(() => {
        for (const l of this.riderLegs) l.rest.multiplyToRef(l.offset, l.node.rotationQuaternion!);
        if (this.saddleBone && this.model) {
          const bob = (this.saddleHeight() - this.saddleRestY) / this.look.scale;
          this.model.root.position.y = RIDER_LIFT + Math.max(-0.3, Math.min(0.3, bob));
        }
      });
    } else if (!riding && this.riderObs) {
      this.riderObs.remove();
      this.riderObs = null;
      for (const l of this.riderLegs) l.node.rotationQuaternion!.copyFrom(l.rest);
    }
  }

  private applyMountAnim() {
    const anims = this.mountModel?.anims;
    if (!anims) return;
    const want: AnimName = this.speed > 3.2 ? "run" : this.speed > 0.25 ? "walk" : "idle";
    const g = anims.get(want);
    if (want !== this.mountAnim && g) {
      for (const a of anims.values()) if (a !== g && a.isPlaying) a.stop();
      g.start(true);
      this.mountAnim = want;
    }
    // Hooves keep pace with the ground: the gallop clip reads right at ~7 m/s, the walk at ~2 m/s.
    if (g && want !== "idle")
      g.speedRatio = Math.max(0.6, Math.min(1.6, this.speed / (want === "run" ? 7 : 2)));
  }

  /** Swap the weapon model in the right hand (GAME_SPEC 12, phase 2: equip/unequip changes the model). */
  private setWeapon(path: string) {
    if (path === this.weaponPath) return;
    this.weaponPath = path;
    const token = ++this.weaponToken;
    this.disposeWeapon();
    if (!path) return;
    void this.lib.instantiate(path).then((inst) => {
      if (!inst) return;
      if (this.disposed || token !== this.weaponToken) return inst.dispose();
      this.weaponModel = inst;
      for (const m of inst.meshes) this.shadows.addShadowCaster(m, false);
      this.attachWeapon();
      this.applyGlow();
    });
  }

  private attachWeapon() {
    if (!this.weaponModel) return;
    const hand = this.model?.handR;
    if (hand) this.weaponModel.root.parent = hand;
    else if (this.model) this.weaponModel.root.parent = this.body; // model without attach point: hold it at the side
    this.weaponModel.root.setEnabled(this.model !== null);
  }

  // phase 5: equipment
  private applyGlow() {
    for (const m of this.weaponModel?.meshes ?? []) {
      m.renderOverlay = this.glow;
      m.overlayColor = GLOW_COLOR;
      m.overlayAlpha = 0.45;
    }
  }

  private disposeWeapon() {
    if (!this.weaponModel) return;
    for (const m of this.weaponModel.meshes) this.shadows.removeShadowCaster(m, false);
    this.weaponModel.dispose();
    this.weaponModel = null;
  }

  /** Current weapon model path (tests / debugging). */
  get weapon() {
    return this.weaponPath;
  }

  /** Apply the latest server state (everything except position, which goes through `pushSnapshot`). */
  applyState(s: EntityState, now: number) {
    const prev = this.state;
    if (prev.dead && !s.dead) {
      // Respawned: jump, don't slide from the corpse.
      this.buffer.clear();
      this.buffer.push({ t: now, x: s.x, z: s.z, facing: s.facing, moving: s.moving });
      this.deadSince = 0;
      this.body.position.y = 0;
      this.setVisible(true);
    }
    if (!prev.dead && s.dead) this.deadSince = now;
    if (s.action !== this.lastAction) {
      this.lastAction = s.action;
      if (!s.dead) this.attackUntil = now + this.animDuration("attack", 0.8) * 1000;
    }
    if (s.kind === "player") {
      this.setWeapon(s.weapon);
      this.setMount(s.mount ?? "");
    }
    if (!!s.weaponGlow !== this.glow) {
      this.glow = !!s.weaponGlow;
      this.applyGlow();
    }
    const changedLabel = prev.name !== s.name || prev.level !== s.level;
    const changedHp = prev.hp !== s.hp || prev.maxHp !== s.maxHp;
    Object.assign(this.state, s);
    if (changedLabel) this.refreshLabel();
    if (changedHp) this.refreshBar();
  }

  pushSnapshot(now: number, s: EntityState) {
    this.buffer.push({ t: now, x: s.x, z: s.z, facing: s.facing, moving: s.moving });
  }

  /** Short recoil when hit. */
  hit() {
    this.flinch = 0.18;
  }

  refreshLabel() {
    const s = this.state;
    const name = displayName(s.kind, s.defId, s.name);
    const showLevel = s.kind !== "npc";
    const key = `${name}|${showLevel ? s.level : ""}`;
    if (key === this.labelText) return;
    this.labelText = key;
    const accent = this.isSelf
      ? "#e8c35a"
      : s.kind === "monster"
        ? "#c8412f"
        : s.kind === "npc"
          ? "#4f9cc0"
          : s.kind === "follower" // phase 5
            ? "#5a9e4b"
            : "#d9d2c3";
    drawNamePlate(
      this.labelTex.getContext() as CanvasRenderingContext2D,
      name,
      showLevel ? s.level : null,
      accent,
    );
    this.labelTex.update();
  }

  private refreshBar() {
    if (!this.barFg) return;
    const f = this.state.maxHp > 0 ? Math.max(0, Math.min(1, this.state.hp / this.state.maxHp)) : 0;
    this.barFg.scaling.x = Math.max(0.0001, f);
    this.barFg.position.x = -(1 - f) * (BAR_W / 2);
    this.barFg.isVisible = f > 0;
  }

  private animDuration(name: AnimName, fallback: number): number {
    const g = this.model?.anims.get(name);
    if (!g) return fallback;
    const fps = g.targetedAnimations[0]?.animation.framePerSecond ?? 30;
    return Math.max(0.1, (g.to - g.from) / fps);
  }

  private applyAnim(now: number) {
    const s = this.state;
    let want: AnimName = "idle";
    if (s.dead) want = "die";
    else if (this.mountName)
      want = "idle"; // the horse does the walking
    else if (now < this.attackUntil) want = "attack";
    else if (this.speed > 2.6) want = "run";
    else if (this.speed > 0.25) want = "walk";
    if (want === this.current || !this.model) return;
    const anims = this.model.anims;
    const next = anims.get(want) ?? anims.get(want === "run" ? "walk" : "idle");
    if (!next) {
      this.current = want;
      return;
    }
    for (const g of anims.values()) if (g !== next && g.isPlaying) g.stop();
    const loop = want !== "attack" && want !== "die";
    // Freshly spawned corpses (seen after the death) start on the last frame.
    if (want === "die" && this.current === null && now - this.deadSince > 1500) {
      next.start(false, 1, next.to, next.to);
    } else next.start(loop, want === "walk" || want === "run" ? this.locomotionRate(want) : 1);
    this.current = want;
  }

  private locomotionRate(a: "walk" | "run") {
    const nominal = a === "run" ? 4 : 1.6;
    return Math.max(0.6, Math.min(1.6, this.speed / nominal));
  }

  private setVisible(v: boolean) {
    this.body.setEnabled(v);
    this.label.setEnabled(v);
    this.barRoot?.setEnabled(v && !this.state.dead);
  }

  /** Set the rendered pose directly (own player). */
  setPose(x: number, z: number, facing: number, dt: number) {
    this.trackSpeed(x, z, dt);
    this.anchor.position.x = x;
    this.anchor.position.z = z;
    this.facing = lerpAngle(this.facing, finite(facing, this.facing), 1 - Math.exp(-18 * dt));
  }

  private trackSpeed(x: number, z: number, dt: number) {
    if (dt <= 0) return;
    const v = Math.hypot(x - this.anchor.position.x, z - this.anchor.position.z) / dt;
    const k = 1 - Math.exp(-10 * dt);
    this.speed += (Math.min(v, 20) - this.speed) * k;
  }

  update(dt: number, now: number) {
    if (this.interpolate && this.buffer.sample(now - INTERP_DELAY_MS, this.tmp)) {
      this.setPose(this.tmp.x, this.tmp.z, this.tmp.facing, dt);
    }
    this.body.rotation.y = this.facing;
    if (this.flinch > 0) {
      this.flinch = Math.max(0, this.flinch - dt);
      const k = Math.sin((this.flinch / 0.18) * Math.PI);
      this.body.scaling.setAll(this.look.scale * (1 - 0.08 * k));
    }
    if (this.state.dead) {
      if (this.barRoot) this.barRoot.setEnabled(false);
      if (!this.look.animated) this.body.rotation.x = Math.min(Math.PI / 2, (now - this.deadSince) / 300);
      // Monster corpses sink into the ground; dead players stay where they fell.
      const sinceDeath = (now - this.deadSince) / 1000;
      if (this.state.kind === "monster" && sinceDeath > 2.2) {
        this.body.position.y = -Math.min(2.5, (sinceDeath - 2.2) * 1.2) * this.look.scale;
        if (sinceDeath > 4.5) this.setVisible(false);
      }
    } else {
      if (this.barRoot && !this.barRoot.isEnabled()) this.barRoot.setEnabled(true);
      if (!this.look.animated) this.body.rotation.x = 0;
    }
    this.applyAnim(now);
    if (this.mountModel) this.applyMountAnim();
  }

  dispose() {
    this.disposed = true;
    this.weaponToken++;
    this.disposeWeapon();
    this.mountToken++;
    this.disposeMount();
    this.riderObs?.remove();
    this.riderObs = null;
    if (this.model) {
      for (const m of this.model.meshes) this.shadows.removeShadowCaster(m, false);
      this.model.dispose();
      this.model = null;
    }
    this.labelTex.dispose();
    this.label.material?.dispose();
    this.anchor.dispose(false, false);
  }
}

const tmpA = new Vector3();
const tmpB = new Vector3();

/** All entity views of one scene; adds/removes them as the (AOI-filtered) server state changes. */
export class EntityWorld {
  readonly views = new Map<string, EntityView>();
  private bars: BarMaterials;
  selfId = "";

  constructor(
    private scene: Scene,
    private lib: ModelLibrary,
    private shadows: ShadowGenerator,
  ) {
    this.bars = new BarMaterials(scene);
  }

  get(id: string) {
    return this.views.get(id);
  }

  get self() {
    return this.views.get(this.selfId);
  }

  /** Reconcile views with the current server entity map. Call once per state patch. */
  sync(entities: Iterable<[string, EntityState]>, now: number) {
    const seen = new Set<string>();
    for (const [id, s] of entities) {
      seen.add(id);
      let v = this.views.get(id);
      if (!v) {
        v = new EntityView(this.scene, this.lib, this.shadows, this.bars, id, s, id === this.selfId);
        if (id === this.selfId) v.interpolate = false;
        this.views.set(id, v);
        continue;
      }
      v.applyState(s, now);
      v.pushSnapshot(now, s);
    }
    for (const [id, v] of this.views)
      if (!seen.has(id)) {
        v.dispose();
        this.views.delete(id);
      }
  }

  update(dt: number, now: number) {
    for (const v of this.views.values()) v.update(dt, now);
  }

  /**
   * Screen-space picking of living monsters (and optionally other kinds): each entity is a box from its feet
   * to its head on screen. Cheap, and avoids per-triangle picking on skinned meshes.
   */
  pickAt(x: number, y: number, camera: Camera, kinds: string[] = ["monster"]): EntityView | null {
    const engine = this.scene.getEngine();
    const w = engine.getRenderWidth();
    const h = engine.getRenderHeight();
    const vp = camera.viewport.toGlobal(w, h);
    const transform = this.scene.getTransformMatrix();
    let best: EntityView | null = null;
    let bestDepth = Infinity;
    for (const v of this.views.values()) {
      if (!kinds.includes(v.state.kind) || v.state.dead || v.isSelf) continue;
      const p = v.anchor.position;
      const base = Vector3.ProjectToRef(p, Matrix.IdentityReadOnly, transform, vp, tmpA);
      const top = Vector3.ProjectToRef(
        tmpB.set(p.x, v.height, p.z),
        Matrix.IdentityReadOnly,
        transform,
        vp,
        tmpB,
      );
      if (base.z < 0 || base.z > 1) continue;
      const pxPerM = Math.abs(base.y - top.y) / Math.max(0.1, v.height);
      const half = Math.max(14, v.look.radius * pxPerM);
      if (x < base.x - half || x > base.x + half) continue;
      if (y < top.y - 6 || y > base.y + half * 0.5) continue;
      if (base.z < bestDepth) {
        bestDepth = base.z;
        best = v;
      }
    }
    return best;
  }

  dispose() {
    for (const v of this.views.values()) v.dispose();
    this.views.clear();
    this.bars.dispose();
  }
}

/** Ground point (y = 0) under a render-pixel position, or null when the ray points at the sky. */
export function groundAt(
  scene: Scene,
  camera: Camera,
  x: number,
  y: number,
): { x: number; z: number } | null {
  const engine = scene.getEngine();
  const w = engine.getRenderWidth();
  const h = engine.getRenderHeight();
  const view = camera.getViewMatrix();
  const proj = camera.getProjectionMatrix();
  const near = Vector3.Unproject(new Vector3(x, y, 0), w, h, Matrix.IdentityReadOnly, view, proj);
  const far = Vector3.Unproject(new Vector3(x, y, 1), w, h, Matrix.IdentityReadOnly, view, proj);
  const dy = far.y - near.y;
  if (Math.abs(dy) < 1e-6) return null;
  const k = -near.y / dy;
  if (k < 0) return null;
  return { x: near.x + (far.x - near.x) * k, z: near.z + (far.z - near.z) * k };
}
