// SPDX-License-Identifier: MIT
/**
 * The composer's GIF button, picker and stage, with the real kit picker and a fake adapter, and
 * its emoji button, picker and `:` shortcode list over the kit's emoji data.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { stubInsertText } from "@/test/insert-text-stub";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { HumanMedia } from "@/tauri/commands";
import { TILE_XS_BELOW_PX } from "@/shared/tiling/size-class";
import type { GifAdapter } from "../lib/gif-act";
// The Inbox pane's prefs entry, where Recent and tone persist across a reload.
const prefs = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("@/features/dashboard/lib/dashboard-prefs", async (orig) => ({
  ...(await orig<typeof import("@/features/dashboard/lib/dashboard-prefs")>()),
  readDashboardPrefs: vi.fn(async () => ({ ...prefs.data })),
  updateDashboardPrefs: vi.fn(async (_key, fn: (d: Record<string, unknown>) => object) => {
    prefs.data = { ...prefs.data, ...fn({ ...prefs.data }) };
    return { ...prefs.data };
  }),
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { resetEmojiPrefs } from "../lib/emoji-prefs";
import {
  ARCHIVED_ERROR,
  GIF_POPOVER_ROOM_PX,
  WorkspaceChatCompose,
  type WorkspaceChatComposeProps,
} from "./workspace-chat-compose";

const TEAM = { org: "acme", team: "core" };
const EMOJI = readFileSync(
  resolve(process.cwd(), "src-tauri/src/http/routes/dashboard_kit/emoji.json"),
  "utf8",
);
const still = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

function fakeAdapter() {
  const act = vi.fn(async (verb: string) => {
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
    if (verb === "gifPicked") return { status: "ok" };
    return null;
  });
  const adapter: GifAdapter = {
    act,
    uiState: () => ({ consent: { giphy: true } }),
    openSettings: vi.fn(),
  };
  const factory = vi.fn(() => adapter);
  return { act, factory };
}

const staged = (alt = "Ship it"): DraftGif => ({
  provider: "giphy",
  id: "g1",
  url: "https://media.giphy.com/g1.gif",
  title: "Ship it",
  alt,
  previewData: still,
  width: 4,
  height: 3,
  team: TEAM,
});

type Props = Partial<WorkspaceChatComposeProps> & {
  initialMedia?: DraftGif | null;
  /** False: the chat stays and only its composer goes (as the archive banner replaces it). */
  composer?: boolean;
};
function Harness({ initialMedia = null, composer = true, ...props }: Props) {
  const [text, setText] = useState("");
  const [media, setMedia] = useState<DraftGif | null>(initialMedia);
  return (
    <section className="wc">
      <div data-testid="thread" />
      {composer && (
        <WorkspaceChatCompose
          draft={{ text, setText, media, setMedia }}
          displayName="Ada"
          sending={false}
          error={null}
          onDismissError={() => {}}
          onSend={async () => {}}
          gifTeam={TEAM}
          {...props}
        />
      )}
    </section>
  );
}

const gifButton = () => screen.getByTestId("workspace-chat-gif");
const textarea = () => screen.getByLabelText("Compose message");
const pickers = () => document.querySelectorAll(".cs-gif.gp");
const picker = () => document.querySelector<HTMLElement>(".cs-gif.gp")!;
const searchInput = () => picker().querySelector<HTMLInputElement>(".gp-input")!;
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

async function openAndPick(w: ReturnType<typeof fakeAdapter>) {
  fireEvent.click(gifButton());
  await settle();
  searchInput().value = "ship";
  searchInput().dispatchEvent(new Event("input", { bubbles: true }));
  await act(() => vi.advanceTimersByTimeAsync(400));
  fireEvent.click(picker().querySelector(".gp-cell")!);
  await settle();
  expect(w.act).toHaveBeenCalledWith("gifPicked", { provider: "giphy", id: "g1" });
}

