/**
 * GAME_SPEC 3.6 — the payment gateway adapter. Every gateway (Opn Payments / Omise, 2C2P, Stripe, … — chosen before
 * launch, GAME_SPEC 13) implements this interface; the rest of the server only sees PaymentEvent.
 * TODO(GAME_SPEC 13): the real provider, its keys (.env only) and its webhook signature scheme.
 */

export interface CheckoutRequest {
  orderId: string;
  /** Minor units (satang for THB). */
  amount: number;
  currency: string;
  description: string;
}

export interface CheckoutSession {
  /** The provider's reference for this checkout / charge. */
  providerRef: string;
  /** Payment page or QR payload for the player; null when the provider has none (the mock). */
  checkoutUrl: string | null;
}

export type PaymentEventType = "payment.succeeded" | "payment.failed" | "payment.refunded";

/** A webhook after its signature was verified, in provider-neutral form. */
export interface PaymentEvent {
  eventId: string;
  type: PaymentEventType;
  orderId: string;
  /** The provider's transaction id (unique per real payment). */
  providerTxnId: string;
  amount: number;
  currency: string;
}

export type Headers = Record<string, string | string[] | undefined>;

export interface PaymentProvider {
  readonly name: string;
  createCheckout(req: CheckoutRequest): Promise<CheckoutSession>;
  /**
   * Verify the webhook signature (and timestamp, where the provider signs one) over the raw request body, then parse
   * it. Throws WebhookRejected for anything that is not a genuine, fresh event.
   */
  parseWebhook(rawBody: string, headers: Headers): PaymentEvent;
}

export class WebhookRejected extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
