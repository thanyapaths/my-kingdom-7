import { afterEach, describe, expect, it } from "vitest";
import { clampSpot, makeDraggable } from "../src/ui/game/drag.ts";

describe("draggable windows", () => {
  afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
  });

  it("keeps a window reachable on screen", () => {
    expect(clampSpot({ x: 100, y: 50 }, 600, 40, 1280, 720)).toEqual({ x: 100, y: 50 });
    expect(clampSpot({ x: -900, y: -20 }, 600, 40, 1280, 720)).toEqual({ x: 48 - 600, y: 0 });
    expect(clampSpot({ x: 5000, y: 5000 }, 600, 40, 1280, 720)).toEqual({ x: 1280 - 48, y: 720 - 40 });
  });

  it("moves by the header, remembers the spot and resets on double-click", () => {
    const win = document.createElement("section");
    const head = document.createElement("header");
    const close = document.createElement("button");
    head.append(close);
    win.append(head);
    document.body.append(win);
    // jsdom has no PointerEvent: a MouseEvent with a pointerId stands in for it.
    const ptr = (type: string, x: number, y: number, target: Element = head) => {
      const e = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperty(e, "pointerId", { value: 1 });
      target.dispatchEvent(e);
    };
    makeDraggable(win, head, "test");
    // A press on the close button never starts a drag.
    ptr("pointerdown", 10, 10, close);
    ptr("pointermove", 200, 200);
    expect(win.style.left).toBe("");
    ptr("pointerdown", 10, 10);
    ptr("pointermove", 110, 60);
    ptr("pointerup", 110, 60);
    expect(win.style.left).toBe("100px");
    expect(win.style.top).toBe("50px");
    expect(JSON.parse(localStorage.getItem("mk7.win.test")!)).toEqual({ x: 100, y: 50 });

    // A second window with the same id opens where the first was left.
    const again = document.createElement("section");
    const head2 = document.createElement("header");
    again.append(head2);
    document.body.append(again);
    makeDraggable(again, head2, "test").place();
    expect(again.style.left).toBe("100px");

    head.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(win.style.left).toBe("");
    expect(localStorage.getItem("mk7.win.test")).toBeNull();
  });
});