beforeEach(() => {
  vi.useFakeTimers();
  prefs.data = {};
  resetEmojiPrefs();
  useOrgStore.setState({ activeOrgSlug: TEAM.org, activeTeamName: TEAM.team });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(EMOJI)),
  );
});
let insertText: ReturnType<typeof stubInsertText> | undefined;
afterEach(() => {
  insertText?.restore();
  insertText = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const emojiButton = () => screen.getByRole("button", { name: "Add emoji" });
const emojiPicker = () => document.querySelector<HTMLElement>(".cs-emoji.ep")!;
const emojiSearch = () => emojiPicker().querySelector<HTMLInputElement>('input[type="search"]')!;

/** Open the emoji picker, search, and pick the first result with Enter. */
async function pickEmoji(query: string) {
  fireEvent.click(emojiButton());
  await settle();
  emojiSearch().value = query;
  emojiSearch().dispatchEvent(new Event("input", { bubbles: true }));
  await act(() => vi.advanceTimersByTimeAsync(100));
  fireEvent.keyDown(emojiSearch(), { key: "Enter" });
  await settle();
}

describe("the emoji button and picker", () => {
  it("sits after the GIF button as Add emoji, and opens the All emoji picker with focus in search", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    const button = emojiButton();
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(gifButton().nextElementSibling).toBe(button);
    // Its name shows as a tooltip on keyboard focus too, not only on hover.
    act(() => button.focus());
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByRole("tooltip").textContent).toBe("Add emoji");
    fireEvent.click(button);
    await settle();
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog", { name: "All emoji" })).toBe(emojiPicker());
    expect(document.activeElement).toBe(emojiSearch());
    // Enter in it inserts, not reacts.
    expect(emojiPicker().querySelector(".ep-foot")!.textContent).toContain("inserts");
  });

  it("is there without a GIF team", () => {
    render(<Harness gifTeam={null} />);
    expect(screen.queryByTestId("workspace-chat-gif")).toBeNull();
    expect(emojiButton()).toBeInTheDocument();
  });

  it("inserts a pick at the caret, keeps the rest and goes back to the message after it", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    const box = textarea() as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "ship it" } });
    box.setSelectionRange(4, 4);
    await pickEmoji("thumbs");
    expect(emojiPicker().hidden).toBe(true);
    expect(emojiButton()).toHaveAttribute("aria-expanded", "false");
    expect(box.value).toBe("ship👍 it");
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(4 + "👍".length);
    // The next pick goes where the caret now is, and Recent offers the last one.
    await pickEmoji("party popper");
    expect(box.value).toBe("ship👍🎉 it");
    fireEvent.click(emojiButton());
    await settle();
    const recent = emojiPicker().querySelectorAll(
      '[role="rowgroup"][aria-label="Recent"] [role="gridcell"]',
    );
    expect([...recent].map((c) => c.textContent)).toEqual(["🎉", "👍"]);
  });

  it("replaces a selection", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    const box = textarea() as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "ship it" } });
    box.setSelectionRange(5, 7);
    await pickEmoji("rocket");
    expect(box.value).toBe("ship 🚀");
  });

  it("closes on its button again, leaving focus there", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    fireEvent.click(emojiButton());
    await settle();
    emojiButton().focus();
    fireEvent.click(emojiButton());
    expect(emojiPicker().hidden).toBe(true);
    expect(document.activeElement).toBe(emojiButton());
  });

  it("is disabled while sending", () => {
    render(<Harness sending gifAdapter={fakeAdapter().factory} />);
    expect(emojiButton()).toBeDisabled();
  });

  it("closes when the host hides", async () => {
    const { rerender } = render(<Harness gifAdapter={fakeAdapter().factory} />);
    fireEvent.click(emojiButton());
    await settle();
    rerender(<Harness gifAdapter={fakeAdapter().factory} visible={false} />);
    expect(emojiPicker().hidden).toBe(true);
  });
});

const shortcodes = () => document.querySelector<HTMLElement>(".cs-emoji.sc")!;
const options = () => [...shortcodes().querySelectorAll<HTMLElement>('[role="option"]')];
/** Type `value` into the message, as a person does, with the caret at its end. */
async function typeText(value: string) {
  const box = textarea() as HTMLTextAreaElement;
  box.focus();
  fireEvent.input(box, { target: { value } });
  await settle();
  await settle();
}

