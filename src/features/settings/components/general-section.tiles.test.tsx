// SPDX-License-Identifier: MIT
/**
 * The "Tiles" row: On/Off, default On with no saved value, showing a saved Off, and writing
 * `updateSettings({ tiles })`, which the app reads at the next launch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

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

import { GeneralSection } from "./general-section";

const setTiles = (tiles: boolean | undefined) =>
  useViewerStore.setState({ settings: { ...useViewerStore.getState().settings, tiles } });
const checked = (value: "on" | "off") =>
  screen.getByTestId(`settings-tiles-${value}`).getAttribute("aria-checked");

describe("GeneralSection — tiles", () => {
  beforeEach(() => setTiles(undefined));

  it("is found by 'tiles', defaults On, and writes the chosen value", () => {
    render(<GeneralSection query="tiles" />);
    expect(screen.getByText("Tiles (workspaces with tiles)")).toBeInTheDocument();
    expect(screen.getByText(/next time you open CodeSense/)).toBeInTheDocument();
    expect(checked("on")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-tiles-off"));
    expect(useViewerStore.getState().settings.tiles).toBe(false);
    fireEvent.click(screen.getByTestId("settings-tiles-on"));
    expect(useViewerStore.getState().settings.tiles).toBe(true);
  });

  it("shows a saved Off", () => {
    setTiles(false);
    render(<GeneralSection query="tiles" />);
    expect(checked("off")).toBe("true");
  });
});
