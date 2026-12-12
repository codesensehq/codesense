// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import { afterEach, expect, it, vi } from "vitest";

// A fake engine: one agent present at a time, each change answered with the whole snapshot.
const engine = vi.hoisted(() => ({
  byRole: {} as Record<string, { present: boolean; hidden: boolean }>,
}));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  presenceControlSet: vi.fn(async (role: string, patch: { present?: boolean }) => {
    if (patch.present)
      for (const other of Object.keys(engine.byRole))
        engine.byRole[other] = { ...engine.byRole[other]!, present: false };
    const now = engine.byRole[role] ?? { present: false, hidden: false };
    engine.byRole[role] = { ...now, ...patch };
    return { byRole: { ...engine.byRole } };
  }),
}));

import { presenceControlOf, resetPresenceControlsForTests } from "../lib/presence-control";
import { PresenceToggle } from "./presence-toggle";

afterEach(() => {
  resetPresenceControlsForTests();
  engine.byRole = {};
});

it("lets the agent use the person's apps, then takes it back, as its face menu does", async () => {
  render(<PresenceToggle role="role:coordinator" name="Coordinator" />);
  const off = screen.getByRole("button", { name: "Let Coordinator use my apps" });
  expect(off.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(off);
  const on = screen.getByRole("button", { name: "Take it back" });
  expect(on.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(engine.byRole["role:coordinator"]?.present).toBe(true));
  fireEvent.click(on);
  await waitFor(() => expect(presenceControlOf({ role: "role:coordinator" }).present).toBe(false));
  expect(screen.getByRole("button", { name: "Let Coordinator use my apps" })).toBeTruthy();
});

it("one agent at a time: letting a second one in takes the first back", async () => {
  render(
    <>
      <PresenceToggle role="role:atlas" name="Atlas" />
      <PresenceToggle role="role:kit" name="Kit" />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Let Atlas use my apps" }));
  fireEvent.click(screen.getByRole("button", { name: "Let Kit use my apps" }));
  await waitFor(() => expect(engine.byRole["role:kit"]?.present).toBe(true));
  expect(presenceControlOf({ role: "role:atlas" }).present).toBe(false);
  expect(screen.getByRole("button", { name: "Let Atlas use my apps" })).toBeTruthy();
});
