// SPDX-License-Identifier: MIT
/**
 * The "Bottom slot" row: the bottom panel's mode, Pushes main up | Opens over main, default over
 * main with nothing saved, written through the panel behaviour module.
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

const checked = (value: "push" | "over") =>
  screen.getByTestId(`settings-panel-mode-bottom-${value}`).getAttribute("aria-checked");

describe("GeneralSection — the bottom panel's mode", () => {
  beforeEach(() =>
    useViewerStore.setState((s) => ({ settings: { ...s.settings, panels: undefined } })),
  );

  it("is found by 'overlay', defaults to over main, and writes the chosen mode", () => {
    render(<GeneralSection query="overlay" />);
    expect(screen.getByText("Bottom slot")).toBeInTheDocument();
    expect(screen.getByTestId("settings-panel-mode-bottom-push")).toHaveTextContent(
      "Pushes main up",
    );
    expect(checked("over")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-panel-mode-bottom-push"));
    expect(useViewerStore.getState().settings.panels).toEqual({ bottom: { mode: "push" } });
    expect(checked("push")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-panel-mode-bottom-over"));
    expect(useViewerStore.getState().settings.panels).toEqual({ bottom: { mode: "over" } });
  });

  it("shows a saved push", () => {
    useViewerStore.setState((s) => ({
      settings: { ...s.settings, panels: { bottom: { mode: "push" } } },
    }));
    render(<GeneralSection query="bottom slot" />);
    expect(checked("push")).toBe("true");
  });
});
