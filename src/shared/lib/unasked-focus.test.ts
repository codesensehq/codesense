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

it("lets an agent's move land from the agent's own tile, and carries that tile into deferred work", async () => {
  const own = document.body.appendChild(document.createElement("div"));
  own.dataset.tileBody = "agent:acme:dev/coder";
  own.appendChild(document.createElement("input")).focus();
  expect(asAgent(() => mayTakeFocus(), "agent:acme:dev/coder")).toBe(true);
  expect(asAgent(() => mayTakeFocus(), "agent:acme:dev/other")).toBe(false);
  expect(asAgent(() => mayTakeFocus())).toBe(false);
  const later = asAgent(() => deferOrigin(), "agent:acme:dev/coder");
  await Promise.resolve();
  expect(later(() => mayTakeFocus())).toBe(true);
});
