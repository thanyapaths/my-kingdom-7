import { NAV_FLAGS, type NavGrid } from "@mk7/shared";
import { t } from "../i18n.ts";
import { h } from "../ui/dom.ts";

/** Metres from the player to the edge of the minimap. */
const VIEW_RADIUS = 28;
const SIZE = 168;
/** Redraws per second (the world moves slowly at this scale). */
const RATE = 12;

const COLORS = {
  ground: "#e9dfc6",
  blocked: "#6b5d4a",
  water: "#7aa3b8",
  safe: "#d8e6c2",
  monster: "#b3261e",
  npc: "#d4a017",
  /** NPC with quest business (new quest, hand-in, talk objective). */
  quest: "#ffd21f",
  player: "#2457a8",
  follower: "#2f7a3a",
  portal: "#e8a317",
  self: "#fff7e8",
} as const;

export interface MinimapDot {
  kind: string;
  x: number;
  z: number;
}

/** A warp gate on the maps: where it is and where it leads ("Hanzhong Basin · Lv 20–26"). */
export interface MinimapPortal {
  x: number;
  z: number;
  label: string;
}

/**
 * Where a gate goes on the round minimap: its spot when it is in view, otherwise pinned to the rim in its
 * direction (so the way to the next zone is always visible). Offsets in minimap metres from the centre.
 */
export function portalOnMinimap(
  dx: number,
  dz: number,
  alpha: number,
  radius = VIEW_RADIUS,
): { x: number; y: number; inView: boolean } {
  const m = toMinimap(dx, dz, alpha);
  const d = Math.hypot(m.x, m.y);
  const rim = radius * 0.86;
  if (d <= rim) return { ...m, inView: true };
  return { x: (m.x / d) * rim, y: (m.y / d) * rim, inView: false };
}

/** Cell colour for the terrain picture, from its navgrid flags. */
export function cellColor(flags: number): string {
  if (flags & NAV_FLAGS.water) return COLORS.water;
  if (!(flags & NAV_FLAGS.walkable)) return COLORS.blocked;
  if (flags & NAV_FLAGS.safe_zone) return COLORS.safe;
  return COLORS.ground;
}

/**
 * World offset (dx, dz from the player) → minimap offset in metres, turned so the camera's forward direction
 * points up, like the 3D view. `alpha` is the camera's ArcRotate alpha (see CameraRig.screenToWorld).
 */
export function toMinimap(dx: number, dz: number, alpha: number): { x: number; y: number } {
  // forward f = (-cos a, -sin a) maps to up (0, -1); right r = (sin a, -cos a) maps to (1, 0).
  const right = dx * Math.sin(alpha) - dz * Math.cos(alpha);
  const fwd = -dx * Math.cos(alpha) - dz * Math.sin(alpha);
  return { x: right, y: -fwd };
}

/**
 * Round minimap in the top-right HUD: zone terrain from the navgrid, you in the middle, nearby entities as dots.
 * Click it (or press N) for the full zone map, north up; Esc, N or the × closes it.
 */
export class Minimap {
  readonly el: HTMLElement;
  /** Full-zone map overlay (append it to the HUD). */
  readonly full: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly fullCanvas: HTMLCanvasElement;
  private readonly label: HTMLElement;
  private readonly fullTitle: HTMLElement;
  private terrain: HTMLCanvasElement | null = null;
  private grid: NavGrid | null = null;
  private wait = 0;
  private last: { self: { x: number; z: number } | null; dots: MinimapDot[] } = { self: null, dots: [] };
  private portals: MinimapPortal[] = [];

