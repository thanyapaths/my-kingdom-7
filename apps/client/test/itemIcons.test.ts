import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gameData } from "@mk7/shared";
import { generalIcon, itemIcon, itemIconName, productIcon } from "../src/ui/game/itemIcons.ts";

const file = (name: string) => resolve(__dirname, `../public/assets/icons/items/${name}.svg`);
const iconOf = (el: HTMLElement) => /items\/([\w-]+)\.svg/.exec(el.style.getPropertyValue("--icon"))?.[1];

describe("item icons", () => {
  it("every item resolves to an icon file", () => {
    for (const it of gameData().items) expect(existsSync(file(itemIconName(it.id))), it.id).toBe(true);
    expect(itemIconName("scripture:recruit_guard")).toBe("scroll-unfurled");
    // Unknown ids fall back instead of leaking into the URL.
    expect(itemIconName("<img src=x>")).toBe("tied-scroll");
  });

  it("every mall product and general has an icon file", () => {
    for (const p of gameData().mall.shop.products) {
      const name = iconOf(productIcon(p.effect));
      expect(name && existsSync(file(name)), p.id).toBe(true);
    }
    expect(existsSync(file(iconOf(generalIcon("SSR"))!))).toBe(true);
    expect(existsSync(file("person"))).toBe(true);
  });

  it("tints by grade", () => {
    expect(itemIcon("bronze_jian", "", "blue").dataset.grade).toBe("blue");
  });
});
