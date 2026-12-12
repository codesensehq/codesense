// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";

import { letUse, presenceControlOf, resetPresenceControlsForTests } from "../lib/presence-control";
import { usePresenceFollow } from "../lib/presence-follow";
import { PresenceFaceMenu } from "./presence-face-menu";

const atlas = {
  role: "role:atlas",
  persona: { id: null, name: "Atlas", face: { kind: "mark", text: "A" } } as never,
  waiting: null,
};
const lark = { ...atlas, role: "role:lark" };

afterEach(() => resetPresenceControlsForTests());

it("lets the agent use the person's apps, takes it back, and hides its face", async () => {
  const user = userEvent.setup();
  render(<PresenceFaceMenu item={atlas} />);
  await user.click(screen.getByTestId("presence-face"));
  await user.click(screen.getByRole("menuitem", { name: "Let Atlas use my apps" }));
  expect(presenceControlOf(atlas).present).toBe(true);
  expect(screen.getByTestId("presence-face")).toHaveAttribute("data-present", "true");
  await user.click(screen.getByTestId("presence-face"));
  await user.click(screen.getByRole("menuitem", { name: "Take it back" }));
  expect(presenceControlOf(atlas).present).toBe(false);
  await user.click(screen.getByTestId("presence-face"));
  await user.click(screen.getByRole("menuitem", { name: "Hide Atlas" }));
  expect(presenceControlOf(atlas).hidden).toBe(true);
});

it("Take back all, from any face, ends every agent's use of the apps", async () => {
  const user = userEvent.setup();
  letUse(atlas);
  letUse(lark);
  render(<PresenceFaceMenu item={atlas} />);
  await user.click(screen.getByTestId("presence-face"));
  await user.click(screen.getByRole("menuitem", { name: "Take back all" }));
  expect(presenceControlOf(atlas).present).toBe(false);
  expect(presenceControlOf(lark).present).toBe(false);
});

it("a waiting agent's face says it needs you", () => {
  render(<PresenceFaceMenu item={{ ...atlas, waiting: { text: "approve" } as never }} />);
  expect(screen.getByTestId("presence-face")).toHaveAccessibleName("Atlas, needs you");
});

it("offers to follow an agent with a session, and to stop following it", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<PresenceFaceMenu item={atlas} />);
  await user.click(screen.getByTestId("presence-face"));
  // No session yet (a roster entry not running): nothing to follow.
  expect(screen.queryByRole("menuitem", { name: /Follow/ })).toBeNull();
  await user.keyboard("{Escape}");
  rerender(<PresenceFaceMenu item={{ ...atlas, session: "tab-atlas" }} />);
  await user.click(screen.getByTestId("presence-face"));
  await user.click(screen.getByRole("menuitem", { name: "Follow Atlas" }));
  expect(usePresenceFollow.getState().session).toBe("tab-atlas");
  await user.click(screen.getByTestId("presence-face"));
  await user.click(screen.getByRole("menuitem", { name: "Stop following" }));
  expect(usePresenceFollow.getState().session).toBeNull();
});
