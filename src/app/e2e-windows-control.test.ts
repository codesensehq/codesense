// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const switchTeam = vi.hoisted(() => vi.fn());
vi.mock("@/features/org/hooks/use-org-registry-sync", () => ({
  applyActiveTeamSwitch: switchTeam,
}));
const viewer = vi.hoisted(() => ({
  layoutMode: "viewer" as string | null,
  terminalVisible: false,
  revealTerminalInPlace: vi.fn(),
}));
vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: { getState: () => viewer },
}));
const active = vi.hoisted(() => ({ key: null as string | null }));
vi.mock("@/shared/lib/team-key", async (actual) => ({
  ...(await actual<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => active.key,
}));

import { registerWindowsE2eControl } from "./e2e-windows-control";

describe("the two-window e2e door", () => {
  beforeEach(() => {
    invoke.mockReset();
    switchTeam.mockReset();
    viewer.revealTerminalInPlace.mockReset();
    Object.assign(viewer, { layoutMode: "viewer", terminalVisible: false });
    active.key = null;
    document.body.replaceChildren();
    delete window.__CODESENSE_WINDOWS_E2E__;
  });
  afterEach(() => {
    delete window.__CODESENSE_WINDOWS_E2E__;
    vi.useRealTimers();
  });

  it("is absent until the webdriver block registers it", () => {
    expect(window.__CODESENSE_WINDOWS_E2E__).toBeUndefined();
  });

  const SEEDED = {
    probeHtml: "/h/c/windows/content/probe.html",
    orgSlug: "windows-e2e",
    team: "windows",
  };

  it("seeds through e2e_seed and returns its answer, switching no team", async () => {
    invoke.mockResolvedValue(SEEDED);
    registerWindowsE2eControl();
    await expect(window.__CODESENSE_WINDOWS_E2E__!.seed()).resolves.toEqual(SEEDED);
    await window.__CODESENSE_WINDOWS_E2E__!.seed({});
    await window.__CODESENSE_WINDOWS_E2E__!.seed({ activeTeam: false });
    expect(invoke.mock.calls).toEqual([
      ["e2e_seed", { options: {} }],
      ["e2e_seed", { options: {} }],
      ["e2e_seed", { options: {} }],
    ]);
    expect(switchTeam).not.toHaveBeenCalled();
    expect(viewer.revealTerminalInPlace).not.toHaveBeenCalled();
  });

  it("with activeTeam, switches main to the seeded team, shows its terminal section and resolves once its tile host mounts", async () => {
    invoke.mockResolvedValue(SEEDED);
    const order: string[] = [];
    switchTeam.mockImplementation(async () => {
      order.push("switch");
      active.key = "windows-e2e:windows";
    });
    viewer.revealTerminalInPlace.mockImplementation((teamKey: string) => {
      order.push(`reveal ${teamKey}`);
      setTimeout(() => {
        const host = document.createElement("div");
        host.setAttribute("data-tile-host-mount", "");
        document.body.append(host);
      }, 250);
    });
    registerWindowsE2eControl();
    await expect(window.__CODESENSE_WINDOWS_E2E__!.seed({ activeTeam: true })).resolves.toEqual(
      SEEDED,
    );
    // `activeTeam` is main's, never the seed's: the seed refuses a field it doesn't know.
    expect(invoke.mock.calls).toEqual([["e2e_seed", { options: {} }]]);
    expect(switchTeam.mock.calls).toEqual([[{ orgSlug: "windows-e2e", team: "windows" }]]);
    // The section shows only for the active team, so the switch comes first.
    expect(order).toEqual(["switch", "reveal windows-e2e:windows"]);
    expect(document.querySelector("[data-tile-host-mount]")).not.toBeNull();
  });

  it("with activeTeam, fails the seed when main never mounts its tile host", async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValue(SEEDED);
    switchTeam.mockResolvedValue(undefined);
    registerWindowsE2eControl();
    const seeded = window.__CODESENSE_WINDOWS_E2E__!.seed({ activeTeam: true });
    const failed = expect(seeded).rejects.toThrow(
      "main never mounted its tile host for windows-e2e:windows: active team null, layout viewer, terminal hidden",
    );
    await vi.advanceTimersByTimeAsync(20_200);
    await failed;
  });

  it("opens through e2e_open_window, with or without a probe", async () => {
    invoke.mockResolvedValue("pane-x");
    registerWindowsE2eControl();
    const door = window.__CODESENSE_WINDOWS_E2E__!;
    await expect(door.open({ id: "x" })).resolves.toBe("pane-x");
    await door.open({ id: "y", probe: "/h/probe.html" });
    expect(invoke.mock.calls).toEqual([
      ["e2e_open_window", { id: "x", probe: null }],
      ["e2e_open_window", { id: "y", probe: "/h/probe.html" }],
    ]);
  });
});
