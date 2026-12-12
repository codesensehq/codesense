// SPDX-License-Identifier: MIT
/**
 * The composer's dropped and pasted images: staged as one chip, sent by their token, and
 * replaced by a GIF (or replacing one).
 */
import { useState } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@/test-utils";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { IngestedImage } from "@/tauri/commands";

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
  bytes: 20,
  preview: "data:image/png;base64,AA==",
});
const ingestDrop = vi.fn(async (path: string) => image(path.split("/").pop()!));
const ingestPaste = vi.fn(async (_bytes: Uint8Array) => image("Pasted image"));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  workspaceChatIngestDrop: (path: string) => ingestDrop(path),
  workspaceChatIngestPaste: (bytes: Uint8Array) => ingestPaste(bytes),
}));

import { WorkspaceChatCompose, type WorkspaceChatComposeProps } from "./workspace-chat-compose";

const TEAM = { org: "acme", team: "core" };
const gif: DraftGif = {
  provider: "giphy",
  id: "g1",
  url: "https://media.giphy.com/g1.gif",
  title: "Ship it",
  alt: "Ship it",
  previewData: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
  width: 4,
  height: 3,
  team: TEAM,
};

function Harness({
  initialMedia = null,
  ...props
}: Partial<WorkspaceChatComposeProps> & {
  initialMedia?: DraftGif | null;
}) {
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
        gifTeam={null}
        {...props}
      />
      <button type="button" data-testid="harness-stage-gif" onClick={() => setMedia(gif)} />
    </section>
  );
}

/** Lay the composer out at the origin and drop `paths` on it. */
async function dropOn(paths: string[]) {
  const form = screen.getByTestId("workspace-chat-compose");
  form.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 100 }) as DOMRect;
  document.elementFromPoint = () => form;
  await act(async () => {
    for (const h of handlers) h({ payload: { type: "drop", paths, position: { x: 10, y: 10 } } });
  });
}

beforeEach(() => {
  handlers.length = 0;
  ingestDrop.mockClear();
  ingestPaste.mockClear();
});

