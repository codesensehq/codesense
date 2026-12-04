// SPDX-License-Identifier: MIT
/**
 * Settings → Shortcuts drawn before the tiles flag is read lists Toggle Pane Full Screen (the flag
 * reads as off until then), and drops the row once the read settles on, with no other change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";

import { ShortcutsSection } from "./shortcuts-section";

const flag = vi.hoisted(() => ({ on: false, gate: null as Promise<void> | null }));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: async () => {
    if (flag.gate) await flag.gate;
    return flag.on;
  },
}));
vi.mock("@/tauri/commands", () => ({
  loadAppState: () => Promise.resolve("{}"),
  saveAppState: () => Promise.resolve(),
  rebuildMenu: () => Promise.resolve(),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("@/components/ui/tooltip", () => ({
  InfoTip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const ROW = "shortcut-row-viewer.toggle-pane-full-screen";

beforeEach(() => {
  resetTileKeysForTests();
  useShortcutsStore.setState({ shortcuts: {}, stateLoaded: true });
});
afterEach(() => {
  flag.gate = null;
});

describe("Settings → Shortcuts and the tiles flag", () => {
  it("drops Toggle Pane Full Screen once a pending read settles on", async () => {
    flag.on = true;
    let release = () => {};
    flag.gate = new Promise<void>((resolve) => (release = resolve));
    render(<ShortcutsSection query="" />);
    expect(screen.getByTestId(ROW)).toBeInTheDocument();
    await act(async () => {
      release();
      await readTileKeysFlag();
    });
    expect(screen.queryByTestId(ROW)).toBeNull();
    expect(screen.getByTestId("shortcut-row-viewer.toggle-terminal")).toBeInTheDocument();
  });

  it("keeps the row once a pending read settles off", async () => {
    flag.on = false;
    render(<ShortcutsSection query="" />);
    await act(async () => {
      await readTileKeysFlag();
    });
    expect(screen.getByTestId(ROW)).toBeInTheDocument();
  });
});
