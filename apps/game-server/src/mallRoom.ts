import type { ClientMessages, MallResultMsg, TopupCreditedMsg, WalletEvent } from "@mk7/shared";
import type { z } from "zod";
import type { ExpBoost, MallStore } from "./mall.ts";

/**
 * GAME_SPEC 3.5 / 3.6 — the Item Mall side of a WorldRoom (phase 7): message handlers, the EXP elixir boost kept in
 * memory for the kill-EXP rate, and top-up notifications from the api-server (Redis → room → "topupCredited").
 * Every balance change is a MallStore transaction; this class only routes and refreshes state.
 */

export interface MallOwner {
  client: { sessionId: string; send(type: string, message?: unknown): void };
  player: { id: string; characterId: string };
}

export interface MallHost {
  now(): number;
  sendInventory(owner: MallOwner): Promise<void>;
  /** Settle a running bot before a bot-time purchase reads the stored seconds. */
  settleBot(owner: MallOwner): void;
  /** Bot seconds bought: the room adds them to its in-memory edict balance and sends "bot". */
  botSecondsAdded(owner: MallOwner, seconds: number): void;
  /** Jade, bound jade or the barracks changed outside follower requests: refresh the barracks window. */
  followersChanged(owner: MallOwner): Promise<void>;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

type MallMsgType = "mallOpen" | "mallBuy" | "claimMonthly";
export const MALL_MESSAGES: readonly MallMsgType[] = ["mallOpen", "mallBuy", "claimMonthly"];
export type MallHandlers = {
  [K in MallMsgType]: (s: MallOwner, msg: z.infer<(typeof ClientMessages)[K]>) => void | Promise<void>;
};

export function delegateMallHandlers(get: () => MallController): MallHandlers {
  return Object.fromEntries(
    MALL_MESSAGES.map((k) => [
      k,
      (s: MallOwner, m: unknown) =>
        (get().handlers[k] as (s: MallOwner, m: unknown) => void | Promise<void>)(s, m),
    ]),
  ) as MallHandlers;
}

export class MallController {
  /** characterId → running EXP elixir. */
  private readonly boosts = new Map<string, ExpBoost>();

  constructor(
    private readonly host: MallHost,
    readonly store: MallStore,
  ) {}

  async join(owner: MallOwner): Promise<void> {
    const boost = await this.store.expBoost(owner.player.characterId);
    if (boost && boost.until > this.host.now()) {
      this.boosts.set(owner.player.characterId, boost);
      // A boost still running from an earlier session: the HUD shows it again (no "used" toast).
      owner.client.send("expBoost", { ...boost, resumed: true });
    }
    await this.sendWallet(owner);
  }

  leave(characterId: string) {
    this.boosts.delete(characterId);
  }

  /** Kill-EXP multiplier from an EXP elixir (1 when none is running). */
  expMultiplier(characterId: string, now = this.host.now()): number {
    const b = this.boosts.get(characterId);
    if (!b) return 1;
    if (now >= b.until) {
      this.boosts.delete(characterId);
      return 1;
    }
    return b.multiplier;
  }

  async sendWallet(owner: MallOwner) {
    owner.client.send("wallet", await this.store.wallet(owner.player.characterId));
  }

  async sendState(owner: MallOwner) {
    owner.client.send("mall", await this.store.state(owner.player.characterId, this.host.now()));
  }

  private fail(owner: MallOwner, code: string) {
    owner.client.send("error", { code });
  }

  readonly handlers: MallHandlers = {
    mallOpen: (s) => this.sendState(s),
    mallBuy: async (s, m) => {
      if (this.store.product(m.productId)?.effect.kind === "bot_seconds") this.host.settleBot(s);
      const r = await this.store.buy(s.player.characterId, m, this.host.now());
      if (!r.ok) {
        this.fail(s, r.reason);
        // Let the window re-enable its button for this key.
        s.client.send("mallFailed", { idempotencyKey: m.idempotencyKey, code: r.reason });
        return;
      }
      const { result, changed } = r.value;
      const msg: MallResultMsg = result;
      s.client.send("mallResult", msg);
      if (changed.botSeconds > 0) this.host.botSecondsAdded(s, changed.botSeconds);
      if (changed.inventory) await this.host.sendInventory(s);
      await this.sendState(s);
      await this.sendWallet(s);
      await this.host.followersChanged(s);
    },
    claimMonthly: async (s) => {
      const r = await this.store.claimMonthly(s.player.characterId, this.host.now());
      if (!r.ok) return this.fail(s, r.reason);
      s.client.send("monthlyClaimed", r.value);
      await this.sendState(s);
      await this.sendWallet(s);
      await this.host.followersChanged(s);
    },
  };

  /** useItem on an EXP elixir is handled here (one transaction with its boost); false for any other item. */
  async tryUse(owner: MallOwner, itemInstanceId: string): Promise<boolean> {
    if (!(await this.store.isElixir(owner.player.characterId, itemInstanceId))) return false;
    const r = await this.store.useExpElixir(owner.player.characterId, itemInstanceId, this.host.now());
    if (!r.ok) {
      this.fail(owner, r.reason);
      return true;
    }
    this.boosts.set(owner.player.characterId, r.value);
    owner.client.send("expBoost", r.value);
    await this.host.sendInventory(owner);
    return true;
  }

  /** A paid (or refunded) top-up for this character arrived from the api-server. */
  async walletEvent(owner: MallOwner, ev: WalletEvent) {
    if (ev.kind === "topup") {
      const msg: TopupCreditedMsg = {
        orderId: ev.orderId,
        packageId: ev.packageId,
        jade: ev.jade,
        bonusJade: ev.bonusJade,
        monthly: ev.monthly,
      };
      owner.client.send("topupCredited", msg);
    }
    await this.sendWallet(owner);
    await this.host.followersChanged(owner);
  }
}
