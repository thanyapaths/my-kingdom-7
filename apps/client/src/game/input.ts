/** Keyboard state → movement intent. Only directions leave the client (GAME_SPEC 0.1). */
export class Input {
  private keys = new Set<string>();
  private handlers: Array<[string, (e: KeyboardEvent) => void]> = [];

  constructor(private onKey: (key: string) => void) {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
      const k = e.key.toLowerCase();
      if (!this.keys.has(k)) this.onKey(k);
      this.keys.add(k);
    };
    const up = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    const blur = () => this.keys.clear();
    this.handlers = [
      ["keydown", down],
      ["keyup", up],
    ];
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    this.dispose = () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }

  dispose: () => void;

  /** Screen-relative direction: right (+x) and up (+y), each in [-1, 1]. */
  axes(): { right: number; up: number } {
    const k = this.keys;
    const right = (k.has("d") || k.has("arrowright") ? 1 : 0) - (k.has("a") || k.has("arrowleft") ? 1 : 0);
    const up = (k.has("w") || k.has("arrowup") ? 1 : 0) - (k.has("s") || k.has("arrowdown") ? 1 : 0);
    return { right, up };
  }
}
