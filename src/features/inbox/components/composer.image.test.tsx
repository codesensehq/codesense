// SPDX-License-Identifier: MIT
/**
 * Images in the Inbox composer (1:1 chat and the full composer): a drop, a paste or the "+"
 * stages a chip each (up to 8), sent together by their tokens; a file that isn't an image stages a red chip and keeps
 * Send off; a #role recipient takes none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import type { IngestedImage } from "@/tauri/commands";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));

type DragDropHandler = (event: { payload: unknown }) => void;
const handlers: DragDropHandler[] = [];
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: (handler: DragDropHandler) => {
      handlers.push(handler);
      return Promise.resolve(() => {});
    },
  }),
}));

const image = (alt: string): IngestedImage => ({
  token: `t-${alt}`,
  alt,
  mime: "image/png",
  width: 2,
  height: 3,
  bytes: 2048,
  preview: "data:image/png;base64,AA==",
});
const ingestDrop = vi.fn(async (path: string) => image(path.split("/").pop()!));
const ingestPaste = vi.fn(async (_bytes: Uint8Array) => image("Pasted image"));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  workspaceChatIngestDrop: (path: string) => ingestDrop(path),
  workspaceChatIngestPaste: (bytes: Uint8Array) => ingestPaste(bytes),
}));

import { Composer } from "./composer";
import { InboxViewProvider, clearInboxDrafts, type InboxView } from "./inbox-view-context";
import { HUMAN, buildDirectory } from "../model";

const TEAM = { org: "acme", team: "widgets" };
const AGENT = "dev-1";

function view(): InboxView {
  return {
    me: HUMAN,
    dir: buildDirectory([], []),
    messages: [],
    roles: [],
    held: [],
    drafts: "composer-image-test",
    fallbackTeam: TEAM,
    source: "live",
    replyTo: () => {},
    goTo: () => {},
  };
}

function Chat({ to = AGENT, quick = true }: { to?: string; quick?: boolean }) {
  return (
    <InboxViewProvider value={view()}>
      <div className="ibx ibx-ov">
        <Composer defaultTo={to} quick={quick} />
      </div>
    </InboxViewProvider>
  );
}

const box = () => screen.getByLabelText("Message");
const sends = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "send_inbox_as_human");

/** Lay the composer out at the origin and drop `paths` on it. */
async function dropOn(paths: string[]) {
  const root = screen.getByTestId("ibx-composer");
  root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 100 }) as DOMRect;
  document.elementFromPoint = () => root;
  await act(async () => {
    for (const h of handlers) h({ payload: { type: "drop", paths, position: { x: 10, y: 10 } } });
  });
}

beforeEach(() => {
  clearInboxDrafts();
  handlers.length = 0;
  vi.clearAllMocks();
  ingestDrop.mockClear();
  ingestPaste.mockClear();
  vi.mocked(invoke).mockImplementation(async (cmd: string) =>
    cmd === "send_inbox_as_human" ? { status: "sent", messageId: 7 } : undefined,
  );
});