  constructor() {
    this.canvas = h("canvas", { class: "minimap-canvas" }) as HTMLCanvasElement;
    this.canvas.title = t("map.open");
    this.canvas.addEventListener("click", () => this.toggleFull());
    this.label = h("div", { class: "minimap-name" });
    this.el = h("div", { class: "minimap" }, this.canvas, this.label);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = SIZE * dpr;
    this.canvas.height = SIZE * dpr;
    this.fullCanvas = h("canvas", { class: "minimap-full-canvas" }) as HTMLCanvasElement;
    this.fullTitle = h("h2", {});
    this.full = h(
      "section",
      { class: "minimap-full", role: "dialog", "aria-label": t("map.title"), hidden: true },
      h(
        "header",
        { class: "gui-window-head" },
        this.fullTitle,
        h("button", { type: "button", class: "gui-close", onclick: () => this.closeFull() }, "×"),
      ),
      this.fullCanvas,
      h("p", { class: "minimap-full-hint" }, t("map.hint")),
    );
  }

  get fullOpen() {
    return !this.full.hidden;
  }

  toggleFull() {
    if (this.fullOpen) this.closeFull();
    else {
      this.full.hidden = false;
      this.drawFull();
    }
  }

  /** True when the full map was open. */
  closeFull(): boolean {
    if (!this.fullOpen) return false;
    this.full.hidden = true;
    return true;
  }

  /** Warp gates of the zone: a gate icon on both maps (pinned to the minimap rim when out of view), labelled on the full map. */
  setPortals(list: readonly MinimapPortal[]) {
    this.portals = [...list];
    this.wait = 0;
  }

