import type { AuthTokens, CharacterSummary, PaymentOrderView, TopupCatalog } from "@mk7/shared";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
const REFRESH_KEY = "mk7.refreshToken";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/**
 * REST client for api-server. The access token lives in memory only; the refresh token is kept in
 * localStorage so a reload stays logged in.
 * TODO(security review): move the refresh token to an httpOnly cookie once api and client share a domain.
 */
export class Api {
  private accessToken: string | null = null;
  private refreshing: Promise<boolean> | null = null;
  onLoggedOut: (reason: string) => void = () => {};

  get token() {
    return this.accessToken;
  }

  hasSession() {
    return !!localStorage.getItem(REFRESH_KEY);
  }

  private store(tokens: AuthTokens) {
    this.accessToken = tokens.accessToken;
    localStorage.setItem(REFRESH_KEY, tokens.refreshToken);
  }

  private clear() {
    this.accessToken = null;
    localStorage.removeItem(REFRESH_KEY);
  }

  private async raw(method: string, path: string, body?: unknown, auth = false): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth && this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    try {
      return await fetch(API_URL + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, "network");
    }
  }

  private async json<T>(res: Response): Promise<T> {
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const { error, ...extra } = data;
      throw new ApiError(res.status, typeof error === "string" ? error : "unknown", extra);
    }
    return data as T;
  }

  /** Authenticated request: refreshes the access token once on 401. */
  private async authed<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.accessToken && !(await this.refresh())) throw new ApiError(401, "unauthorized");
    let res = await this.raw(method, path, body, true);
    if (res.status === 401) {
      const code = (
        (await res
          .clone()
          .json()
          .catch(() => ({}))) as { error?: string }
      ).error;
      if (code === "session_replaced" || !(await this.refresh())) {
        this.clear();
        this.onLoggedOut(code ?? "unauthorized");
        throw new ApiError(401, code ?? "unauthorized");
      }
      res = await this.raw(method, path, body, true);
    }
    return this.json<T>(res);
  }

  refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      const refreshToken = localStorage.getItem(REFRESH_KEY);
      if (!refreshToken) return false;
      const res = await this.raw("POST", "/auth/refresh", { refreshToken });
      if (!res.ok) {
        this.clear();
        return false;
      }
      this.store(await res.json());
      return true;
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  async register(email: string, password: string, acceptTerms: boolean) {
    this.store(
      await this.json<AuthTokens>(await this.raw("POST", "/auth/register", { email, password, acceptTerms })),
    );
  }

  async login(email: string, password: string) {
    this.store(await this.json<AuthTokens>(await this.raw("POST", "/auth/login", { email, password })));
  }

  async logout() {
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    this.clear();
    if (refreshToken) await this.raw("POST", "/auth/logout", { refreshToken }).catch(() => undefined);
  }

  async forgotPassword(email: string) {
    await this.json(await this.raw("POST", "/auth/forgot-password", { email }));
  }

  async resetPassword(token: string, newPassword: string) {
    await this.json(await this.raw("POST", "/auth/reset-password", { token, newPassword }));
  }

  listCharacters() {
    return this.authed<{ characters: CharacterSummary[]; maxCharacters: number }>("GET", "/characters");
  }

  createCharacter(name: string) {
    return this.authed<CharacterSummary>("POST", "/characters", { name });
  }

  deleteCharacter(id: string) {
    return this.authed<void>("DELETE", `/characters/${id}`);
  }

  selectCharacter(id: string) {
    return this.authed<{ character: CharacterSummary; zoneId: string }>("POST", `/characters/${id}/select`);
  }

  // ── phase 7: top-up (GAME_SPEC 3.6). Jade is credited by the server after the gateway's webhook, never here. ──
  topupCatalog() {
    return this.authed<TopupCatalog>("GET", "/payments/packages");
  }

  createPaymentOrder(packageId: string, characterId: string) {
    return this.authed<PaymentOrderView>("POST", "/payments/orders", { packageId, characterId });
  }

  paymentOrder(id: string) {
    return this.authed<PaymentOrderView>("GET", `/payments/orders/${id}`);
  }

  /** Dev only (mock provider): the server signs and delivers the webhook the gateway would send. */
  simulatePayment(id: string) {
    return this.authed<{ ok: boolean; result: string }>("POST", `/payments/mock/orders/${id}/complete`, {});
  }
  // ── end phase 7 ──

  async requestAccountDeletion() {
    await this.authed<void>("POST", "/account/delete-request");
    this.clear();
  }
}
