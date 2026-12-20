# Asset credits

## Characters

Player, NPC, bandit and follower characters (`characters/*.glb`) and the sword and crossbow
(`weapons/sword.glb`, `weapons/crossbow.glb`) are converted from **KayKit Character Pack: Adventurers 1.0**
by **Kay Lousberg** ([kaylousberg.com](https://kaylousberg.com)), released under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Converted with
`tools/map-pipeline/src/kaykit.ts` (animations trimmed and renamed, hand-held props removed, mage hat removed,
rescaled, cape split into a tintable material). The spear and fan are made by that script.

## Scenery

Zone buildings, fences, walls, flags, props, trees, rocks, water plants and the border forest/hills/mountains in
`zones/*.glb` are pieces from the **KayKit Medieval Hexagon Pack 1.0** by Kay Lousberg
([kaylousberg.com](https://www.kaylousberg.com),
[GitHub](https://github.com/KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0)), licensed
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). They are placed, scaled and merged by
`tools/map-pipeline/blender/scenes.py` / `mk7_kaykit.py`; the pack itself is not stored in this repository.

## Monsters

The wolf (`monsters/wolf.glb`) is converted from the **Ultimate Animated Animals** pack by **Quaternius**
([quaternius.com](https://quaternius.com)), released under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Converted with
`tools/map-pipeline/blender/import_monsters.py` (clips trimmed and renamed, rescaled). The boar (`monsters/boar.glb`) is the pig from the **Lowpoly Animated Farm Animal Pack** by **Quaternius**
([OpenGameArt](https://opengameart.org/content/lowpoly-animated-farm-animal-pack)), CC0 1.0, recoloured and given
tusks by the same script. The training dummy is procedural (`tools/map-pipeline/blender/make_models.py`).

## Mounts

The horses (`mounts/horse.glb`, `mounts/ferghana.glb`) are converted from the Horse of the **Ultimate Animated
Animals** pack by **Quaternius** ([quaternius.com](https://quaternius.com),
[Poly Pizza](https://poly.pizza/m/qvTrSG9pZF)), released under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Converted with
`tools/map-pipeline/blender/import_monsters.py` (idle/walk/gallop clips kept and renamed, rescaled, a saddle and
saddle cloth added; the ferghana is recoloured chestnut red with a gilded saddle).

## Skill icons

The skill icons in `icons/skills/*.svg` are from [game-icons.net](https://game-icons.net) by Lorc, Delapouite and
the other game-icons.net contributors, licensed [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
They were taken from the `@iconify-json/game-icons` package unchanged (one file per skill, named after the skill
id); `apps/client/src/ui/game/skillIcons.ts` lists which game-icons icon each skill uses.

## Item icons

The item icons in `icons/items/*.svg` (also the paper-doll figure `person.svg` and the general `swordman.svg`) are
from [game-icons.net](https://game-icons.net) by Lorc, Delapouite and the other game-icons.net contributors,
licensed [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). They were taken from the
`@iconify-json/game-icons` package unchanged and are named after the game-icons icon;
`apps/client/src/ui/game/itemIcons.ts` lists which icon each item uses.

## General portraits

The game-style portraits in `portraits/game/*.svg` are original art for this project, drawn from simple shapes by
`tools/portraits/draw_generals.py` (no outside images). The painted portraits in `portraits/art/*.webp` were
made for this project with Google Gemini from the prompts in `tools/portraits/PROMPTS.md`.

### Period paintings

The portraits in `portraits/*.jpg` are period paintings and prints of the historical generals, taken from
[Wikimedia Commons](https://commons.wikimedia.org) and resized to 360 px JPEGs. Most are in the public domain;
the licence of each is listed below with a link to its Commons page. The general profiles (`general_lore.json`)
are written from the linked Wikipedia articles.

- `portraits/bai_qi.jpg` — Bai Qi: Bai Qi, painted in the Ming dynasty. Unknown Ming painter, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Bai_Qi.jpg)
- `portraits/xiang_yu.jpg` — Xiang Yu: Xiang Yu, from the Sancai Tuhui encyclopedia (1609). Wang Qi, Sancai Tuhui, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Xiangyuxiang.png)
- `portraits/han_xin.jpg` — Han Xin: Han Xin, Qing dynasty. Unknown Qing painter, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:%E6%B1%89%E6%B7%AE%E9%98%B4%E4%BE%AF%E9%9F%A9%E4%BF%A1.jpg)
- `portraits/liu_bang.jpg` — Liu Bang: Emperor Gaozu of Han, from the Sancai Tuhui. Wang Qi, Sancai Tuhui, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:%E4%B8%89%E6%89%8D%E5%9C%96%E6%9C%83_%E6%BC%A2%E9%AB%98%E7%A5%96%E5%8A%89%E9%82%A6%E7%9B%B8.jpg)
- `portraits/xiao_he.jpg` — Xiao He: Xiao He, from the Sancai Tuhui. Wang Qi, Sancai Tuhui, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Xiao_he2.png)
- `portraits/huo_qubing.jpg` — Huo Qubing: Huo Qubing crossing the river to accept a surrender, by Ma Tai (1928). Ma Tai, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:%E6%B8%A1%E6%B2%B3%E5%8F%97%E6%AC%BE.jpg)
- `portraits/fan_kuai.jpg` — Fan Kuai: Fan Kuai, Qing dynasty. Unknown Qing painter, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Fan_Kuai.jpg)
- `portraits/guan_yu.jpg` — Guan Yu: Guan Yu, from the Ming Sancai Tuhui. Wang Qi, Sancai Tuhui, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Guanyu_in_Sancai_Tuhui.png)
- `portraits/zhao_yun.jpg` — Zhao Yun: Zhao Yun, from a Qing edition of Romance of the Three Kingdoms. Unknown Qing illustrator, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:ZhaoYun.jpg)
- `portraits/lu_bu.jpg` — Lü Bu: Lü Bu, from a Qing edition of Romance of the Three Kingdoms. Unknown Qing illustrator, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:L%C3%BC_Bu_Portrait.jpg)
- `portraits/cao_cao.jpg` — Cao Cao: Cao Cao, from the Sancai Tuhui. Wang Qi, Sancai Tuhui, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Cao_Cao_scth.jpg)
- `portraits/sun_quan.jpg` — Sun Quan: Sun Quan, from the Thirteen Emperors scroll attributed to Yan Liben (Tang). Attributed to Yan Liben, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Sun_Quan_Tang.jpg)
- `portraits/zhou_yu.jpg` — Zhou Yu: Zhou Yu, from a Qing edition of Romance of the Three Kingdoms. Unknown Qing illustrator, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:ZhouYu.jpg)
- `portraits/liu_bei.jpg` — Liu Bei: Liu Bei, from the Thirteen Emperors scroll attributed to Yan Liben (Tang). Attributed to Yan Liben, Public domain, [Commons](https://commons.wikimedia.org/wiki/File:Liu_Bei_Tang.jpg)

## UI icons

The menu, buff, NPC-role and event icons in `icons/ui/*.svg` are from [game-icons.net](https://game-icons.net)
(CC BY 3.0), taken unchanged from the `@iconify-json/game-icons` package and named after the game-icons icon.