describe("images in the Inbox composer", () => {
  it("stages a dropped image as a chip and sends it alone by its token", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/cat.png"]);
    const chip = screen.getByTestId("ibx-image");
    expect(chip.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(chip.textContent).toContain("cat.png");
    expect(chip.textContent).toContain("2.0 KB");
    // Its own row above the box.
    const row = screen.getByTestId("ibx-image-stage");
    expect(row.contains(box())).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(
      expect.objectContaining({
        team: TEAM,
        to: `@${AGENT}`,
        text: "",
        imageTokens: ["t-cat.png"],
      }),
    );
    expect(sends()[0]![1]).toEqual(expect.objectContaining({ media: null }));
    await waitFor(() => expect(screen.queryByTestId("ibx-image")).toBeNull());
  });

  it("sends the image with the text on Enter", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/cat.png"]);
    fireEvent.change(box(), { target: { value: "this one?" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(
      expect.objectContaining({ text: "this one?", imageTokens: ["t-cat.png"] }),
    );
  });

  it("stages a pasted image, and lets text on the clipboard win", async () => {
    render(<Chat />);
    const file = new File([new Uint8Array(4)], "image.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: { getData: () => "a table", files: [file] } });
    });
    expect(ingestPaste).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: { getData: () => "", files: [file] } });
    });
    expect(ingestPaste).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("ibx-image").textContent).toContain("Pasted image");
  });

  it("stages the file chosen with the + button", async () => {
    render(<Chat />);
    expect(screen.getByTestId("compose-attach")).toHaveAccessibleName("Attach an image");
    const file = new File([new Uint8Array(4)], "cat.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(screen.getByTestId("compose-attach-input"), { target: { files: [file] } });
    });
    expect(ingestPaste).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("ibx-image")).toBeTruthy();
  });

  it("stages a red chip for a file that isn't an image, and keeps Send off until it is removed", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/report.pdf"]);
    expect(screen.queryByTestId("ibx-image")).toBeNull();
    expect(screen.getByTestId("ibx-image-refused").textContent).toBe(
      "report.pdf · only images can be sent here",
    );
    fireEvent.change(box(), { target: { value: "hi" } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(sends()).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("Remove file"));
    expect(screen.queryByTestId("ibx-image-refused")).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeDisabled();
  });

  it("stages every image of a multi-file drop, and says what it skipped", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/a.png", "/Users/me/notes.txt", "/Users/me/b.png"]);
    expect(ingestDrop.mock.calls.map(([path]) => path)).toEqual([
      "/Users/me/a.png",
      "/Users/me/b.png",
    ]);
    expect(screen.getAllByTestId("ibx-image")).toHaveLength(2);
    expect(screen.getByTestId("ibx-image-note").textContent).toBe(
      "Skipped 1 file that isn't an image.",
    );
  });

  it("shows the host's refusal, here an oversize paste, and stages nothing", async () => {
    render(<Chat />);
    const big = new File([new Uint8Array(4)], "big.png", { type: "image/png" });
    Object.defineProperty(big, "size", { value: 9 * 1024 * 1024 });
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: { getData: () => "", files: [big] } });
    });
    expect(ingestPaste).not.toHaveBeenCalled();
    expect(screen.getByTestId("ibx-image-note").textContent).toBe("That image is over 8 MB.");
    expect(screen.queryByTestId("ibx-image")).toBeNull();
  });

  it("keeps the image when the send fails", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === "send_inbox_as_human" ? { status: "invalid", message: "refused" } : undefined,
    );
    render(<Chat />);
    await dropOn(["/Users/me/cat.png"]);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("ibx-send-failed")).toBeTruthy());
    expect(screen.getByTestId("ibx-image")).toBeTruthy();
  });

  it("stages three images, one chip each, and removes one on its own", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/a.png", "/Users/me/b.png"]);
    const file = new File([new Uint8Array(4)], "c.png", { type: "image/png" });
    ingestPaste.mockResolvedValueOnce(image("c.png"));
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: { getData: () => "", files: [file] } });
    });
    const chips = screen.getAllByTestId("ibx-image");
    expect(chips.map((c) => c.textContent)).toEqual([
      expect.stringContaining("a.png"),
      expect.stringContaining("b.png"),
      expect.stringContaining("c.png"),
    ]);
    fireEvent.click(within(chips[1]!).getByLabelText("Remove image"));
    const left = screen.getAllByTestId("ibx-image");
    expect(left.map((c) => c.textContent)).toEqual([
      expect.stringContaining("a.png"),
      expect.stringContaining("c.png"),
    ]);
  });

  it("stages the several files chosen with the + button", async () => {
    render(<Chat />);
    const files = ["a", "b"].map(
      (n) => new File([new Uint8Array(4)], `${n}.png`, { type: "image/png" }),
    );
    ingestPaste.mockResolvedValueOnce(image("a.png")).mockResolvedValueOnce(image("b.png"));
    await act(async () => {
      fireEvent.change(screen.getByTestId("compose-attach-input"), { target: { files } });
    });
    expect(screen.getAllByTestId("ibx-image")).toHaveLength(2);
  });

  it("sends three images with the text as one message, tokens in the order staged", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/a.png", "/Users/me/b.png", "/Users/me/c.png"]);
    fireEvent.change(box(), { target: { value: "these three" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(
      expect.objectContaining({
        text: "these three",
        imageTokens: ["t-a.png", "t-b.png", "t-c.png"],
        media: null,
      }),
    );
    await waitFor(() => expect(screen.queryByTestId("ibx-image")).toBeNull());
  });

  it("keeps every image when the send does not go, and Retry sends the same tokens", async () => {
    let attempt = 0;
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== "send_inbox_as_human") return undefined;
      attempt += 1;
      if (attempt === 1) throw new Error("could not reach the app");
      return { status: "sent", messageId: 7 };
    });
    render(<Chat />);
    await dropOn(["/Users/me/a.png", "/Users/me/b.png", "/Users/me/c.png"]);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByTestId("ibx-send-failed")).toBeTruthy());
    expect(screen.getAllByTestId("ibx-image")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1]![1]).toEqual(sends()[0]![1]);
    expect(sends()[1]![1]).toEqual(
      expect.objectContaining({ imageTokens: ["t-a.png", "t-b.png", "t-c.png"] }),
    );
  });

  it("takes eight images, says the limit is 8 for a ninth, and keeps the first 8", async () => {
    render(<Chat />);
    const names = Array.from({ length: 9 }, (_, i) => `/Users/me/${i + 1}.png`);
    await dropOn(names);
    const chips = screen.getAllByTestId("ibx-image");
    expect(chips).toHaveLength(8);
    expect(chips[7]!.textContent).toContain("8.png");
    expect(screen.getByTestId("ibx-image-note").textContent).toMatch(/limit is 8/);
    // One more, added by itself, is refused the same way.
    const file = new File([new Uint8Array(4)], "10.png", { type: "image/png" });
    ingestPaste.mockResolvedValueOnce(image("10.png"));
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: { getData: () => "", files: [file] } });
    });
    expect(screen.getAllByTestId("ibx-image")).toHaveLength(8);
    expect(screen.getByTestId("ibx-image-note").textContent).toMatch(/limit is 8/);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect((sends()[0]![1] as { imageTokens: string[] }).imageTokens).toEqual(
      Array.from({ length: 8 }, (_, i) => `t-${i + 1}.png`),
    );
  });

  it("takes no image for a #role recipient: no + button, and a drop does nothing", async () => {
    render(<Chat to="#reviewer" />);
    expect(screen.queryByTestId("compose-attach")).toBeNull();
    await dropOn(["/Users/me/cat.png"]);
    expect(ingestDrop).not.toHaveBeenCalled();
    expect(screen.queryByTestId("ibx-image")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  it("works in the full composer too", async () => {
    render(<Chat quick={false} />);
    await dropOn(["/Users/me/cat.png"]);
    expect(screen.getByTestId("ibx-image")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![1]).toEqual(expect.objectContaining({ imageTokens: ["t-cat.png"] }));
  });
});
