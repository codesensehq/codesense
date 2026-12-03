// SPDX-License-Identifier: MIT
/**
 * Images in the Inbox composer (1:1 chat and the full composer): a drop, a paste or the "+"
 * stages one chip, sent by its token; a file that isn't an image stages a red chip and keeps
 * Send off; a #role recipient takes none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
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
      expect.objectContaining({ team: TEAM, to: `@${AGENT}`, text: "", imageToken: "t-cat.png" }),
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
      expect.objectContaining({ text: "this one?", imageToken: "t-cat.png" }),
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

  it("keeps the first image of several files, and says so", async () => {
    render(<Chat />);
    await dropOn(["/Users/me/a.png", "/Users/me/b.png"]);
    expect(ingestDrop).toHaveBeenCalledTimes(1);
    expect(ingestDrop).toHaveBeenCalledWith("/Users/me/a.png");
    expect(screen.getByTestId("ibx-image-note").textContent).toBe(
      "Took the first image of the 2 files dropped.",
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
    expect(sends()[0]![1]).toEqual(expect.objectContaining({ imageToken: "t-cat.png" }));
  });
});
