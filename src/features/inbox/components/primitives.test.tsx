// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const readInboxMedia = vi.hoisted(() => vi.fn());
const loadInboxMedia = vi.hoisted(() => vi.fn());
const bridgeResolveOpenTarget = vi.hoisted(() => vi.fn());
const bridgeOpenTargetUpstream = vi.hoisted(() => vi.fn());
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  readInboxMedia,
  loadInboxMedia,
  bridgeResolveOpenTarget,
  bridgeOpenTargetUpstream,
}));
const openFileInTeam = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam }));
vi.mock("@/features/weft/components/inbox-message-content", () => ({
  InboxMessageContent: ({
    text,
    contentType,
    live,
  }: {
    text: string;
    contentType?: string;
    live?: boolean;
  }) => (
    <p data-content-type={contentType} data-live={String(!!live)}>
      {text}
    </p>
  ),
}));

import type { InboxMediaAttachment } from "@/tauri/commands";
import { GIF_PROVIDERS } from "@/shared/lib/gif-providers";
import { useOrgStore } from "@/shared/stores/org-store";
import { fixtureMessages } from "../fixtures";
import { MessageBody } from "./primitives";
import { useRemoteFileView } from "@/features/viewer/lib/remote-file-view";

const SHA = "a".repeat(64);
const base = { ...fixtureMessages()[0]!, via: null, id: 7, text: "" };
const team = base.team;

const image = (over: Partial<InboxMediaAttachment> = {}): InboxMediaAttachment => ({
  kind: "image",
  sha256: SHA,
  mime: "image/gif",
  width: 320,
  height: 180,
  alt: "a cat waving",
  sourceUrl: "https://media.example/cat.gif",
  sourceHost: "media.example",
  state: "cached",
  retryable: false,
  ...over,
});
const withMedia = (a: InboxMediaAttachment, text = "") => ({ ...base, text, attachments: [a] });

