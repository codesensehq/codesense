// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen } from "@/test-utils";

const env = vi.hoisted(() => ({ mac: true, waiting: 0 as number | null, opened: [] as string[] }));
vi.mock("@/shared/lib/shortcuts/keystroke", async (original) => ({
  ...(await original<typeof import("@/shared/lib/shortcuts/keystroke")>()),
  isMac: () => env.mac,
}));
vi.mock("@/features/shell/lib/inbox-waiting", () => ({ useInboxWaiting: () => env.waiting }));
vi.mock("@/features/shell/lib/pinned-edge-store", async (original) => ({
  ...(await original<typeof import("@/features/shell/lib/pinned-edge-store")>()),
  openInboxWherever: (teamKey: string) => env.opened.push(teamKey),
}));
vi.mock("@/features/shell/components/identity-menu", () => ({
  IdentityMenu: () => <button data-testid="identity-menu-trigger">labs</button>,
}));
const drag = vi.hoisted(() => ({ starts: 0 }));
vi.mock("@/shared/lib/titlebar", async (original) => ({
  ...(await original<typeof import("@/shared/lib/titlebar")>()),
  startDragging: () => void (drag.starts += 1),
}));

import { useOrgStore } from "@/shared/stores/org-store";

import { TRAFFIC_LIGHT_WIDTH, WindowBar } from "./window-bar";

beforeEach(() => {
  env.mac = true;
  env.waiting = 0;
  env.opened = [];
  drag.starts = 0;
  act(() => useOrgStore.setState({ activeOrgSlug: "labs", activeTeamName: "default" }));
});
afterEach(() => useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null }));

describe("WindowBar", () => {
  it("on macOS leads with the traffic lights' clearance, then the org switcher, and ends with the Inbox", () => {
    render(<WindowBar testId="nav-window-bar" />);
    const bar = screen.getByTestId("nav-window-bar");
    const parts = [...bar.querySelectorAll("[data-testid]")].map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(parts).toEqual([
      "window-bar-traffic-lights",
      "identity-menu-trigger",
      "window-bar-inbox",
    ]);
    expect(screen.getByTestId("window-bar-traffic-lights").style.width).toBe(
      `${TRAFFIC_LIGHT_WIDTH}px`,
    );
  });

  it("drags the window from its empty space, never from the traffic lights' zone", () => {
    render(<WindowBar testId="nav-window-bar" />);
    const bar = screen.getByTestId("nav-window-bar");
    fireEvent.mouseDown(bar, { clientX: TRAFFIC_LIGHT_WIDTH - 1 });
    expect(drag.starts).toBe(0);
    fireEvent.mouseDown(bar, { clientX: TRAFFIC_LIGHT_WIDTH + 40 });
    expect(drag.starts).toBe(1);
  });

  it("off macOS draws no clearance: the OS keeps its own title bar", () => {
    env.mac = false;
    render(<WindowBar testId="nav-window-bar" />);
    expect(screen.queryByTestId("window-bar-traffic-lights")).toBeNull();
    expect(screen.getByTestId("identity-menu-trigger")).toBeTruthy();
  });

  it('reads "Inbox" with nothing waiting and "Inbox N" in amber when items wait, and opens it', () => {
    const { rerender } = render(<WindowBar testId="nav-window-bar" />);
    expect(screen.getByTestId("window-bar-inbox").textContent).toBe("Inbox");
    expect(screen.queryByTestId("window-bar-inbox-count")).toBeNull();
    env.waiting = 3;
    rerender(<WindowBar testId="nav-window-bar" />);
    expect(screen.getByTestId("window-bar-inbox").textContent).toBe("Inbox3");
    expect(screen.getByTestId("window-bar-inbox-count").dataset.tone).toBe("needs");
    expect(screen.getByTestId("window-bar-inbox").getAttribute("aria-label")).toBe(
      "Inbox, 3 wait on you",
    );
    fireEvent.click(screen.getByTestId("window-bar-inbox"));
    expect(env.opened).toHaveLength(1);
  });

  it("holds what it is given between the org switcher and the Inbox", () => {
    render(
      <WindowBar testId="satellite-bar">
        <span data-testid="window-chip">window 2</span>
      </WindowBar>,
    );
    const parts = [...screen.getByTestId("satellite-bar").querySelectorAll("[data-testid]")].map(
      (el) => el.getAttribute("data-testid"),
    );
    expect(parts.slice(1)).toEqual(["identity-menu-trigger", "window-chip", "window-bar-inbox"]);
  });
});
