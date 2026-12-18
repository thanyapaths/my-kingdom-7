import type { CharacterSummary } from "@mk7/shared";
import { ApiError, type Api } from "../api.ts";
import { errorText, getLocale, setLocale, t } from "../i18n.ts";
import { h, mount } from "./dom.ts";

export interface Nav {
  toAuth(mode?: AuthMode, notice?: string): void;
  toCharacters(): void;
  toGame(character: CharacterSummary): void;
  toSandbox(): void;
}

export type AuthMode = "login" | "register" | "forgot" | "reset" | "privacy";

function errMsg(e: unknown) {
  return e instanceof ApiError ? errorText(e.code, e.extra) : t("error.unknown");
}

function langButton(rerender: () => void) {
  return h(
    "button",
    {
      class: "link lang",
      type: "button",
      onclick: () => {
        setLocale(getLocale() === "th" ? "en" : "th");
        rerender();
      },
    },
    t("lang.switch"),
  );
}

function field(label: string, input: HTMLInputElement, hint?: string) {
  return h("label", { class: "field" }, h("span", {}, label), input, hint ? h("small", {}, hint) : null);
}

/** One handler wrapper for forms: disables the button, shows errors inline. */
function formHandler(form: HTMLFormElement, status: HTMLElement, run: () => Promise<void>) {
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = form.querySelector("button[type=submit]") as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    status.className = "status";
    status.textContent = "";
    try {
      await run();
    } catch (e) {
      status.className = "status error";
      status.textContent = errMsg(e);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

export function renderAuth(
  root: HTMLElement,
  api: Api,
  nav: Nav,
  mode: AuthMode,
  notice = "",
  resetToken = "",
) {
  const rerender = () => renderAuth(root, api, nav, mode, notice, resetToken);
  const go = (m: AuthMode, n = "") => renderAuth(root, api, nav, m, n, resetToken);
  const status = h("p", { class: notice ? "status ok" : "status", role: "status" }, notice);
  const email = h("input", {
    type: "email",
    name: "email",
    autocomplete: "email",
    required: true,
    maxlength: 254,
  });
  const password = h("input", {
    type: "password",
    name: "password",
    required: true,
    minlength: mode === "login" ? 1 : 8,
    maxlength: 128,
    autocomplete: mode === "login" ? "current-password" : "new-password",
  });
  let form: HTMLFormElement;

  if (mode === "privacy") {
    mount(
      root,
      h(
        "div",
        { class: "panel" },
        langButton(rerender),
        h("h2", {}, t("privacy.title")),
        h("p", {}, t("privacy.body")),
        h("button", { class: "link", type: "button", onclick: () => go("register") }, t("auth.backToLogin")),
      ),
    );
    return;
  }

  if (mode === "login") {
    form = h(
      "form",
      {},
      field(t("auth.email"), email),
      field(t("auth.password"), password),
      h("button", { type: "submit" }, t("auth.login")),
    );
    formHandler(form, status, async () => {
      await api.login(email.value, password.value);
      nav.toCharacters();
    });
  } else if (mode === "register") {
    const terms = h("input", { type: "checkbox", name: "terms", required: true });
    form = h(
      "form",
      {},
      field(t("auth.email"), email),
      field(t("auth.password"), password, t("auth.passwordHint")),
      h("label", { class: "check" }, terms, h("span", {}, t("auth.acceptTerms"))),
      h("button", { class: "link", type: "button", onclick: () => go("privacy") }, t("auth.privacyLink")),
      h("button", { type: "submit" }, t("auth.register")),
    );
    formHandler(form, status, async () => {
      await api.register(email.value, password.value, terms.checked);
      nav.toCharacters();
    });
  } else if (mode === "forgot") {
    form = h("form", {}, field(t("auth.email"), email), h("button", { type: "submit" }, t("auth.sendReset")));
    formHandler(form, status, async () => {
      await api.forgotPassword(email.value);
      status.className = "status ok";
      status.textContent = t("auth.resetSent");
    });
  } else {
    form = h(
      "form",
      {},
      h("h3", {}, t("auth.resetTitle")),
      field(t("auth.newPassword"), password, t("auth.passwordHint")),
      h("button", { type: "submit" }, t("auth.resetTitle")),
    );
    formHandler(form, status, async () => {
      await api.resetPassword(resetToken, password.value);
      history.replaceState(null, "", location.pathname);
      go("login", t("auth.resetDone"));
    });
  }

  const links = h(
    "div",
    { class: "links" },
    mode !== "login"
      ? h(
          "button",
          { class: "link", type: "button", onclick: () => go("login") },
          mode === "register" ? t("auth.haveAccount") : t("auth.backToLogin"),
        )
      : null,
    mode === "login"
      ? h("button", { class: "link", type: "button", onclick: () => go("register") }, t("auth.noAccount"))
      : null,
    mode === "login"
      ? h("button", { class: "link", type: "button", onclick: () => go("forgot") }, t("auth.forgot"))
      : null,
    h("button", { class: "link", type: "button", onclick: () => nav.toSandbox() }, t("game.sandbox")),
  );

  mount(
    root,
    h(
      "div",
      { class: "panel" },
      langButton(rerender),
      h("h1", {}, t("game.title")),
      h("p", { class: "tagline" }, t("game.tagline")),
      form,
      status,
      links,
    ),
  );
}

/** Two-step confirm without window.confirm(): the first click arms the button. */
function confirmButton(label: string, confirmLabel: string, action: () => Promise<void>, cls = "danger") {
  let armed = false;
  const btn = h("button", { class: cls, type: "button" }, label);
  btn.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      btn.textContent = confirmLabel;
      setTimeout(() => {
        armed = false;
        btn.textContent = label;
      }, 4000);
      return;
    }
    btn.disabled = true;
    await action();
  });
  return btn;
}

