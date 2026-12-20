import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { itemIcon } from "./itemIcons.ts";
import type { ToastSpec } from "./logic.ts";

const MAX_VISIBLE = 7;

/** Short-lived messages (loot, gains, errors). The list is a polite live region for screen readers. */
export class Toasts {
  readonly el = h("ol", { class: "gui-toasts", "aria-live": "polite", "aria-relevant": "additions" });
  private timers = new Set<ReturnType<typeof setTimeout>>();

  push(spec: ToastSpec) {
    const cls = ["gui-toast", `gui-toast-${spec.kind}`];
    if (spec.grade) cls.push(`grade-${spec.grade}`);
    if (spec.rare) cls.push("rare");
    const li = h(
      "li",
      { class: cls.join(" ") },
      spec.itemId ? itemIcon(spec.itemId, "", spec.grade) : null,
      t(spec.key, spec.vars),
    );
    this.el.append(li);
    while (this.el.children.length > MAX_VISIBLE) this.el.firstElementChild?.remove();
    const ttl = spec.rare ? 7000 : spec.kind === "error" ? 5000 : 4000;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      li.classList.add("leaving");
      const done = setTimeout(() => {
        this.timers.delete(done);
        li.remove();
      }, 300);
      this.timers.add(done);
    }, ttl);
    this.timers.add(timer);
  }

  error(key: string) {
    this.push({ kind: "error", key, vars: {} });
  }

  dispose() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.el.remove();
  }
}
