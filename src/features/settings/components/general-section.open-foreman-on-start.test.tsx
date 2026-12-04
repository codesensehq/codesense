// SPDX-License-Identifier: MIT
/**
 * The "Open the Foreman when CodeSense starts" row: On/Off, default On, writing
 * `updateSettings({ openForemanOnStart })`. With tiles on every start opens the Foreman
 * workspace, so the row is hidden.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { useViewerStore } from "@/shared/stores/viewer-store";

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "system", setTheme: vi.fn() }),
}));
vi.mock("@/tauri/commands", () => ({
  readDashboardProfile: vi.fn(async () => null),
  writeDashboardProfile: vi.fn(async (_org, profile) => profile),
  detectTools: vi.fn().mockResolvedValue({ editors: [], terminals: [] }),
  checkForUpdate: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("0.0.0-test"),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/app/update-toast", () => ({ runUpdateCheck: vi.fn() }));
const flags = vi.hoisted(() => ({ tiles: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flags.tiles }));

import { GeneralSection } from "./general-section";

describe("GeneralSection — open the Foreman when CodeSense starts", () => {
  beforeEach(() => {
    flags.tiles = false;
    useViewerStore.setState({
      settings: { ...useViewerStore.getState().settings, openForemanOnStart: undefined },
    });
  });

  it("is found by 'foreman', defaults On, and writes the chosen value", async () => {
    render(<GeneralSection query="foreman" />);
    expect(await screen.findByText("Open the Foreman when CodeSense starts")).toBeInTheDocument();
    expect(screen.getByTestId("settings-open-foreman-on-start-on")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByTestId("settings-open-foreman-on-start-off"));
    expect(useViewerStore.getState().settings.openForemanOnStart).toBe(false);
    fireEvent.click(screen.getByTestId("settings-open-foreman-on-start-on"));
    expect(useViewerStore.getState().settings.openForemanOnStart).toBe(true);
  });

  it("is hidden with tiles on, where every start opens the Foreman workspace", async () => {
    flags.tiles = true;
    render(<GeneralSection query="foreman" />);
    await waitFor(() =>
      expect(screen.queryByTestId("settings-open-foreman-on-start-on")).not.toBeInTheDocument(),
    );
    await new Promise((r) => setTimeout(r));
    expect(screen.queryByText("Open the Foreman when CodeSense starts")).not.toBeInTheDocument();
  });
});
