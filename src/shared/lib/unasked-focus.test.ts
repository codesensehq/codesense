// SPDX-License-Identifier: MIT
import { afterEach, expect, it } from "vitest";
import { asAgent, deferOrigin, mayTakeFocus, unasked } from "./unasked-focus";

afterEach(() => document.body.replaceChildren());

function typingIn(id: string) {
  const place = document.body.appendChild(document.createElement("div"));
  place.id = id;
  const input = place.appendChild(document.createElement("input"));
  input.focus();
  return place;
}

it("lets the person's own move land anywhere", () => {
  typingIn("chat");
  expect(mayTakeFocus(() => false)).toBe(true);
});

it("lets an agent's move land only where the keyboard is free or already is", () => {
  const chat = typingIn("chat");
  const inside = () => chat.contains(document.activeElement);
  expect(asAgent(() => mayTakeFocus(() => false))).toBe(false);
  expect(asAgent(() => mayTakeFocus(inside))).toBe(true);
  (document.activeElement as HTMLElement).blur();
  expect(asAgent(() => mayTakeFocus(() => false))).toBe(true);
});

it("carries the agent's origin into work it defers", async () => {
  typingIn("chat");
  const later = asAgent(() => deferOrigin());
  expect(unasked()).toBe(false);
  await Promise.resolve();
  expect(later(() => mayTakeFocus(() => false))).toBe(false);
  expect(deferOrigin()(() => mayTakeFocus(() => false))).toBe(true);
});