  setZone(grid: NavGrid, name: string) {
    this.grid = grid;
    this.label.textContent = name;
    this.fullTitle.textContent = t("map.titleZone", { zone: name });
    // One pixel per navgrid cell; scaled up (unsmoothed) when drawn.
    const img = document.createElement("canvas");
    img.width = grid.width;
    img.height = grid.height;
    const ctx = img.getContext("2d");
    if (ctx) {
      const data = ctx.createImageData(grid.width, grid.height);
      const rgb = new Map<string, number[]>();
      for (let i = 0; i < grid.cells.length; i++) {
        const c = cellColor(grid.cells[i]!);
        let v = rgb.get(c);
        if (!v) rgb.set(c, (v = [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16))));
        data.data.set([v[0]!, v[1]!, v[2]!, 255], i * 4);
      }
      ctx.putImageData(data, 0, 0);
    }
    this.terrain = img;
    this.wait = 0;
  }

  /** The whole zone, north up (+x right, +z down), fitted to the overlay canvas. */
  private drawFull() {
    const cv = this.fullCanvas;
    const css = Math.round(Math.min(window.innerWidth * 0.8, window.innerHeight * 0.8 - 80, 720));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== css * dpr) {
      cv.width = css * dpr;
      cv.height = css * dpr;
      cv.style.width = cv.style.height = `${css}px`;
    }
    const ctx = cv.getContext("2d");
    const g = this.grid;
    if (!ctx) return;
    const px = cv.width;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = COLORS.blocked;
    ctx.fillRect(0, 0, px, px);
    if (!g || !this.terrain) return;
    const w = g.width * g.cellSize;
    const hgt = g.height * g.cellSize;
    const k = px / Math.max(w, hgt);
    const ox = (px - w * k) / 2;
    const oz = (px - hgt * k) / 2;
    const at = (x: number, z: number) => ({ x: ox + (x - g.originX) * k, y: oz + (z - g.originZ) * k });
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.terrain, ox, oz, w * k, hgt * k);
    for (const d of this.last.dots) {
      const p = at(d.x, d.z);
      const color = COLORS[d.kind as keyof typeof COLORS] ?? COLORS.player;
      dot(ctx, p.x, p.y, px * (d.kind === "quest" ? 0.016 : d.kind === "npc" ? 0.011 : 0.008), color);
    }
    // Warp gates: the gate icon and a label saying where it leads, kept inside the picture.
    ctx.font = `600 ${Math.round(px * 0.024)}px "Noto Serif Thai", "Noto Serif SC", serif`;
    ctx.textBaseline = "middle";
    for (const g2 of this.portals) {
      const p = at(g2.x, g2.z);
      gateIcon(ctx, p.x, p.y, px * 0.02);
      const w = ctx.measureText(g2.label).width;
      const pad = px * 0.012;
      const lx = Math.min(Math.max(p.x - w / 2, pad), px - w - pad);
      const below = p.y < px * 0.12;
      const ly = p.y + (below ? 1 : -1) * px * 0.045;
      ctx.fillStyle = "rgba(42, 33, 27, 0.82)";
      roundRect(ctx, lx - pad * 0.7, ly - px * 0.02, w + pad * 1.4, px * 0.04, px * 0.008);
      ctx.fill();
      ctx.fillStyle = COLORS.portal;
      ctx.fillText(g2.label, lx, ly);
    }
    const me = this.last.self;
    if (me) {
      const p = at(me.x, me.z);
      dot(ctx, p.x, p.y, px * 0.014, COLORS.self);
      ctx.beginPath();
      ctx.arc(p.x, p.y, px * 0.03, 0, Math.PI * 2);
      ctx.strokeStyle = COLORS.monster;
      ctx.lineWidth = px * 0.004;
      ctx.stroke();
    }
  }

  /** Call every frame; redraws at RATE per second. */
  update(dt: number, self: { x: number; z: number } | null, dots: Iterable<MinimapDot>, alpha: number) {
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = 1 / RATE;
    const list = [...dots];
    this.last = { self: self ? { x: self.x, z: self.z } : null, dots: list };
    if (this.fullOpen) this.drawFull();
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const px = this.canvas.width;
    const k = px / 2 / VIEW_RADIUS; // canvas px per metre
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, px, px);
    ctx.save();
    ctx.beginPath();
    ctx.arc(px / 2, px / 2, px / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = COLORS.blocked;
    ctx.fillRect(0, 0, px, px);
    if (self && this.terrain && this.grid) {
      const g = this.grid;
      // Same turn as toMinimap: world x → (sin a, cos a), world z → (-cos a, sin a), around the player.
      const s = Math.sin(alpha);
      const c = Math.cos(alpha);
      ctx.setTransform(s * k, c * k, -c * k, s * k, px / 2, px / 2);
      ctx.translate(-self.x, -self.z);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.terrain, g.originX, g.originZ, g.width * g.cellSize, g.height * g.cellSize);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (self) {
      const r = px / 2;
      for (const d of list) {
        const m = toMinimap(d.x - self.x, d.z - self.z, alpha);
        if (m.x * m.x + m.y * m.y > VIEW_RADIUS * VIEW_RADIUS) continue;
        const color = COLORS[d.kind as keyof typeof COLORS] ?? COLORS.player;
        dot(
          ctx,
          r + m.x * k,
          r + m.y * k,
          px * (d.kind === "quest" ? 0.036 : d.kind === "npc" ? 0.026 : 0.02),
          color,
        );
      }
      for (const g2 of this.portals) {
        const m = portalOnMinimap(g2.x - self.x, g2.z - self.z, alpha);
        gateIcon(ctx, r + m.x * k, r + m.y * k, px * (m.inView ? 0.05 : 0.04), !m.inView);
      }
      // You: an arrow pointing the way the camera faces.
      ctx.beginPath();
      ctx.moveTo(r, r - px * 0.045);
      ctx.lineTo(r + px * 0.03, r + px * 0.03);
      ctx.lineTo(r - px * 0.03, r + px * 0.03);
      ctx.closePath();
      ctx.fillStyle = COLORS.self;
      ctx.strokeStyle = "#2a211b";
      ctx.lineWidth = px * 0.01;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

/** Warp gate: a gold ring with a dark centre (dimmer when pinned to the minimap rim). */
function gateIcon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, pinned = false) {
  ctx.save();
  ctx.globalAlpha = pinned ? 0.85 : 1;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = "#2a211b";
  ctx.fill();
  ctx.lineWidth = r * 0.45;
  ctx.strokeStyle = COLORS.portal;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.35, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.portal;
  ctx.fill();
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hh: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + hh, r);
  ctx.arcTo(x + w, y + hh, x, y + hh, r);
  ctx.arcTo(x, y + hh, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = r * 0.4;
  ctx.strokeStyle = "rgba(42, 33, 27, 0.8)";
  ctx.stroke();
}
