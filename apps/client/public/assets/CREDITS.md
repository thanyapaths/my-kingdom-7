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

## UI icons

The menu, buff, NPC-role and event icons in `icons/ui/*.svg` are from [game-icons.net](https://game-icons.net)
(CC BY 3.0), taken unchanged from the `@iconify-json/game-icons` package and named after the game-icons icon.
