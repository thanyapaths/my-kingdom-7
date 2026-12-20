/**
 * Lets the player move a window by dragging its header. The spot is kept per window id (localStorage) and
 * clamped to the viewport, so a window never ends up off screen after a resize. Double-click the header to put
 * the window back in its default spot.
 */
const KEY = "mk7.win.";
/** Part of the header that must stay on screen. */
const KEEP = 48;

/** The last window grabbed is drawn above the others. */
let zTop = 10;

interface Spot {
  x: number;
  y: number;
}

function load(id: string): Spot | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY + id) ?? "null") as Spot | null;
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null;
  } catch {
    return null;
  }
}

/** Keep at least KEEP px of the window (and its whole header height) inside the viewport. */
export function clampSpot(spot: Spot, width: number, headH: number, vw: number, vh: number): Spot {
  return {
    x: Math.round(Math.min(Math.max(spot.x, KEEP - width), vw - KEEP)),
    y: Math.round(Math.min(Math.max(spot.y, 0), vh - headH)),
  };
}

/** UI scale from settings (CSS zoom on the game UI): spots are in screen px, styles in zoomed px. */
function uiZoom(): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale"));
  return Number.isFinite(v) && v > 0 ? v : 1;
}

export function makeDraggable(win: HTMLElement, handle: HTMLElement, id: string) {
  handle.classList.add("gui-drag-handle");
  let spot = load(id);
  const place = () => {
    if (!spot) {
      win.style.removeProperty("left");
      win.style.removeProperty("top");
      win.style.removeProperty("right");
      return;
    }
    const r = win.getBoundingClientRect();
    spot = clampSpot(spot, r.width, handle.offsetHeight || 40, window.innerWidth, window.innerHeight);
    const z = uiZoom();
    win.style.left = `${spot.x / z}px`;
    win.style.top = `${spot.y / z}px`;
    win.style.right = "auto";
  };
  let drag: { id: number; dx: number; dy: number } | null = null;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, select, a")) return;
    const r = win.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    handle.setPointerCapture?.(e.pointerId);
    win.classList.add("gui-dragging");
    win.style.zIndex = String(++zTop);
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    spot = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
    place();
  });
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    win.classList.remove("gui-dragging");
    if (spot) localStorage.setItem(KEY + id, JSON.stringify(spot));
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("dblclick", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    spot = null;
    localStorage.removeItem(KEY + id);
    place();
  });
  // Re-clamp whenever the window is shown (the viewport may have changed while it was closed).
  return { place };
}
