// SPDX-License-Identifier: MIT
/**
 * The rail's Foreman button: it shows the Foreman's page in the bar (pinning it first) and a press
 * while it shows closes the bar; a dot says mail waits; with no docs repo it says why instead. The
 * bar's header ✕ closes the bar as that press does.
 */
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { backend, commandsMock, INBOX, resetWorld } from "./pinned-edge.test-util";

const { mockOpenForeman, mockMail } = vi.hoisted(() => ({
  mockOpenForeman: vi.fn(),
  mockMail: vi.fn(() => false),
}));

vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { backend } = await import("./pinned-edge.test-backend");
  return { tilesEnabled: async () => backend.flag };
});
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...(await import("./pinned-edge.test-backend")).commandsMock,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));
vi.mock("@/features/foreman/open-foreman", () => ({ openForeman: mockOpenForeman }));
vi.mock("@/features/foreman/use-foreman-mail", () => ({ useForemanMailWaiting: mockMail }));

import { PinnedEdge, pinTip } from "./pinned-edge";
import { BarHeader } from "./right-bar";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { Org } from "@/shared/types/domain";

const FOREMAN = "doc:codesense/docs:getting-started/foreman/index.html";

function connectDocs() {
  const docs = {
    slug: "codesense/docs",
    display_name: "Docs",
    org_root: "/orgs/docs",
    teams: [{ name: "getting-started" }],
  } as unknown as Org;
  useOrgStore.setState({ orgs: [...useOrgStore.getState().orgs, docs] });
}

beforeEach(() => {
  resetWorld();
  mockOpenForeman.mockClear();
  mockMail.mockReturnValue(false);
  useViewerStore.setState({ rightPaneOpen: false });
  for (const fn of Object.values(commandsMock)) fn.mockClear();
  connectDocs();
});

describe("the Foreman button", () => {
  it("pins the Foreman's page, shows it in the bar, and a second press closes the bar", async () => {
    render(<PinnedEdge />);
    const button = await screen.findByRole("button", { name: "Foreman" });
    fireEvent.click(button);
    await waitFor(() => expect(usePinnedEdge.getState().open).toBe(FOREMAN));
    expect(backend.writes.at(-1)).toContain(FOREMAN);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    expect(await screen.findByRole("button", { name: "Foreman, open" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Foreman, open" }));
    await waitFor(() => expect(useViewerStore.getState().rightPaneOpen).toBe(false));
    expect(mockOpenForeman).not.toHaveBeenCalled();
  });

  it("is the one strip for the Foreman's page: it is not listed among the pins", async () => {
    render(<PinnedEdge />);
    fireEvent.click(await screen.findByRole("button", { name: "Foreman" }));
    await waitFor(() => expect(usePinnedEdge.getState().pins).toContain(FOREMAN));
    expect(document.querySelector(`[data-pin="${FOREMAN}"]`)).toBeNull();
    expect(document.querySelectorAll("[data-foreman-pin]")).toHaveLength(1);
  });

  it("shows a dot while mail waits for a Foreman nobody holds", async () => {
    mockMail.mockReturnValue(true);
    render(<PinnedEdge />);
    const button = await screen.findByRole("button", { name: "Foreman, mail waits" });
    expect(button.querySelector("[data-foreman-dot]")).not.toBeNull();
  });

  it("says why when the docs are not connected", async () => {
    useOrgStore.setState({ orgs: useOrgStore.getState().orgs.filter((o) => o.slug === "acme") });
    render(<PinnedEdge />);
    fireEvent.click(await screen.findByRole("button", { name: "Foreman" }));
    await waitFor(() => expect(mockOpenForeman).toHaveBeenCalledTimes(1));
    expect(usePinnedEdge.getState().open).toBeNull();
  });
});

describe("closing the bar", () => {
  it("a pin's tooltip says click again to close while it shows", () => {
    expect(pinTip("Inbox", true)).toBe("Inbox · click again to close");
    expect(pinTip("Inbox", false)).toBe("Inbox");
  });

  it("the header's ✕ closes the bar, as pressing the shown pin does", () => {
    usePinnedEdge.setState({ pins: [INBOX], open: INBOX });
    useViewerStore.setState({ rightPaneOpen: true });
    render(<BarHeader />);
    expect(screen.getByText("Inbox")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close right bar" }));
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });
});
