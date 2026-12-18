import { describe, expect, it } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import { errorText, setLocale, t } from "../src/i18n.ts";

describe("locales", () => {
  it("th and en have the same keys", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(th).sort());
  });
  it("fills placeholders and maps API error codes", () => {
    setLocale("en");
    expect(t("chars.slots", { used: 1, max: 3 })).toBe("1/3 slots");
    expect(errorText("account_locked", { retryAfterSeconds: 600 })).toBe(
      "Too many failed attempts. Try again in 10 min.",
    );
    expect(errorText("something_new")).toBe(en["error.unknown"]);
    setLocale("th");
    expect(t("auth.login")).toBe("เข้าสู่ระบบ");
  });
});
