// SPDX-License-Identifier: MIT
import { publishPolicyFixture } from "@/test/prefs-policy-fixture";
import { applyFieldPatch } from "@/shared/lib/field-patch";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ raw: "{}" }));
vi.mock("@/tauri/commands", () => ({
  loadAppState: async () => state.raw,
  saveAppState: async (raw: string) => {
    state.raw = JSON.stringify(applyFieldPatch(JSON.parse(state.raw), JSON.parse(raw)));
    publishPolicyFixture(state.raw);
  },
}));
import { DashboardsSection } from "./dashboards-section";
afterEach(cleanup);
beforeEach(() => {
  state.raw = JSON.stringify({
    viewer: { preserve: true },
    dashboardPolicy: { preset: "open", perDashboard: { Board: { stopSession: "prompt-once" } } },
  });
  publishPolicyFixture(state.raw);
});
it("defaults open, documents both switches, and preserves per-dashboard overrides", async () => {
  render(<DashboardsSection />);
  const preset = screen.getByRole("combobox");
  await waitFor(() => expect(preset).not.toBeDisabled());
  expect(preset).toHaveValue("open");
  expect(screen.getByRole("checkbox", { name: "Confirm message actions" })).not.toBeChecked();
  fireEvent.change(preset, { target: { value: "team-safe" } });
  await waitFor(() => expect(JSON.parse(state.raw).dashboardPolicy.preset).toBe("team-safe"));
  expect(screen.getByRole("checkbox", { name: "Confirm team sends as you" })).toBeChecked();
  expect(JSON.parse(state.raw).dashboardPolicy.perDashboard.Board.stopSession).toBe("prompt-once");
  expect(JSON.parse(state.raw).viewer).toEqual({ preserve: true });
  // The store publishes inside the save, before `saving` clears; a click on a
  // still-disabled control is dropped, so wait for each save to settle.
  await waitFor(() => expect(preset).toBeEnabled());
  fireEvent.change(preset, { target: { value: "open" } });
  const confirmMessages = screen.getByRole("checkbox", { name: "Confirm message actions" });
  await waitFor(() => {
    expect(confirmMessages).not.toBeChecked();
    expect(confirmMessages).toBeEnabled();
  });
  fireEvent.click(confirmMessages);
  await waitFor(() =>
    expect(JSON.parse(state.raw).dashboardPolicy.switches.confirmMessageDestructive).toBe(true),
  );
  expect(JSON.parse(state.raw).dashboardPolicy.switches.confirmTeamSendAsYou).toBe(false);
});

it("says which actions the policy covers, in plain words", async () => {
  render(<DashboardsSection />);
  await waitFor(() => expect(screen.getByRole("combobox")).toBeEnabled());
  expect(
    screen.getByText(
      "Choose which actions dashboards, the Foreman thread and HTML messages can take without " +
        "asking you. Changes apply to the next action.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Open runs page actions without extra prompts. Team-safe blocks destructive and send " +
        "actions from messages, and asks before a dashboard stops, closes or launches an agent, " +
        "or sends to your team as you.",
    ),
  ).toBeInTheDocument();
});