describe("the : shortcode list", () => {
  it("lists matches above the message as it is typed, in the emoji button's host", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    expect(textarea()).toHaveAttribute("aria-autocomplete", "list");
    await typeText("Merged and green :party");
    const list = screen.getByRole("listbox", { name: "Emoji matching :party" });
    expect(list).toBe(shortcodes());
    expect(list.parentElement).toHaveClass("wc-emoji-anchor");
    expect(options().map((o) => o.getAttribute("aria-label"))).toEqual([
      "party popper",
      "partying face",
    ]);
    expect(textarea()).toHaveAttribute("aria-activedescendant", options()[0]!.id);
    expect(document.activeElement).toBe(textarea());
  });

  it("↓ then Enter puts that emoji in place of the shortcode without sending; the next Enter sends", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    await typeText("Merged and green :party");
    fireEvent.keyDown(textarea(), { key: "ArrowDown" });
    expect(textarea()).toHaveAttribute("aria-activedescendant", options()[1]!.id);
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(textarea()).toHaveValue("Merged and green 🥳 ");
    expect(shortcodes().hidden).toBe(true);
    expect(textarea()).not.toHaveAttribute("aria-activedescendant");
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect((onSend.mock.calls[0] as unknown[])[0]).toBe("Merged and green 🥳");
  });

  it("↑ from the first row wraps to the last, and Enter puts that one in", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    await typeText(":thumbs");
    fireEvent.keyDown(textarea(), { key: "ArrowUp" });
    expect(textarea()).toHaveAttribute("aria-activedescendant", options()[1]!.id);
    expect(options()[1]).toHaveAttribute("aria-label", "thumbs down");
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(textarea()).toHaveValue("👎 ");
  });

  it("draws and inserts in the skin tone chosen in the picker", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    const chooseTone = async (name: string) => {
      fireEvent.click(emojiButton());
      await settle();
      fireEvent.click(emojiPicker().querySelector<HTMLElement>(".ep-tone")!);
      fireEvent.click(
        emojiPicker().querySelector<HTMLElement>(`[role="radio"][aria-label="${name}"]`)!,
      );
      fireEvent.click(emojiButton());
    };
    await chooseTone("Medium");
    await typeText(":thumbs");
    expect(options()[0]!.querySelector(".sc-em")!.textContent).toBe("👍🏽");
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(textarea()).toHaveValue("👍🏽 ");
  });

  it("Tab inserts too, and Recent then offers the emoji", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    await typeText(":rocket");
    fireEvent.keyDown(textarea(), { key: "Tab" });
    await settle();
    expect(textarea()).toHaveValue("🚀 ");
    expect(document.activeElement).toBe(textarea());
    fireEvent.click(emojiButton());
    await settle();
    const recent = emojiPicker().querySelector(
      '[role="rowgroup"][aria-label="Recent"] [role="gridcell"]',
    );
    expect(recent?.textContent).toBe("🚀");
  });

  it("does not open for a time, a link or one letter", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    for (const text of ["at 12:30", "see http://x", "a :b", "a:bc"]) {
      await typeText(text);
      expect(screen.queryByRole("listbox")).toBeNull();
    }
  });

  it("closes when the host hides", async () => {
    const { rerender } = render(<Harness gifAdapter={fakeAdapter().factory} />);
    await typeText(":party");
    expect(shortcodes().hidden).toBe(false);
    rerender(<Harness gifAdapter={fakeAdapter().factory} visible={false} />);
    expect(shortcodes().hidden).toBe(true);
  });
});

describe("Recent and skin tone across a reload", () => {
  /** A reload: the composer goes and the session's memory with it; the prefs stay. */
  function reload(unmount: () => void) {
    unmount();
    resetEmojiPrefs();
    render(<Harness gifAdapter={fakeAdapter().factory} />);
  }

  it("keeps a pick in Recent, first", async () => {
    const { unmount } = render(<Harness gifAdapter={fakeAdapter().factory} />);
    await settle();
    await pickEmoji("rocket");
    expect(prefs.data.reactionRecents).toEqual([["🚀", "rocket", 0]]);
    reload(unmount);
    await settle();
    fireEvent.click(emojiButton());
    await settle();
    const recent = emojiPicker().querySelector(
      '[role="rowgroup"][aria-label="Recent"] [role="gridcell"]',
    );
    expect(recent?.textContent).toBe("🚀");
  });

  it("keeps the skin tone, and a shortcode goes in toned", async () => {
    const { unmount } = render(<Harness gifAdapter={fakeAdapter().factory} />);
    await settle();
    fireEvent.click(emojiButton());
    await settle();
    fireEvent.click(emojiPicker().querySelector<HTMLElement>(".ep-tone")!);
    fireEvent.click(
      emojiPicker().querySelector<HTMLElement>('[role="radio"][aria-label="Medium"]')!,
    );
    await settle();
    expect(prefs.data.skinTone).toBe(3);
    reload(unmount);
    await settle();
    await typeText(":thumbs");
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(textarea()).toHaveValue("👍🏽 ");
  });
});

