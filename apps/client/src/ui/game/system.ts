import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { getSettings, onSettings, updateSettings, UI_SCALES, type Settings } from "../settings.ts";
import { GameWindow } from "./store.ts";

/** What the settings window changes outside itself (camera, renderer, scene). */
export interface SceneControls {
  /** Current ink look on/off (the renderer keeps its own stored quality). */
  inkOn(): boolean;
  setInk(on: boolean): void;
  /** Back to the character list. */
  leave(): void;
}

/** Keyboard / mouse reference shown in the settings window (keys are i18n ids). */
export const CONTROL_KEYS: readonly [string, string][] = [
  ["WASD", "help.move"],
  ["help.mouseLeft", "help.click"],
  ["Tab", "help.tab"],
  ["1–0", "help.hotbar"],
  ["Q / E", "help.rotate"],
  ["help.wheel", "help.zoom"],
  ["I", "help.bag"],
  ["C", "help.character"],
  ["K", "help.skills"],
  ["M", "help.meridians"],
  ["L", "help.quests"],
  ["B", "help.bot"],
  ["F", "help.followers"],
  ["G", "help.summon"],
  ["O", "help.court"],
  ["J", "help.mall"],
  ["R", "help.mount"],
  ["N", "help.map"],
  ["Esc", "help.esc"],
];

/** Apply the UI scale to the HUD and game UI (CSS zoom keeps hit-testing right). */
export function applyUiScale(s: Settings, root: HTMLElement = document.documentElement) {
  root.style.setProperty("--ui-scale", String(s.uiScale));
}

/** Settings (from the Esc menu or the gear in the dock). */
export class SettingsWindow extends GameWindow {
  private readonly off: () => void;

  constructor(private readonly scene: SceneControls) {
    super("settings", "settings.title", "gui-settings");
    this.off = onSettings(() => this.render());
  }

  protected renderBody(): Node[] {
    const s = getSettings();
    const check = (key: string, label: string, on: boolean, set: (v: boolean) => void, hint?: string) => {
      const input = h("input", { type: "checkbox", "data-key": key }) as HTMLInputElement;
      input.checked = on;
      input.addEventListener("change", () => set(input.checked));
      return h(
        "label",
        { class: "gui-set-row" },
        input,
        h("span", {}, t(label)),
        hint ? h("small", {}, t(hint)) : null,
      );
    };
    const scale = h("select", { "data-key": "uiScale" }) as HTMLSelectElement;
    for (const v of UI_SCALES) {
      const o = h("option", { value: String(v) }, `${Math.round(v * 100)}%`) as HTMLOptionElement;
      o.selected = v === s.uiScale;
      scale.append(o);
    }
    scale.addEventListener("change", () => updateSettings({ uiScale: Number(scale.value) }));
    const keys = h(
      "dl",
      { class: "gui-keys" },
      ...CONTROL_KEYS.flatMap(([k, what]) => [h("dt", {}, k.includes(".") ? t(k) : k), h("dd", {}, t(what))]),
    );
    return [
      h("h3", {}, t("settings.display")),
      h("label", { class: "gui-set-row" }, h("span", {}, t("settings.uiScale")), scale),
      check(
        "ink",
        "settings.ink",
        this.scene.inkOn(),
        (v) => {
          this.scene.setInk(v);
          this.render();
        },
        "settings.inkHint",
      ),
      check("damageNumbers", "settings.damageNumbers", s.damageNumbers, (v) =>
        updateSettings({ damageNumbers: v }),
      ),
      check("showFps", "settings.showFps", s.showFps, (v) => updateSettings({ showFps: v })),
      h("h3", {}, t("settings.controlsTitle")),
      check("rotateCamera", "settings.rotate", s.rotateCamera, (v) => updateSettings({ rotateCamera: v })),
      keys,
      h("h3", {}, t("settings.tipsTitle")),
      check("tips", "settings.tips", s.tips, (v) => updateSettings({ tips: v })),
      h(
        "button",
        {
          type: "button",
          class: "small",
          "data-key": "resetTips",
          onclick: () => {
            window.dispatchEvent(new CustomEvent("mk7:resetTips"));
            updateSettings({ tips: true });
          },
        },
        t("settings.resetTips"),
      ),
    ];
  }

  dispose() {
    this.off();
    this.el.remove();
  }
}

/** Esc with nothing to close: settings, back to the character list, resume. */
export class SystemMenu extends GameWindow {
  constructor(
    private readonly settings: SettingsWindow,
    private readonly scene: SceneControls,
  ) {
    super("system", "system.title", "gui-system-menu");
  }

  protected renderBody(): Node[] {
    const btn = (key: string, label: string, onclick: () => void, cls = "") =>
      h("button", { type: "button", class: cls, "data-key": key, onclick }, t(label));
    return [
      h(
        "div",
        { class: "gui-system-list" },
        btn("resume", "system.resume", () => this.close(), "gui-primary"),
        btn("settings", "system.settings", () => {
          this.close();
          this.settings.open();
        }),
        btn("leave", "game.leave", () => this.scene.leave(), "danger"),
      ),
    ];
  }

  dispose() {
    this.el.remove();
  }
}
