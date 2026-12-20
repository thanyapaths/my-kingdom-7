/**
 * Player settings kept in this browser (localStorage "mk7.settings"). Display only: nothing here reaches the
 * server. The scene and the game UI read them and listen for changes.
 */
export interface Settings {
  /** Q/E rotate the camera. */
  rotateCamera: boolean;
  /** UI size, 0.8–1.3. */
  uiScale: number;
  /** Floating damage / heal numbers over heads. */
  damageNumbers: boolean;
  /** Frame counter in the corner. */
  showFps: boolean;
  /** Step-by-step tips for new players. */
  tips: boolean;
}

export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.2, 1.3] as const;

const KEY = "mk7.settings";

export const DEFAULT_SETTINGS: Settings = {
  rotateCamera: true,
  uiScale: 1,
  damageNumbers: true,
  showFps: false,
  tips: true,
};

type Listener = (s: Settings) => void;
const listeners = new Set<Listener>();
let current: Settings | null = null;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Parse stored settings, keeping only known keys with the right type (old or hand-edited values are ignored). */
export function parseSettings(raw: string | null): Settings {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw) {
    // Older builds kept the camera switch on its own key.
    const legacy = storage()?.getItem("mk7.rotateCamera");
    if (legacy !== null && legacy !== undefined) out.rotateCamera = legacy !== "false";
    return out;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!data || typeof data !== "object") return out;
  const d = data as Record<string, unknown>;
  for (const k of ["rotateCamera", "damageNumbers", "showFps", "tips"] as const)
    if (typeof d[k] === "boolean") out[k] = d[k];
  if (typeof d.uiScale === "number" && (UI_SCALES as readonly number[]).includes(d.uiScale))
    out.uiScale = d.uiScale;
  return out;
}

export function getSettings(): Settings {
  current ??= parseSettings(storage()?.getItem(KEY) ?? null);
  return current;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  current = { ...getSettings(), ...patch };
  storage()?.setItem(KEY, JSON.stringify(current));
  if (patch.rotateCamera !== undefined) storage()?.setItem("mk7.rotateCamera", String(current.rotateCamera));
  for (const l of [...listeners]) l(current);
  return current;
}

export function onSettings(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Tests: forget the cached copy so the next read comes from storage again. */
export function resetSettingsCache() {
  current = null;
}
