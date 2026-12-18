import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { secondsUntil } from "./logic.ts";

/** Full-screen overlay while dead; the respawn button unlocks at `respawnAt` (server time, epoch ms). */
export class DeathOverlay {
  private readonly heading = h("h2", { id: "gui-death-title" });
  private readonly countdown = h("p", { class: "gui-death-count", role: "status" });
  private readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private respawnAt = 0;
  private dead = false;
  private pending = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly onRespawn: () => void) {
    this.button = h("button", { type: "button", class: "gui-respawn", onclick: () => this.respawn() });
    this.el = h(
      "div",
      { class: "gui-death", role: "alertdialog", "aria-labelledby": "gui-death-title", hidden: true },
      h("div", { class: "gui-death-box" }, this.heading, this.countdown, this.button),
    );
  }

  set(dead: boolean, respawnAt: number) {
    const wasDead = this.dead;
    this.dead = dead;
    this.respawnAt = respawnAt;
    this.pending = false;
    this.el.hidden = !dead;
    if (dead && !this.timer) this.timer = setInterval(() => this.render(), 250);
    if (!dead) this.stop();
    this.render();
    if (dead && !wasDead && !this.button.disabled) this.button.focus();
  }

  private respawn() {
    if (!this.dead || this.pending || secondsUntil(this.respawnAt, Date.now()) > 0) return;
    this.pending = true;
    this.onRespawn();
    this.render();
    // If the server refuses (it sends an error) let the player try again.
    setTimeout(() => {
      if (this.pending) {
        this.pending = false;
        this.render();
      }
    }, 2000);
  }

  render() {
    this.heading.textContent = t("death.title");
    if (!this.dead) return;
    const left = secondsUntil(this.respawnAt, Date.now());
    const wasDisabled = this.button.disabled;
    this.button.disabled = left > 0 || this.pending;
    setText(this.button, left > 0 ? t("death.respawnIn", { s: left }) : t("death.respawn"));
    setText(this.countdown, left > 0 ? t("death.wait", { s: left }) : t("death.ready"));
    if (wasDisabled && !this.button.disabled && !this.pending) this.button.focus();
  }

  private stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  dispose() {
    this.stop();
    this.el.remove();
  }
}

/** Only touch the DOM when the text changes, so live regions don't re-announce every tick. */
function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.textContent = text;
}