beforeEach(() => {
  readInboxMedia.mockReset().mockResolvedValue(new Blob(["GIF89a"], { type: "image/gif" }));
  loadInboxMedia.mockReset().mockResolvedValue(undefined);
  bridgeResolveOpenTarget.mockReset();
  bridgeOpenTargetUpstream.mockReset();
  openFileInTeam.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:cat");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/** Turn the OS Reduce Motion setting on for the rest of the test. */
function reduceMotion() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduce"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe("MessageBody image attachments", () => {
  it("shows a cached image inline, read through the app by team, message and hash", async () => {
    render(<MessageBody m={withMedia(image(), "look")} />);
    expect(screen.getByText("look")).toBeTruthy();
    expect(screen.getByText("Loading GIF…")).toBeTruthy();
    const img = await screen.findByAltText("a cat waving");
    expect(readInboxMedia).toHaveBeenCalledWith(team, 7, SHA);
    expect(img.getAttribute("src")).toBe("blob:cat");
    fireEvent.load(img);
    expect(screen.queryByText("Loading GIF…")).toBeNull();
    expect(img.closest("figure")!.className).toBe("ibx-media");
  });

  it("shows every image of a message, in order, each read by its own hash", async () => {
    const shas = ["1", "2", "3"].map((c) => c.repeat(64));
    const m = {
      ...base,
      text: "three",
      attachments: shas.map((sha256, i) =>
        image({ sha256, alt: `pic ${i + 1}`, mime: "image/png" }),
      ),
    };
    const { container } = render(<MessageBody m={m} />);
    await waitFor(() => expect(container.querySelectorAll("figure")).toHaveLength(3));
    expect(
      [...container.querySelectorAll("figure")].map(
        (f) => f.getAttribute("aria-label") ?? f.textContent,
      ),
    ).toHaveLength(3);
    expect(readInboxMedia.mock.calls.map((c) => c[2])).toEqual(shas);
    const alts = (await screen.findAllByRole("img")).map((i) => i.getAttribute("alt"));
    expect(alts).toEqual(["pic 1", "pic 2", "pic 3"]);
  });

  it("leaves out the empty text of a media-only message", () => {
    const { container } = render(<MessageBody m={withMedia(image())} />);
    expect(container.querySelector("p")).toBeNull();
  });

  it("says when a cached image can't be read", async () => {
    readInboxMedia.mockRejectedValue(new Error("media unavailable"));
    render(<MessageBody m={withMedia(image())} />);
    expect(await screen.findByText("Couldn't load this image. a cat waving")).toBeTruthy();
  });

  it("revokes the image's object URL on unmount", async () => {
    const { unmount } = render(<MessageBody m={withMedia(image())} />);
    await screen.findByAltText("a cat waving");
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cat");
  });

  it("reads an image once for every view of it, and revokes it when the last one goes", async () => {
    const first = render(<MessageBody m={withMedia(image())} />);
    const second = render(<MessageBody m={{ ...withMedia(image()), id: 8 }} />);
    await waitFor(() => expect(screen.getAllByAltText("a cat waving")).toHaveLength(2));
    expect(readInboxMedia).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(readInboxMedia.mock.calls[0]![0]).toEqual(team);
    first.unmount();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    second.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cat");
  });

  it("renders the text of an html message with an image as a markdown caption", () => {
    render(<MessageBody m={{ ...withMedia(image(), "<b>look</b>"), contentType: "html" }} />);
    const caption = screen.getByText("<b>look</b>");
    expect(caption.dataset.contentType).toBe("markdown");
    expect(caption.dataset.live).toBe("false");
  });

  it("opens the image in a lightbox that Esc closes", async () => {
    render(<MessageBody m={withMedia(image())} />);
    await screen.findByAltText("a cat waving");
    fireEvent.click(screen.getByRole("button", { name: "Open GIF: a cat waving" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("a cat waving");
    expect(dialog.textContent).toContain("GIF · 320 × 180");
    expect(
      screen.getByRole("link", { name: "Open source page · media.example ↗" }).getAttribute("href"),
    ).toBe("https://media.example/cat.gif");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("pending: says why and loads on request", async () => {
    render(<MessageBody m={withMedia(image({ state: "pending", sha256: undefined }))} />);
    const card = screen.getByTestId("ibx-media-card");
    expect(card.textContent).toContain("GIF · not on your auto-load list");
    fireEvent.click(
      screen.getByRole("button", { name: "Load GIF from media.example: a cat waving" }),
    );
    expect(loadInboxMedia).toHaveBeenCalledWith(team, 7);
    expect(card.textContent).toContain("Loading GIF…");
    expect(readInboxMedia).not.toHaveBeenCalled();
  });

  it("pending: shows the load error and lets the person try again", async () => {
    loadInboxMedia.mockRejectedValue(new Error("media is off in team config"));
    render(<MessageBody m={withMedia(image({ state: "pending", reason: "ask" }))} />);
    expect(screen.getByTestId("ibx-media-card").textContent).toContain(
      `GIF · ${team.team} asks before loading`,
    );
    const load = screen.getByRole("button", { name: /^Load GIF from/ });
    fireEvent.click(load);
    expect(await screen.findByText("media is off in team config")).toBeTruthy();
    expect((load as HTMLButtonElement).disabled).toBe(false);
  });

  it("pending with reason off: says media is off, with no Load", () => {
    render(<MessageBody m={withMedia(image({ state: "pending", reason: "off" }))} />);
    expect(screen.getByTestId("ibx-media-card").textContent).toContain(
      `GIF · media is off in ${team.team}'s team config`,
    );
    expect(screen.queryByRole("button", { name: /Load/ })).toBeNull();
  });

  it("blocked: says media is off and links its source, with no Load", () => {
    render(<MessageBody m={withMedia(image({ state: "blocked" }))} />);
    expect(screen.getByTestId("ibx-media-card").textContent).toContain(
      `GIF · media is off in ${team.team}'s team config`,
    );
    expect(screen.getByRole("link", { name: "media.example ↗" }).getAttribute("href")).toBe(
      "https://media.example/cat.gif",
    );
    expect(screen.queryByRole("button", { name: /Load/ })).toBeNull();
  });

  it("failed: names the failure, with Retry only when it can be retried", () => {
    const { unmount } = render(
      <MessageBody m={withMedia(image({ state: "failed", reason: "size", retryable: true }))} />,
    );
    expect(screen.getByTestId("ibx-media-card").textContent).toContain(
      "Couldn't load this GIF. The file is over 8 MB.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry GIF: a cat waving" }));
    expect(loadInboxMedia).toHaveBeenCalledWith(team, 7);
    unmount();
    const { unmount: unmount2 } = render(
      <MessageBody
        m={withMedia(image({ state: "failed", mime: "image/png", sourceHost: "cdn.example" }))}
      />,
    );
    expect(screen.getByTestId("ibx-media-card").textContent).toContain(
      "Couldn't load this image. cdn.example didn't answer.",
    );
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
    unmount2();
    render(<MessageBody m={withMedia(image({ state: "failed", reason: "changed" }))} />);
    expect(screen.getByTestId("ibx-media-card").textContent).toContain(
      "Couldn't load this GIF. The source now serves a different image.",
    );
  });

  it("a failed card's Retry names the kind and the alt", () => {
    const { unmount } = render(
      <MessageBody m={withMedia(image({ state: "failed", reason: "size", retryable: true }))} />,
    );
    const retry = screen.getByRole("button", { name: "Retry GIF: a cat waving" });
    expect(retry.textContent).toBe("Retry");
    unmount();
    render(
      <MessageBody
        m={withMedia(
          image({ state: "failed", reason: "size", retryable: true, mime: "image/png" }),
        )}
      />,
    );
    expect(screen.getByRole("button", { name: "Retry Image: a cat waving" }).textContent).toBe(
      "Retry",
    );
  });
});

describe("MessageBody provider attribution", () => {
  const giphy = { sourceUrl: "https://media.giphy.com/a.gif", sourceHost: "media.giphy.com" };
  const klipy = { sourceUrl: "https://static.klipy.com/a.gif", sourceHost: "static.klipy.com" };
  const caption = () => screen.queryByText(GIF_PROVIDERS.giphy.poweredBy);
  /** The lightbox's size and provider line, opened from the inline image. */
  async function lightboxLine() {
    await screen.findByAltText("a cat waving");
    fireEvent.click(screen.getByRole("button", { name: "Open GIF: a cat waving" }));
    const dialog = await screen.findByRole("dialog");
    return dialog.querySelector(".row2 > span")!.textContent;
  }

  it("shows GIPHY's poweredBy under a GIPHY image in every state", async () => {
    for (const state of ["cached", "pending", "blocked", "failed"] as const) {
      const { unmount } = render(<MessageBody m={withMedia(image({ ...giphy, state }))} />);
      expect(caption(), state).toBeTruthy();
      unmount();
    }
  });

  it("follows the claim, then the final host, then the URL's host", () => {
    const cases: [Partial<InboxMediaAttachment>, boolean][] = [
      // Redirected to GIPHY from a plain URL: the final host decides.
      [{ mediaProvider: "giphy" }, true],
      // A GIPHY URL redirected off GIPHY.
      [{ ...giphy, mediaProvider: "none" }, false],
      // An old message, no mediaProvider: the URL's host.
      [{ ...giphy }, true],
      // The sender's claim.
      [{ provider: "giphy", providerId: "abc", mediaProvider: "giphy" }, true],
      [{ sourceHost: "giphy.com.evil.test" }, false],
      [{}, false],
    ];
    for (const [over, shown] of cases) {
      const { unmount } = render(<MessageBody m={withMedia(image(over))} />);
      expect(!!caption(), JSON.stringify(over)).toBe(shown);
      unmount();
    }
  });

  it("a GIPHY GIF shows GIPHY's poweredBy under the image and in the lightbox", async () => {
    render(<MessageBody m={withMedia(image(giphy))} />);
    expect(caption()).toBeTruthy();
    expect(await lightboxLine()).toBe(`GIF · 320 × 180 · ${GIF_PROVIDERS.giphy.poweredBy}`);
  });

  it("a KLIPY GIF shows KLIPY's poweredBy in the lightbox, with no caption under the image", async () => {
    render(<MessageBody m={withMedia(image(klipy))} />);
    expect(screen.queryByText(GIF_PROVIDERS.klipy.poweredBy)).toBeNull();
    expect(caption()).toBeNull();
    expect(await lightboxLine()).toBe(`GIF · 320 × 180 · ${GIF_PROVIDERS.klipy.poweredBy}`);
  });

  it("media with no provider shows no attribution", async () => {
    render(<MessageBody m={withMedia(image())} />);
    expect(document.querySelector(".ibx-media-attr")).toBeNull();
    expect(await lightboxLine()).toBe("GIF · 320 × 180");
  });
});

describe("MessageBody animated images under Reduce Motion", () => {
  it("plays a GIF on its own when Reduce Motion is off", async () => {
    render(<MessageBody m={withMedia(image())} />);
    fireEvent.load(await screen.findByAltText("a cat waving"));
    expect(screen.queryByRole("button", { name: "Play GIF" })).toBeNull();
  });

  it("shows a still frame with Play, plays on Pause's press, and pauses off-screen", async () => {
    reduceMotion();
    let offScreen: (entries: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: typeof offScreen) {
          offScreen = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<MessageBody m={withMedia(image())} />);
    const img = await screen.findByAltText("a cat waving");
    expect(screen.queryByRole("button", { name: "Play GIF" })).toBeNull();
    fireEvent.load(img);
    const figure = img.closest("figure")!;
    expect(figure.classList.contains("still")).toBe(true);
    const play = screen.getByRole("button", { name: "Play GIF" });
    expect(play.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(play);
    expect(figure.classList.contains("still")).toBe(false);
    expect(screen.getByRole("button", { name: "Pause GIF" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    act(() => offScreen([{ isIntersecting: false }]));
    expect(figure.classList.contains("still")).toBe(true);
    expect(screen.getByRole("button", { name: "Play GIF" })).toBeTruthy();
  });

  it("leaves a still image alone under Reduce Motion", async () => {
    reduceMotion();
    render(<MessageBody m={withMedia(image({ mime: "image/png" }))} />);
    fireEvent.load(await screen.findByAltText("a cat waving"));
    expect(screen.queryByRole("button", { name: "Play GIF" })).toBeNull();
  });
});

describe("MessageBody Open chip", () => {
  const target = { ...team, path: "docs/plan.md", contentRoot: "/orgs/x/default/content" };
  beforeEach(() => {
    useOrgStore.setState({
      orgs: [{ slug: team.org, org_root: "/orgs/x", teams: [{ name: team.team }] }],
    } as unknown as Partial<ReturnType<typeof useOrgStore.getState>>);
  });

  it("opens the primary file as the person's own open, resolved inside the message's team", async () => {
    bridgeResolveOpenTarget.mockResolvedValue(target);
    render(<MessageBody m={{ ...base, text: "review this", primaryFile: "docs/plan.md" }} />);
    fireEvent.click(screen.getByRole("button", { name: "docs/plan.md" }));
    await waitFor(() => expect(openFileInTeam).toHaveBeenCalledWith(target, {}));
    expect(bridgeResolveOpenTarget).toHaveBeenCalledWith(
      `/orgs/x/${team.team}/content/inbox.html`,
      "docs/plan.md",
      team.team,
    );
  });

  it("opens a path#fragment the team doesn't hold as the path, at the fragment", async () => {
    bridgeResolveOpenTarget.mockImplementation(async (_page: string, path: string) => {
      if (path.includes("#")) throw new Error("not-found: docs/plan.md#goals");
      return target;
    });
    render(<MessageBody m={{ ...base, primaryFile: "docs/plan.md#goals" }} />);
    fireEvent.click(screen.getByRole("button", { name: "docs/plan.md#goals" }));
    await waitFor(() => expect(openFileInTeam).toHaveBeenCalledWith(target, { hash: "#goals" }));
    expect(bridgeResolveOpenTarget).toHaveBeenLastCalledWith(
      `/orgs/x/${team.team}/content/inbox.html`,
      "docs/plan.md",
      team.team,
    );
  });

  it("falls back to an open-file click, and shows an open that fails", async () => {
    bridgeResolveOpenTarget.mockRejectedValue(new Error("refused: outside the team"));
    render(
      <MessageBody m={{ ...base, onClick: { type: "open-file", path: "reports/today.html" } }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "reports/today.html" }));
    expect((await screen.findByRole("alert")).textContent).toBe("refused: outside the team");
    expect(openFileInTeam).not.toHaveBeenCalled();
  });

  it("shows a file merged on the team's remote but not on this Mac yet, read-only", async () => {
    bridgeResolveOpenTarget.mockRejectedValue(
      new Error("not-found: /orgs/x/default/content/d/m.html"),
    );
    const remote = { ...target, path: "d/m.html", branch: "origin/main", text: "<h1>m</h1>" };
    bridgeOpenTargetUpstream.mockResolvedValue(remote);
    render(<MessageBody m={{ ...base, onClick: { type: "open-file", path: "d/m.html" } }} />);
    fireEvent.click(screen.getByRole("button", { name: "d/m.html" }));
    await waitFor(() => expect(useRemoteFileView.getState().file).toEqual(remote));
    expect(bridgeOpenTargetUpstream).toHaveBeenCalledWith(
      `/orgs/x/${team.team}/content/inbox.html`,
      "d/m.html",
      team.team,
    );
    expect(openFileInTeam).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    useRemoteFileView.setState({ file: null });
  });

  it("gives the real error when the remote lacks the file too", async () => {
    bridgeResolveOpenTarget.mockRejectedValue(new Error("not-found: d/gone.html"));
    bridgeOpenTargetUpstream.mockRejectedValue(new Error("not-found: d/gone.html"));
    render(<MessageBody m={{ ...base, onClick: { type: "open-file", path: "d/gone.html" } }} />);
    fireEvent.click(screen.getByRole("button", { name: "d/gone.html" }));
    expect((await screen.findByRole("alert")).textContent).toBe("not-found: d/gone.html");
    expect(useRemoteFileView.getState().file).toBeNull();
  });

  it("says so when the message's team isn't synced here", async () => {
    useOrgStore.setState({ orgs: [] } as unknown as Partial<
      ReturnType<typeof useOrgStore.getState>
    >);
    render(<MessageBody m={{ ...base, primaryFile: "docs/plan.md" }} />);
    fireEvent.click(screen.getByRole("button", { name: "docs/plan.md" }));
    expect((await screen.findByRole("alert")).textContent).toBe("unavailable: unknown synced team");
    expect(bridgeResolveOpenTarget).not.toHaveBeenCalled();
  });

  it("is absent when the message names no file", () => {
    render(<MessageBody m={{ ...base, text: "hi" }} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("MessageBody lone emoji", () => {
  it("draws one to three emoji alone large, with no bubble", () => {
    const { container } = render(<MessageBody m={{ ...base, text: "🎉 👍🏽" }} />);
    expect(container.querySelector(".ibx-lone")?.textContent).toBe("🎉 👍🏽");
  });

  it("draws an emoji beside words as it always has", () => {
    const { container } = render(<MessageBody m={{ ...base, text: "ship it 🚀" }} />);
    expect(container.querySelector(".ibx-lone")).toBeNull();
    expect(screen.getByText("ship it 🚀")).toBeTruthy();
  });

  it("draws an emoji caption on an image as a caption", async () => {
    const { container } = render(<MessageBody m={withMedia(image(), "🎉")} />);
    await screen.findByAltText("a cat waving");
    expect(container.querySelector(".ibx-lone")).toBeNull();
  });

  it("leaves terminal-typed text and HTML as they are", () => {
    const { container, rerender } = render(
      <MessageBody m={{ ...base, text: "🎉", via: "terminal" }} />,
    );
    expect(container.querySelector(".ibx-lone")).toBeNull();
    rerender(<MessageBody m={{ ...base, text: "🎉", contentType: "html" }} />);
    expect(container.querySelector(".ibx-lone")).toBeNull();
  });
});
