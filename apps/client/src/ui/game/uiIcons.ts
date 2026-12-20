import { h } from "../dom.ts";

/**
 * Small UI glyphs (menu dock, buffs, NPC role marks, rate-event badges) from game-icons.net (CC BY 3.0, see
 * public/assets/CREDITS.md), drawn in the text colour of their container. They replace the Chinese characters
 * that used to decorate these spots: the game shows no Chinese text.
 */
export function uiGlyph(name: string, cls = ""): HTMLElement {
  const el = h("span", { class: `ui-glyph ${cls}`.trim(), "aria-hidden": "true" });
  el.style.setProperty("--icon", `url("assets/icons/ui/${name}.svg")`);
  el.dataset.icon = name;
  return el;
}