describe("the GIF button and picker", () => {
  it("follows the + in the foot, labelled, and opens the picker with focus in search", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    const foot = document.querySelector(".wc-compose__foot")!;
    // The "+" opens the foot at the left; the GIF button follows it.
    expect(foot.firstElementChild).toBe(screen.getByTestId("compose-attach"));
    expect(
      screen.getByTestId("compose-attach").compareDocumentPosition(gifButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(gifButton()).toHaveAttribute("aria-label", "Add a GIF");
    expect(gifButton()).toHaveAttribute("aria-haspopup", "dialog");
    expect(gifButton()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(gifButton());
    await settle();
    expect(picker().hidden).toBe(false);
    expect(gifButton()).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(searchInput());
    expect(w.factory).toHaveBeenCalledWith(TEAM);
  });

  it("toggles closed from the button without a reopen, keeping focus on it", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    fireEvent.click(gifButton());
    await settle();
    gifButton().focus();
    fireEvent.pointerDown(gifButton());
    fireEvent.click(gifButton());
    await settle();
    expect(picker().hidden).toBe(true);
    expect(gifButton()).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(gifButton());
    expect(w.act.mock.calls.filter(([v]) => v === "gifProvider")).toHaveLength(1);
  });

  it.each([
    ["Escape in the picker", () => fireEvent.keyDown(searchInput(), { key: "Escape" })],
    ["×", () => fireEvent.click(picker().querySelector(".gp-close")!)],
  ])("%s closes it and returns focus to the textarea", async (_label, close) => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    fireEvent.click(gifButton());
    await settle();
    close();
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
  });

  it("Not now closes it and returns focus to the textarea", async () => {
    const w = fakeAdapter();
    const adapter = w.factory();
    adapter.uiState = () => ({ consent: {} });
    render(<Harness gifAdapter={() => adapter} />);
    fireEvent.click(gifButton());
    await settle();
    const notNow = [...picker().querySelectorAll("button")].find(
      (b) => b.textContent === "Not now",
    )!;
    fireEvent.click(notNow);
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
  });

  it("an outside click closes it and leaves focus where the click put it", async () => {
    render(
      <>
        <input aria-label="elsewhere" />
        <Harness gifAdapter={fakeAdapter().factory} />
      </>,
    );
    fireEvent.click(gifButton());
    await settle();
    const other = screen.getByLabelText("elsewhere");
    fireEvent.pointerDown(other);
    other.focus();
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(other);
  });

  it("mounts one picker under StrictMode and destroys it on unmount", () => {
    const view = render(
      <StrictMode>
        <Harness gifAdapter={fakeAdapter().factory} />
      </StrictMode>,
    );
    expect(pickers()).toHaveLength(1);
    view.unmount();
    expect(pickers()).toHaveLength(0);
  });

  it("has no button and no picker with no team", () => {
    render(<Harness gifTeam={null} gifAdapter={fakeAdapter().factory} />);
    expect(screen.queryByTestId("workspace-chat-gif")).toBeNull();
    expect(pickers()).toHaveLength(0);
  });

  it("is disabled while sending", () => {
    render(<Harness sending gifAdapter={fakeAdapter().factory} />);
    expect(gifButton()).toBeDisabled();
  });

  it("mounts with styles:false, so no chat stylesheet is linked", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    await openAndPick(w);
    expect(document.head.querySelector("link[data-codesense-chat]")).toBeNull();
  });
});

describe("the send error", () => {
  it("shows a failed send's reason as an alert", () => {
    render(<Harness error="send failed: offline" />);
    const error = document.querySelector(".wc-compose__error");
    expect(error).toHaveAttribute("role", "alert");
    expect(error).toHaveTextContent("send failed: offline");
  });

  it("shows no error for the archive refusal: the pane swaps in its banner", () => {
    render(<Harness error={ARCHIVED_ERROR} />);
    expect(document.querySelector(".wc-compose__error")).toBeNull();
  });
});

// The stage's ⋯ › Edit description, then the field it opens.
function editDescription(): HTMLInputElement {
  fireEvent.click(document.querySelector(".gs-more")!);
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit description" }));
  return document.querySelector<HTMLInputElement>(".gs-in")!;
}

