import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import type { Locale } from "@mk7/shared";

type Key = keyof typeof th;
const tables: Record<Locale, Record<Key, string>> = { th, en };

let locale: Locale = (localStorage.getItem("mk7.locale") as Locale | null) ?? "th";

export function getLocale(): Locale {
  return locale;
}

export function setLocale(l: Locale) {
  locale = l;
  localStorage.setItem("mk7.locale", l);
  document.documentElement.lang = l;
}

/** Translate a key; `{name}` placeholders are filled from vars. Unknown keys fall back to the key itself. */
export function t(key: string, vars: Record<string, string | number> = {}): string {
  const raw =
    (tables[locale] as Record<string, string>)[key] ?? (tables.th as Record<string, string>)[key] ?? key;
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}

/** Map an API error code to a message. */
export function errorText(code: string, extra: Record<string, unknown> = {}): string {
  if (code === "account_locked") {
    const minutes = Math.max(1, Math.ceil(Number(extra.retryAfterSeconds ?? 60) / 60));
    return t("error.account_locked", { minutes });
  }
  const key = `error.${code}`;
  const text = t(key);
  return text === key ? t("error.unknown") : text;
}