describe("a dropped or pasted image", () => {
  it("stages as a chip with its preview and name, and sends alone by its token", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness onSend={onSend} />);
    await dropOn(["/Users/me/cat.png"]);
    const chip = screen.getByTestId("workspace-chat-image");
    expect(chip.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(chip.textContent).toContain("cat.png");
    expect(chip.textContent).toContain("20 B");
    const send = screen.getByTestId("workspace-chat-send");
    expect(send).not.toBeDisabled();
    await act(async () => fireEvent.click(send));
    expect(onSend).toHaveBeenCalledWith("", undefined, ["t-cat.png"]);
    expect(screen.queryByTestId("workspace-chat-image")).toBeNull();
  });

  it("shows a drop zone with the cap while a drag is over it", async () => {
    render(<Harness />);
    const form = screen.getByTestId("workspace-chat-compose");
    form.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 100 }) as DOMRect;
    document.elementFromPoint = () => form;
    await act(async () => {
      for (const h of handlers) h({ payload: { type: "over", position: { x: 10, y: 10 } } });
    });
    expect(screen.getByTestId("workspace-chat-drop-zone").textContent).toBe(
      "Drop to attach · Images up to 8 MB",
    );
    await act(async () => {
      for (const h of handlers) h({ payload: { type: "leave" } });
    });
    expect(screen.queryByTestId("workspace-chat-drop-zone")).toBeNull();
  });

  it("is removed by its Remove button", async () => {
    render(<Harness />);
    await dropOn(["/cat.png"]);
    fireEvent.click(screen.getByLabelText("Remove image"));
    expect(screen.queryByTestId("workspace-chat-image")).toBeNull();
    expect(screen.getByTestId("workspace-chat-send")).toBeDisabled();
  });

  it("adds a second drop to the staged images, and a multi-file drop stages them all", async () => {
    render(<Harness />);
    await dropOn(["/a.png"]);
    await dropOn(["/b.png", "/c.png"]);
    const chips = screen.getAllByTestId("workspace-chat-image");
    expect(chips.map((c) => c.textContent)).toEqual([
      expect.stringContaining("a.png"),
      expect.stringContaining("b.png"),
      expect.stringContaining("c.png"),
    ]);
  });

  it("sends three images by their tokens, in order, and removes one on its own", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness onSend={onSend} />);
    await dropOn(["/a.png", "/b.png", "/c.png"]);
    fireEvent.click(
      within(screen.getAllByTestId("workspace-chat-image")[1]!).getByLabelText("Remove image"),
    );
    expect(screen.getAllByTestId("workspace-chat-image")).toHaveLength(2);
    await act(async () => fireEvent.click(screen.getByTestId("workspace-chat-send")));
    expect(onSend).toHaveBeenCalledWith("", undefined, ["t-a.png", "t-c.png"]);
    expect(screen.queryByTestId("workspace-chat-image")).toBeNull();
  });

  it("says the limit is 8 for a ninth image and keeps the first 8", async () => {
    render(<Harness />);
    await dropOn(Array.from({ length: 9 }, (_, i) => `/${i + 1}.png`));
    expect(screen.getAllByTestId("workspace-chat-image")).toHaveLength(8);
    expect(screen.getByTestId("workspace-chat-stage-note").textContent).toMatch(/limit is 8/);
  });

  it("stages a red chip for a non-image file, with Send off until it is removed", async () => {
    render(<Harness />);
    await dropOn(["/Users/me/report.pdf"]);
    expect(screen.queryByTestId("workspace-chat-image")).toBeNull();
    expect(screen.getByTestId("workspace-chat-image-refused").textContent).toBe(
      "report.pdf · only images can be sent here",
    );
    fireEvent.change(screen.getByLabelText("Compose message"), { target: { value: "hi" } });
    expect(screen.getByTestId("workspace-chat-send")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Remove file"));
    expect(screen.queryByTestId("workspace-chat-image-refused")).toBeNull();
    expect(screen.getByTestId("workspace-chat-send")).not.toBeDisabled();
  });

  it("stages the file chosen with the + button like a paste of it", async () => {
    render(<Harness />);
    const file = new File([new Uint8Array(4)], "cat.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(screen.getByTestId("compose-attach-input"), { target: { files: [file] } });
    });
    expect(ingestPaste).toHaveBeenCalled();
    expect(screen.getByTestId("workspace-chat-image").textContent).toContain("Pasted image");
  });

  it("refuses a file chosen with + that isn't an image", async () => {
    render(<Harness />);
    const file = new File(["x"], "notes.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.change(screen.getByTestId("compose-attach-input"), { target: { files: [file] } });
    });
    expect(ingestPaste).not.toHaveBeenCalled();
    expect(screen.getByTestId("workspace-chat-image-refused").textContent).toBe(
      "notes.txt · only images can be sent here",
    );
  });

  it("stages a pasted image", async () => {
    render(<Harness />);
    const file = new File([new Uint8Array(4)], "image.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(screen.getByLabelText("Compose message"), {
        clipboardData: { getData: () => "", files: [file] },
      });
    });
    expect(ingestPaste).toHaveBeenCalled();
    expect(screen.getByTestId("workspace-chat-image").textContent).toContain("Pasted image");
  });

  it("replaces a staged GIF: one picture per message", async () => {
    const onSend = vi.fn(async () => {});
    render(<Harness initialMedia={gif} onSend={onSend} />);
    await dropOn(["/cat.png"]);
    await act(async () => fireEvent.click(screen.getByTestId("workspace-chat-send")));
    expect(onSend).toHaveBeenCalledWith("", undefined, ["t-cat.png"]);
  });

  it("is cleared, with its note, when a GIF is staged", async () => {
    render(<Harness />);
    await dropOn(["/b.png", "/notes.txt"]);
    expect(screen.getByTestId("workspace-chat-stage-note")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("harness-stage-gif"));
    expect(screen.queryByTestId("workspace-chat-image")).toBeNull();
    expect(screen.queryByTestId("workspace-chat-stage-note")).toBeNull();
  });

  it("clears a refused file when a GIF is staged", async () => {
    render(<Harness />);
    await dropOn(["/Users/me/report.pdf"]);
    fireEvent.click(screen.getByTestId("harness-stage-gif"));
    expect(screen.queryByTestId("workspace-chat-image-refused")).toBeNull();
  });
});