describe("staging and the description", () => {
  it("stages a pick between 'posting as' and the textarea, back in the message, described by its title, and reads Replace GIF", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    await openAndPick(w);
    const stage = document.querySelector(".wc-gif-stage .gs")!;
    const who = document.querySelector(".wc-compose__who")!;
    expect(who.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      stage.compareDocumentPosition(textarea()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(textarea());
    expect(stage.querySelector(".gs-in")).toBeNull();
    expect(stage.querySelector(".gs-desc")).toHaveTextContent("Ship it");
    expect(gifButton()).toHaveAttribute("aria-label", "Replace GIF");
  });

  it("Enter in Edit description saves it, moves to the message and never sends", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness initialMedia={staged()} onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    const field = editDescription();
    expect(document.activeElement).toBe(field);
    field.value = "A ship";
    fireEvent.keyDown(field, { key: "Enter" });
    expect(document.activeElement).toBe(textarea());
    expect(document.querySelector(".gs-desc")).toHaveTextContent("A ship");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("Esc in Edit description cancels it and moves to the message", () => {
    render(<Harness initialMedia={staged()} gifAdapter={fakeAdapter().factory} />);
    const field = editDescription();
    field.value = "Something else";
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(textarea());
    expect(document.querySelector(".gs-desc")).toHaveTextContent("Ship it");
  });

  it.each([
    ["×", () => fireEvent.click(document.querySelector(".gs-x")!)],
    [
      "Backspace on the thumbnail",
      () => fireEvent.keyDown(document.querySelector(".gs-thumb")!, { key: "Backspace" }),
    ],
  ])("%s unstages", (_label, remove) => {
    render(<Harness initialMedia={staged()} gifAdapter={fakeAdapter().factory} />);
    remove();
    expect(document.querySelector(".gs")).toBeNull();
    expect(gifButton()).toHaveAttribute("aria-label", "Add a GIF");
  });

  it("never disables Send for the description: an emptied one sends the pick's", async () => {
    const onSend = vi.fn<(text: string, media?: HumanMedia) => Promise<void>>(async () => {});
    render(<Harness initialMedia={staged()} onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    const send = screen.getByTestId("workspace-chat-send");
    const field = editDescription();
    field.value = "  ";
    act(() => {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(send).not.toBeDisabled();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(send);
    await settle();
    expect(onSend).toHaveBeenCalledWith("", expect.objectContaining({ alt: "Ship it" }));
  });

  it("a staged GIF with no description at all sends GIF", async () => {
    const onSend = vi.fn<(text: string, media?: HumanMedia) => Promise<void>>(async () => {});
    render(
      <Harness initialMedia={staged("")} onSend={onSend} gifAdapter={fakeAdapter().factory} />,
    );
    fireEvent.click(screen.getByTestId("workspace-chat-send"));
    await settle();
    expect(onSend).toHaveBeenCalledWith("", expect.objectContaining({ alt: "GIF" }));
  });

  it("sends a GIF alone with its media, then clears the stage", async () => {
    const onSend = vi.fn<(text: string, media?: HumanMedia) => Promise<void>>(async () => {});
    render(<Harness initialMedia={staged()} onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    const field = editDescription();
    field.value = "A ship";
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(screen.getByTestId("workspace-chat-send"));
    await settle();
    expect(onSend).toHaveBeenCalledWith("", {
      url: "https://media.giphy.com/g1.gif",
      alt: "A ship",
      provider: "giphy",
      providerId: "g1",
    });
    expect(document.querySelector(".gs")).toBeNull();
  });

  it("keeps the stage when the send is rejected", async () => {
    const onSend = vi.fn(async () => {
      throw new Error("nope");
    });
    render(<Harness initialMedia={staged()} onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    fireEvent.click(screen.getByTestId("workspace-chat-send"));
    await settle();
    expect(document.querySelector(".gs")).not.toBeNull();
  });

  it("sends text alone as before", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    fireEvent.change(textarea(), { target: { value: "hello" } });
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(onSend).toHaveBeenCalledWith("hello", undefined);
  });
});

describe("Escape stays in the composer", () => {
  function withSpies(props: Props) {
    const overlayEscape = vi.fn();
    const interrupt = vi.fn();
    document.addEventListener("keydown", interrupt);
    const view = render(
      <div onKeyDown={(e) => e.key === "Escape" && overlayEscape()}>
        <Harness gifAdapter={fakeAdapter().factory} {...props} />
      </div>,
    );
    return {
      overlayEscape,
      interrupt,
      done: () => {
        document.removeEventListener("keydown", interrupt);
        view.unmount();
      },
    };
  }

  it("in the picker and on its anchor while open: focus to the textarea, nothing above hears it", async () => {
    const s = withSpies({});
    fireEvent.click(gifButton());
    await settle();
    fireEvent.keyDown(searchInput(), { key: "Escape" });
    fireEvent.click(gifButton());
    await settle();
    gifButton().focus();
    fireEvent.keyDown(gifButton(), { key: "Escape" });
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
    expect(s.overlayEscape).not.toHaveBeenCalled();
    expect(s.interrupt).not.toHaveBeenCalled();
    s.done();
  });

  it.each([".gs-thumb", ".gs-x", ".gs-more"])(
    "on the stage's %s: focus to the textarea, the stage stays",
    (selector) => {
      const s = withSpies({ initialMedia: staged() });
      const el = document.querySelector<HTMLElement>(selector)!;
      el.focus();
      fireEvent.keyDown(el, { key: "Escape" });
      expect(document.activeElement).toBe(textarea());
      expect(document.querySelector(".gs")).not.toBeNull();
      expect(s.overlayEscape).not.toHaveBeenCalled();
      expect(s.interrupt).not.toHaveBeenCalled();
      s.done();
    },
  );

  it("in the emoji picker and on its button while open: focus to the textarea, nothing above hears it", async () => {
    const s = withSpies({});
    fireEvent.change(textarea(), { target: { value: "half a thought" } });
    fireEvent.click(emojiButton());
    await settle();
    fireEvent.keyDown(emojiSearch(), { key: "Escape" });
    expect(emojiPicker().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
    fireEvent.click(emojiButton());
    await settle();
    emojiButton().focus();
    fireEvent.keyDown(emojiButton(), { key: "Escape" });
    expect(emojiPicker().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
    expect(textarea()).toHaveValue("half a thought");
    expect(s.overlayEscape).not.toHaveBeenCalled();
    expect(s.interrupt).not.toHaveBeenCalled();
    s.done();
  });

  it("in the : shortcode list: it closes, nothing above hears it, and the next Enter sends", async () => {
    const onSend = vi.fn(async () => {});
    const s = withSpies({ onSend });
    await typeText(":party");
    expect(shortcodes().hidden).toBe(false);
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(shortcodes().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
    expect(s.overlayEscape).not.toHaveBeenCalled();
    expect(s.interrupt).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(onSend).toHaveBeenCalledWith(":party", undefined);
    s.done();
  });

  it("on the closed anchor it is the host's, as before", () => {
    const s = withSpies({});
    fireEvent.keyDown(gifButton(), { key: "Escape" });
    expect(s.overlayEscape).toHaveBeenCalledTimes(1);
    s.done();
  });
});

describe("tile forms", () => {
  let observers: Array<{ cb: ResizeObserverCallback; el: Element }> = [];
  beforeEach(() => {
    observers = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        cb: ResizeObserverCallback;
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb;
        }
        observe(el: Element) {
          observers.push({ cb: this.cb, el });
        }
        disconnect() {}
        unobserve() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (HTMLFormElement.prototype as { offsetHeight?: number }).offsetHeight;
  });
  /** The chat at `width` × `height` with a composer `formHeight` tall, then the observers. */
  const resize = (width: number, height: number, formHeight = 120) =>
    act(() => {
      const wc = document.querySelector(".wc")!;
      Object.defineProperty(wc, "clientWidth", { configurable: true, value: width });
      Object.defineProperty(wc, "clientHeight", { configurable: true, value: height });
      // A form is a proxy in jsdom: its height is stubbed on the prototype.
      Object.defineProperty(HTMLFormElement.prototype, "offsetHeight", {
        configurable: true,
        get: () => formHeight,
      });
      for (const o of observers) o.cb([], {} as ResizeObserver);
    });

  it("measures its own .wc and the composer", () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    expect(observers.map((o) => o.el)).toContain(document.querySelector(".wc"));
    expect(observers.map((o) => o.el)).toContain(document.querySelector(".wc-compose"));
  });

  it.each([
    [600 - GIF_POPOVER_ROOM_PX, false],
    [600 - GIF_POPOVER_ROOM_PX + 1, true],
  ])(
    "is a sheet when the composer leaves under the popover's room above it (composer %d px: %s)",
    (formHeight, sheet) => {
      render(<Harness gifAdapter={fakeAdapter().factory} />);
      resize(540, 600, formHeight);
      expect(document.querySelector(".wc")!.hasAttribute("data-gif-sheet")).toBe(sheet);
    },
  );

  it("the popover's room is chat.css's .gp height plus its gap", () => {
    const css = readFileSync(
      resolve(__dirname, "../../../../src-tauri/src/http/routes/dashboard_kit/chat.css"),
      "utf8",
    );
    const gp = /\.cs-gif\.gp\{([^}]*)\}/.exec(css)![1];
    const height = Number(/(?:^|;)height:(\d+)px/.exec(gp)![1]);
    const gap = Number(/bottom:calc\(100% \+ (\d+)px\)/.exec(gp)![1]);
    expect(GIF_POPOVER_ROOM_PX).toBe(height + gap);
  });

  it("the emoji sheet takes the kit's columns for its width; the popover keeps eight at most", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    const width = (el: Element, value: number) =>
      Object.defineProperty(el, "clientWidth", { configurable: true, value });
    const cols = () => Number(emojiPicker().style.getPropertyValue("--ep-cols"));
    width(document.querySelector(".wc-emoji-anchor")!, 540);
    resize(540, 600);
    expect(document.querySelector(".wc")!.hasAttribute("data-gif-sheet")).toBe(false);
    fireEvent.click(emojiButton());
    await settle();
    expect(cols()).toBe(8);
    fireEvent.click(emojiButton());
    resize(540, 300);
    expect(document.querySelector(".wc")!.hasAttribute("data-gif-sheet")).toBe(true);
    fireEvent.click(emojiButton());
    await settle();
    const grid = emojiPicker().querySelector<HTMLElement>(".ep-grid")!;
    grid.style.padding = "0 6px";
    width(grid, 540);
    resize(540, 300);
    expect(cols()).toBeGreaterThan(8);
    expect(cols()).toBe(14);
  });

  /** The picker open as a sheet, with what it covers inert. */
  async function openSheet() {
    resize(540, 300);
    fireEvent.click(gifButton());
    await settle();
    expect(document.querySelector(".wc-compose__field")!.hasAttribute("inert")).toBe(true);
  }
  /** Nothing is left inert or modal. */
  function released() {
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(document.querySelectorAll("[aria-modal]")).toHaveLength(0);
  }

  it("an open sheet makes what it covers inert, is modal, and wraps Tab inside the picker", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    resize(540, 300);
    const field = document.querySelector(".wc-compose__field")!;
    const thread = screen.getByTestId("thread");
    expect(field.hasAttribute("inert")).toBe(false);
    fireEvent.click(gifButton());
    await settle();
    expect(field.hasAttribute("inert")).toBe(true);
    expect(thread.hasAttribute("inert")).toBe(true);
    expect(picker().getAttribute("aria-modal")).toBe("true");
    const items = [...picker().querySelectorAll<HTMLElement>("button, input")].filter(
      (el) => !el.matches(":disabled") && !el.closest("[hidden]"),
    );
    const [first, last] = [items[0], items[items.length - 1]];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(searchInput(), { key: "Escape" });
    released();
    expect(document.activeElement).toBe(textarea());
  });

  it.each([
    ["×", () => fireEvent.click(picker().querySelector(".gp-close")!)],
    ["the GIF button", () => fireEvent.click(gifButton())],
    ["an outside click", () => fireEvent.pointerDown(document.body)],
  ])("closing the sheet with %s releases the chat", async (_, close) => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    await openSheet();
    close();
    expect(picker().hidden).toBe(true);
    released();
  });

  it("Not now on the consent sheet releases the chat", async () => {
    const adapter = fakeAdapter().factory();
    adapter.uiState = () => ({ consent: {} });
    render(<Harness gifAdapter={() => adapter} />);
    await openSheet();
    fireEvent.click(
      [...picker().querySelectorAll("button")].find((b) => b.textContent === "Not now")!,
    );
    released();
  });

  it("a pick from the sheet releases the chat", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    resize(540, 300);
    await openAndPick(w);
    released();
    expect(document.activeElement).toBe(textarea());
  });

  it("the host hiding releases the chat", async () => {
    const w = fakeAdapter();
    const view = render(<Harness gifAdapter={w.factory} />);
    await openSheet();
    view.rerender(<Harness gifAdapter={w.factory} visible={false} />);
    released();
  });

  it("the composer unmounting releases the chat it leaves behind", async () => {
    const w = fakeAdapter();
    const view = render(<Harness gifAdapter={w.factory} />);
    await openSheet();
    view.rerender(<Harness gifAdapter={w.factory} composer={false} />);
    expect(screen.getByTestId("thread")).toBeInTheDocument();
    released();
  });

  it("a team change remounts the picker closed and releases the chat", async () => {
    const w = fakeAdapter();
    const view = render(<Harness gifAdapter={w.factory} />);
    await openSheet();
    view.rerender(<Harness gifAdapter={w.factory} gifTeam={{ org: "beta", team: "web" }} />);
    expect(pickers()).toHaveLength(1);
    expect(picker().hidden).toBe(true);
    released();
    expect(gifButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("growing from a sheet to a popover while open releases the chat, and back", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    await openSheet();
    resize(540, 600);
    expect(picker().hidden).toBe(false);
    released();
    resize(540, 300);
    expect(screen.getByTestId("thread").hasAttribute("inert")).toBe(true);
    expect(picker().getAttribute("aria-modal")).toBe("true");
  });

  it("under StrictMode, an open sheet is modal once and closes clean", async () => {
    render(
      <StrictMode>
        <Harness gifAdapter={fakeAdapter().factory} />
      </StrictMode>,
    );
    await openSheet();
    expect(picker().getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(searchInput(), { key: "Escape" });
    released();
  });

  it("a popover is neither modal nor makes the chat inert", async () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    resize(540, 600);
    fireEvent.click(gifButton());
    await settle();
    released();
  });

  it.each([
    [540, 600, false, false],
    [540, 120 + GIF_POPOVER_ROOM_PX - 1, true, false],
    [TILE_XS_BELOW_PX - 1, 600, true, true],
  ])("at %d × %d: sheet %s, narrow %s", (width, height, sheet, narrow) => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    resize(width, height);
    expect(document.querySelector(".wc")!.hasAttribute("data-gif-sheet")).toBe(sheet);
    expect(document.querySelector(".wc-compose")!.hasAttribute("data-narrow")).toBe(narrow);
  });

  it("closes the picker when the host hides, keeping the stage and focus", async () => {
    const w = fakeAdapter();
    const view = render(<Harness gifAdapter={w.factory} initialMedia={staged()} />);
    fireEvent.click(gifButton());
    await settle();
    view.rerender(<Harness gifAdapter={w.factory} initialMedia={staged()} visible={false} />);
    expect(picker().hidden).toBe(true);
    expect(document.querySelector(".gs")).not.toBeNull();
    expect(document.activeElement).not.toBe(textarea());
  });

  it("reports the lock while open or staged", async () => {
    const onLockChange = vi.fn();
    render(<Harness gifAdapter={fakeAdapter().factory} onLockChange={onLockChange} />);
    expect(onLockChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(gifButton());
    await settle();
    expect(onLockChange).toHaveBeenLastCalledWith(true);
  });
});

describe("the box while a send is on its way", () => {
  it("is read-only, never disabled, and keeps focus, so the person stays in it", () => {
    const { rerender } = render(<Harness gifAdapter={fakeAdapter().factory} />);
    textarea().focus();
    expect(document.activeElement).toBe(textarea());
    rerender(<Harness sending gifAdapter={fakeAdapter().factory} />);
    // A disabled box drops focus in a browser; a read-only one keeps it.
    expect(textarea()).not.toBeDisabled();
    expect(textarea()).toHaveAttribute("readonly");
    expect(document.activeElement).toBe(textarea());
    rerender(<Harness gifAdapter={fakeAdapter().factory} />);
    expect(textarea()).not.toHaveAttribute("readonly");
    expect(document.activeElement).toBe(textarea());
  });
});

describe("an emoji insert through the browser's undo stack (Party chat)", () => {
  it("puts a shortcode in as one insertText and one input event, with the draft following", async () => {
    insertText = stubInsertText();
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    await typeText("Merged and green :party");
    insertText.inputs.count = 0;
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await settle();
    expect(insertText.calls).toEqual([
      { args: ["insertText", false, "🎉 "], focused: true, start: 17, end: 23 },
    ]);
    expect(insertText.inputs.count).toBe(1);
    expect(insertText.writes).not.toHaveBeenCalled();
    expect(textarea()).toHaveValue("Merged and green 🎉 ");
    expect(shortcodes().hidden).toBe(true);
  });

  it("puts a picker pick in over the selection as one insertText and one input event", async () => {
    insertText = stubInsertText();
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    const box = textarea() as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hi there" } });
    box.setSelectionRange(3, 8);
    insertText.inputs.count = 0;
    await pickEmoji("rocket");
    expect(insertText.calls).toEqual([
      { args: ["insertText", false, "🚀"], focused: true, start: 3, end: 8 },
    ]);
    expect(insertText.inputs.count).toBe(1);
    expect(insertText.writes).not.toHaveBeenCalled();
    expect(box).toHaveValue("hi 🚀");
    expect(box.selectionStart).toBe(3 + "🚀".length);
    expect(document.activeElement).toBe(box);
  });

  it.each(["refuses", "throws", "absent"] as const)(
    "writes a pick's value once, with no input event, when execCommand %s",
    async (mode) => {
      insertText = stubInsertText(mode);
      render(<Harness gifAdapter={fakeAdapter().factory} />);
      const box = textarea() as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: "hi there" } });
      box.setSelectionRange(3, 8);
      insertText.inputs.count = 0;
      await pickEmoji("rocket");
      expect(box).toHaveValue("hi 🚀");
      expect(insertText.writes).toHaveBeenCalledTimes(1);
      expect(insertText.inputs.count).toBe(0);
    },
  );

  it.each(["refuses", "throws", "absent"] as const)(
    "writes a shortcode's value once when execCommand %s",
    async (mode) => {
      insertText = stubInsertText(mode);
      render(<Harness gifAdapter={fakeAdapter().factory} />);
      await typeText("Merged and green :party");
      insertText.inputs.count = 0;
      fireEvent.keyDown(textarea(), { key: "Enter" });
      await settle();
      expect(textarea()).toHaveValue("Merged and green 🎉 ");
      expect(insertText.writes).toHaveBeenCalledTimes(1);
      expect(insertText.inputs.count).toBe(0);
    },
  );
});
