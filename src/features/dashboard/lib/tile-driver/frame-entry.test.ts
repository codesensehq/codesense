// SPDX-License-Identifier: MIT
import { afterEach, expect, it } from "vitest";

import { drawHighlight } from "./frame-entry";
import { OVERLAY_ATTR } from "./snapshot";

afterEach(() => {
  document.body.innerHTML = "";
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

it("keeps the outline on its element as it moves (a scroll, a reflow), every frame", async () => {
  const field = document.createElement("input");
  document.body.append(field);
  let top = 300;
  field.getBoundingClientRect = () =>
    ({ left: 40, top, width: 120, height: 24, right: 160, bottom: top + 24 }) as DOMRect;
  const remove = drawHighlight(field);
  const box = document.querySelector<HTMLElement>(`[${OVERLAY_ATTR}]`)!;
  expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual([
    "37px",
    "297px",
    "126px",
    "30px",
  ]);
  // The page scrolls by 180: the outline goes with the field.
  top = 120;
  await nextFrame();
  await nextFrame();
  expect(box.style.top).toBe("117px");
  remove();
});
