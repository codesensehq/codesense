// SPDX-License-Identifier: MIT
/**
 * The composer's GIF button, picker and stage, with the real kit picker and a fake adapter.
 */
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { HumanMedia } from "@/tauri/commands";
import { TILE_XS_BELOW_PX } from "@/shared/tiling/size-class";
import type { GifAdapter } from "../lib/gif-act";
import {
  ARCHIVED_ERROR,
  GIF_POPOVER_MIN_PX,
  WorkspaceChatCompose,
  type WorkspaceChatComposeProps,
} from "./workspace-chat-compose";

const TEAM = { org: "acme", team: "core" };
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

type Props = Partial<WorkspaceChatComposeProps> & { initialMedia?: DraftGif | null };
function Harness({ initialMedia = null, ...props }: Props) {
  const [text, setText] = useState("");
  const [media, setMedia] = useState<DraftGif | null>(initialMedia);
  return (
    <section className="wc">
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

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the GIF button and picker", () => {
  it("is the first item in the foot, labelled, and opens the picker with focus in search", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    const foot = document.querySelector(".wc-compose__foot")!;
    expect(foot.firstElementChild).toBe(gifButton());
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

describe("staging and alt", () => {
  it("stages a pick between 'posting as' and the textarea, focuses alt and reads Replace GIF", async () => {
    const w = fakeAdapter();
    render(<Harness gifAdapter={w.factory} />);
    await openAndPick(w);
    const stage = document.querySelector(".wc-gif-stage .gs")!;
    const who = document.querySelector(".wc-compose__who")!;
    expect(who.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      stage.compareDocumentPosition(textarea()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(stage.querySelector(".gs-in"));
    expect((document.activeElement as HTMLInputElement).value).toBe("Ship it");
    expect(gifButton()).toHaveAttribute("aria-label", "Replace GIF");
  });

  it("Enter in alt moves to the message and never sends", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness initialMedia={staged()} onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    const alt = document.querySelector<HTMLInputElement>(".gs-in")!;
    alt.focus();
    fireEvent.keyDown(alt, { key: "Enter" });
    expect(document.activeElement).toBe(textarea());
    expect(onSend).not.toHaveBeenCalled();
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

  it("disables Send while alt is blank", () => {
    render(<Harness initialMedia={staged()} gifAdapter={fakeAdapter().factory} />);
    const send = screen.getByTestId("workspace-chat-send");
    expect(send).not.toBeDisabled();
    const alt = document.querySelector<HTMLInputElement>(".gs-in")!;
    alt.value = "  ";
    act(() => {
      alt.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(send).toBeDisabled();
  });

  it("sends a GIF alone with its media, then clears the stage", async () => {
    const onSend = vi.fn<(text: string, media?: HumanMedia) => Promise<void>>(async () => {});
    render(<Harness initialMedia={staged()} onSend={onSend} gifAdapter={fakeAdapter().factory} />);
    const alt = document.querySelector<HTMLInputElement>(".gs-in")!;
    alt.value = "A ship";
    act(() => {
      alt.dispatchEvent(new Event("input", { bubbles: true }));
    });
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

  it.each([".gs-thumb", ".gs-x", ".gs-in"])(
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
  afterEach(() => vi.unstubAllGlobals());
  const resize = (width: number, height: number) =>
    act(() => {
      for (const o of observers)
        o.cb(
          [{ contentRect: { width, height } } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
    });

  it("measures its own .wc", () => {
    render(<Harness gifAdapter={fakeAdapter().factory} />);
    expect(observers.map((o) => o.el)).toContain(document.querySelector(".wc"));
  });

  it.each([
    [GIF_POPOVER_MIN_PX + 20, GIF_POPOVER_MIN_PX + 20, false, false],
    [GIF_POPOVER_MIN_PX + 100, GIF_POPOVER_MIN_PX - 1, true, false],
    [TILE_XS_BELOW_PX - 1, GIF_POPOVER_MIN_PX + 100, true, true],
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