export async function renderCharacters(root: HTMLElement, api: Api, nav: Nav) {
  const status = h("p", { class: "status", role: "status" });
  const showError = (e: unknown) => {
    status.className = "status error";
    status.textContent = errMsg(e);
  };
  let data: Awaited<ReturnType<Api["listCharacters"]>>;
  try {
    data = await api.listCharacters();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return nav.toAuth("login", errMsg(e));
    mount(root, h("div", { class: "panel" }, h("p", { class: "status error" }, errMsg(e))));
    return;
  }

  const list = h("ul", { class: "chars" });
  if (data.characters.length === 0) list.append(h("li", { class: "empty" }, t("chars.empty")));
  for (const c of data.characters) {
    list.append(
      h(
        "li",
        {},
        h(
          "div",
          { class: "who" },
          h("strong", {}, c.name),
          h("span", {}, `${t("chars.level", { level: c.level })} · ${c.school ?? t("chars.recruit")}`),
        ),
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              try {
                const sel = await api.selectCharacter(c.id);
                nav.toGame(sel.character);
              } catch (e) {
                showError(e);
              }
            },
          },
          t("chars.enter"),
        ),
        confirmButton(t("chars.delete"), t("chars.confirmDelete"), async () => {
          try {
            await api.deleteCharacter(c.id);
          } catch (e) {
            showError(e);
          }
          void renderCharacters(root, api, nav);
        }),
      ),
    );
  }

  const name = h("input", {
    name: "name",
    required: true,
    minlength: 2,
    maxlength: 16,
    pattern: "[\\u0E00-\\u0E7Fa-zA-Z0-9]+",
  });
  const create = h(
    "form",
    { class: "create" },
    field(t("chars.name"), name, t("chars.nameHint")),
    h("button", { type: "submit" }, t("chars.create")),
  );
  formHandler(create, status, async () => {
    await api.createCharacter(name.value.trim());
    void renderCharacters(root, api, nav);
  });

  mount(
    root,
    h(
      "div",
      { class: "panel wide" },
      langButton(() => void renderCharacters(root, api, nav)),
      h(
        "h2",
        {},
        t("chars.title"),
        " ",
        h("small", {}, t("chars.slots", { used: data.characters.length, max: data.maxCharacters })),
      ),
      list,
      data.characters.length < data.maxCharacters ? create : null,
      status,
      h(
        "div",
        { class: "links" },
        h(
          "button",
          {
            class: "link",
            type: "button",
            onclick: async () => {
              await api.logout();
              nav.toAuth("login");
            },
          },
          t("auth.logout"),
        ),
        confirmButton(
          t("account.deleteRequest"),
          t("account.deleteConfirm"),
          async () => {
            try {
              await api.requestAccountDeletion();
              nav.toAuth("login");
            } catch (e) {
              showError(e);
            }
          },
          "link danger",
        ),
      ),
    ),
  );
}
