// SPDX-License-Identifier: MIT
/**
 * The GIF picker in the 1:1 chat's composer: a pick is staged above the box and sent with the
 * text or alone, carrying the provider's title as its alt text; a failed send keeps it; a #role
 * recipient gets no GIF button and drops a staged one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import type { GifAdapter } from "@/features/workspace-chat/lib/gif-act";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));

const still = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const adapter: GifAdapter = {
  act: async (verb: string) => {
    if (verb === "gifProvider") return { status: "ok", provider: "giphy" };
    if (verb === "gifSearch")
      return {
        status: "ok",
        provider: "giphy",
        candidates: [
          {
            id: "g1",
            title: "Ship it",
            url: "https://media.giphy.com/g1.gif",
            previewData: still,
            width: 4,
            height: 3,
          },
        ],
      };
    return { status: "ok" };
  },
  uiState: () => ({ consent: { giphy: true } }),
  openSettings: () => {},
};

import { Composer } from "./composer";
import { InboxViewProvider, clearInboxDrafts, type InboxView } from "./inbox-view-context";
import { HUMAN, buildDirectory } from "../model";

const TEAM = { org: "acme", team: "widgets" };
const AGENT = "dev-1";
const GIF = {
  url: "https://media.giphy.com/g1.gif",
  alt: "Ship it",
  provider: "giphy",
  providerId: "g1",
};

function view(team = TEAM): InboxView {
  return {
    me: HUMAN,
    dir: buildDirectory([], []),
    messages: [],
    roles: [],
    held: [],
    drafts: "composer-gif-test",
    fallbackTeam: team,
    source: "live",
    replyTo: () => {},
    goTo: () => {},
  };
}

function Chat({ to = AGENT, team = TEAM }: { to?: string; team?: typeof TEAM }) {
  return (
    <InboxViewProvider value={view(team)}>
      <div className="ibx ibx-ov">
        <Composer defaultTo={to} quick gifAdapter={() => adapter} />
      </div>
    </InboxViewProvider>
  );
}

const gifButton = () => screen.queryByTestId("ibx-gif");
const box = () => screen.getByLabelText("Message");
const picker = () => document.querySelector<HTMLElement>(".cs-gif.gp")!;
const searchInput = () => picker().querySelector<HTMLInputElement>(".gp-input")!;
const sends = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "send_inbox_as_human");

async function stage() {
  fireEvent.click(gifButton()!);
  await waitFor(() => expect(document.activeElement).toBe(searchInput()));
  act(() => {
    searchInput().value = "ship";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(() => expect(picker().querySelector(".gp-cell")).not.toBeNull());
  fireEvent.click(picker().querySelector(".gp-cell")!);
  await waitFor(() => expect(document.querySelector(".gs-thumb")).not.toBeNull());
}

beforeEach(() => {
  clearInboxDrafts();
  vi.clearAllMocks();
  vi.mocked(invoke).mockImplementation(async (cmd: string) =>
    cmd === "send_inbox_as_human" ? { status: "sent", messageId: 7 } : undefined,
  );
});

describe("GIFs in the 1:1 chat composer", () => {
  it("stages a pick above the box, says Replace GIF, and sends it alone with its title as alt", async () => {
    render(<Chat />);
    expect(gifButton()).toHaveAccessibleName("Add a GIF");
    expect(gifButton()).toHaveAttribute("aria-haspopup", "dialog");
    await stage();
    expect(gifButton()).toHaveAccessibleName("Replace GIF");
    // The stage is its own row above the box, not inside it.
    const stageRow = document.querySelector(".ibx-gif-stage")!;
    expect(stageRow.contains(box())).toBe(false);
    expect(stageRow.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(
      expect.objectContaining({ team: TEAM, to: `@${AGENT}`, text: "", media: GIF }),
    );
    await waitFor(() => expect(document.querySelector(".gs-thumb")).toBeNull());
    expect(gifButton()).toHaveAccessibleName("Add a GIF");
  });

  it("sends the GIF with the text on Enter", async () => {
    render(<Chat />);
    await stage();
    fireEvent.change(box(), { target: { value: "merging now" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(expect.objectContaining({ text: "merging now", media: GIF }));
  });

  it("keeps the GIF and the text when the send fails", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "send_inbox_as_human" ? { status: "invalid", message: "refused" } : undefined,
    );
    render(<Chat />);
    await stage();
    fireEvent.change(box(), { target: { value: "merging now" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("ibx-send-failed")).toBeInTheDocument();
    expect(document.querySelector(".gs-thumb")).not.toBeNull();
    expect(box()).toHaveValue("merging now");
  });

  it("keeps a staged GIF in the draft across a remount", async () => {
    const { unmount } = render(<Chat />);
    await stage();
    unmount();
    render(<Chat />);
    await waitFor(() => expect(document.querySelector(".gs-thumb")).not.toBeNull());
    expect(gifButton()).toHaveAccessibleName("Replace GIF");
  });

  it("offers no GIF to a #role recipient", () => {
    render(<Chat to="#reviewer" />);
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
    expect(gifButton()).toBeNull();
    expect(document.querySelector(".cs-gif")).toBeNull();
  });

  it("drops a staged GIF with a toast when the recipient becomes a #role", async () => {
    const { rerender } = render(<Chat />);
    await stage();
    rerender(<Chat to="#reviewer" />);
    await waitFor(() => expect(document.querySelector(".gs-thumb")).toBeNull());
    expect(gifButton()).toBeNull();
    expect(toast).toHaveBeenCalledWith("GIFs can't go to a role queue");
  });

  it("drops a GIF staged under another team, says so, and sends the next message without it", async () => {
    const { rerender } = render(<Chat />);
    await stage();
    const other = { org: "acme", team: "gadgets" };
    rerender(<Chat team={other} />);
    await waitFor(() => expect(document.querySelector(".gs-thumb")).toBeNull());
    expect(toast).toHaveBeenCalledWith("This GIF was picked for another team. Pick it again.");
    expect(gifButton()).toHaveAccessibleName("Add a GIF");
    fireEvent.change(box(), { target: { value: "no gif" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(expect.objectContaining({ team: other, text: "no gif" }));
    expect((sends()[0]![1] as { media?: unknown }).media ?? null).toBeNull();
  });

  it("gives a closed chat's failed send back, GIF and text, when it opens again", async () => {
    let fail: () => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === "send_inbox_as_human"
        ? new Promise((resolve) => (fail = () => resolve({ status: "invalid", message: "no" })))
        : Promise.resolve(undefined),
    );
    const { unmount } = render(<Chat />);
    await stage();
    fireEvent.change(box(), { target: { value: "merging now" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    unmount();
    await act(async () => fail());
    render(<Chat />);
    await waitFor(() => expect(document.querySelector(".gs-thumb")).not.toBeNull());
    expect(box()).toHaveValue("merging now");
    expect(document.querySelector(".gs-desc")!.textContent).toBe("Ship it");
  });

  it("clears a sent GIF whose description was edited while it was on its way", async () => {
    let land: () => void = () => {};
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === "send_inbox_as_human"
        ? new Promise((resolve) => (land = () => resolve({ status: "sent", messageId: 7 })))
        : Promise.resolve(undefined),
    );
    render(<Chat />);
    await stage();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    fireEvent.click(document.querySelector(".gs-more")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit description" }));
    const field = document.querySelector<HTMLInputElement>(".gs-in")!;
    field.value = "Edited meanwhile";
    fireEvent.keyDown(field, { key: "Enter" });
    expect(document.querySelector(".gs-desc")!.textContent).toBe("Edited meanwhile");
    await act(async () => land());
    await waitFor(() => expect(document.querySelector(".gs-thumb")).toBeNull());
    expect(gifButton()).toHaveAccessibleName("Add a GIF");
  });

  it("Escape in the picker returns to the message and stops there", async () => {
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    render(<Chat />);
    fireEvent.click(gifButton()!);
    await waitFor(() => expect(document.activeElement).toBe(searchInput()));
    fireEvent.keyDown(searchInput(), { key: "Escape" });
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(box());
    expect(outer).not.toHaveBeenCalled();
    window.removeEventListener("keydown", outer);
  });
});
