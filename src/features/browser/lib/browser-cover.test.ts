// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { appLayerOver, hideIfSlow, PICTURE_WAIT_MS } from "./browser-cover";

/** The page's stage at 0,100 (800 × 500), and one app layer of `html` at `box`. */
function setup(html: string, box: [number, number, number, number]) {
  document.body.innerHTML = `<div id="stage"></div>${html}`;
  const stage = document.getElementById("stage")!;
  const layer = document.body.lastElementChild as HTMLElement;
  const [x, y, w, h] = box;
  layer.getBoundingClientRect = () => new DOMRect(x, y, w, h);
  return { stage, page: new DOMRect(0, 100, 800, 500) };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("appLayerOver", () => {
  it("a menu, dialog or list over the page covers it", () => {
    for (const html of [
      '<div role="menu"></div>',
      '<div role="dialog"></div>',
      '<div role="listbox"></div>',
      '<div data-radix-popper-content-wrapper=""><div role="menu"></div></div>',
      // A confirm the person must answer, and a toast.
      '<div role="alertdialog"></div>',
      '<li data-sonner-toast=""></li>',
    ]) {
      const { stage, page } = setup(html, [40, 90, 200, 120]);
      expect(appLayerOver(page, stage), html).toBe(true);
    }
  });

  it("a tooltip over the page never covers it, so the page doesn't flash as the pointer moves", () => {
    const { stage, page } = setup(
      '<div data-radix-popper-content-wrapper=""><div role="tooltip">Reload</div></div>',
      [40, 90, 80, 24],
    );
    expect(appLayerOver(page, stage)).toBe(false);
  });

  it("a layer beside the page, or inside its own stage, doesn't cover it", () => {
    const beside = setup('<div role="menu"></div>', [0, 0, 200, 60]);
    expect(appLayerOver(beside.page, beside.stage)).toBe(false);
    document.body.innerHTML = '<div id="stage"><div role="listbox"></div></div>';
    const stage = document.getElementById("stage")!;
    stage.firstElementChild!.getBoundingClientRect = () => new DOMRect(10, 110, 100, 100);
    expect(appLayerOver(new DOMRect(0, 100, 800, 500), stage)).toBe(false);
  });
});

describe("hideIfSlow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a picture that never comes hides the page after the wait", async () => {
    vi.useFakeTimers();
    const hide = vi.fn();
    void hideIfSlow(new Promise<string>(() => {}), hide);
    await vi.advanceTimersByTimeAsync(PICTURE_WAIT_MS - 1);
    expect(hide).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(hide).toHaveBeenCalledOnce();
  });

  it("a picture in time never hides the page early, and a late one still counts", async () => {
    vi.useFakeTimers();
    const hide = vi.fn();
    await expect(hideIfSlow(Promise.resolve("pic"), hide)).resolves.toBe("pic");
    await vi.advanceTimersByTimeAsync(PICTURE_WAIT_MS * 2);
    expect(hide).not.toHaveBeenCalled();

    let send: (picture: string) => void = () => {};
    const late = hideIfSlow(new Promise<string>((resolve) => (send = resolve)), hide);
    await vi.advanceTimersByTimeAsync(PICTURE_WAIT_MS);
    send("late");
    await expect(late).resolves.toBe("late");
    expect(hide).toHaveBeenCalledOnce();
  });
});
