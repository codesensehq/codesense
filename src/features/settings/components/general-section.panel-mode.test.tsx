// SPDX-License-Identifier: MIT
/**
 * The "Bottom slot" row: the bottom panel's mode, Pushes main up | Opens over main, default pushing
 * main with nothing saved, written through the panel behaviour module; off, with its reason, while
 * the bottom isn't a workspace slot.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
  beforeEach(() => {
    useViewerStore.setState((s) => ({ settings: { ...s.settings, panels: undefined } }));
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
  });
  afterEach(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));

  it("is found by 'overlay', defaults to pushing main, and writes the chosen mode", () => {
    render(<GeneralSection query="overlay" />);
    expect(screen.getByText("Bottom slot")).toBeInTheDocument();
    expect(screen.getByTestId("settings-panel-mode-bottom-push")).toHaveTextContent(
      "Pushes main up",
    );
    expect(checked("push")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-panel-mode-bottom-over"));
    expect(useViewerStore.getState().settings.panels).toEqual({ bottom: { mode: "over" } });
    expect(checked("over")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-panel-mode-bottom-push"));
    expect(useViewerStore.getState().settings.panels).toEqual({ bottom: { mode: "push" } });
  });

  it("shows a saved over", () => {
    useViewerStore.setState((s) => ({
      settings: { ...s.settings, panels: { bottom: { mode: "over" } } },
    }));
    render(<GeneralSection query="bottom slot" />);
    expect(checked("over")).toBe("true");
  });

  it("is off with its reason while the bottom isn't a workspace slot, as ⌘K's switch is", () => {
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    render(<GeneralSection query="bottom slot" />);
    const group = screen.getByTestId("settings-panel-mode-bottom");
    expect(group).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Applies while the bottom is a workspace slot.")).toBeInTheDocument();
    expect(checked("push")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-panel-mode-bottom-over"));
    expect(useViewerStore.getState().settings.panels).toBeUndefined();
  });
});

describe("GeneralSection — the right panel's mode", () => {
  const rightChecked = (value: "push" | "over") =>
    screen.getByTestId(`settings-panel-mode-right-${value}`).getAttribute("aria-checked");
  beforeEach(() => {
    useViewerStore.setState((s) => ({ settings: { ...s.settings, panels: undefined } }));
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
  });
  afterEach(() => {
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });

  it("defaults to pushing main aside and writes the chosen mode", () => {
    render(<GeneralSection query="right panel" />);
    expect(screen.getByText("Right panel")).toBeInTheDocument();
    expect(rightChecked("push")).toBe("true");
    fireEvent.click(screen.getByTestId("settings-panel-mode-right-over"));
    expect(useViewerStore.getState().settings.panels).toEqual({ right: { mode: "over" } });
    expect(rightChecked("over")).toBe("true");
  });

  it("is off with its reason while the right isn't a workspace slot", () => {
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    render(<GeneralSection query="right panel" />);
    expect(screen.getByTestId("settings-panel-mode-right")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByText("Applies while the right is a workspace slot.")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("settings-panel-mode-right-over"));
    expect(useViewerStore.getState().settings.panels).toBeUndefined();
  });
});
