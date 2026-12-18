import ratesJson from "./data/rates.json" with { type: "json" };
import rateEventsJson from "./data/rate_events.json" with { type: "json" };
import gameConfigJson from "./data/game_config.json" with { type: "json" };
import mapsJson from "./data/maps.json" with { type: "json" };
import { GameConfigFile, MapsFile, RateEventsFile, RatesFile } from "./schemas/data.ts";

/**
 * Every data file is validated with its Zod schema when first loaded (GAME_SPEC 11).
 * A broken data file throws at server start instead of misbehaving at runtime.
 */
export function loadGameData() {
  return {
    rates: RatesFile.parse(ratesJson),
    rateEvents: RateEventsFile.parse(rateEventsJson),
    config: GameConfigFile.parse(gameConfigJson),
    maps: MapsFile.parse(mapsJson),
  };
}
export type GameData = ReturnType<typeof loadGameData>;

let cached: GameData | undefined;
export function gameData(): GameData {
  cached ??= loadGameData();
  return cached;
}
