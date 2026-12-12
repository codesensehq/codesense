// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useRef } from "react";
import type { IngestedImage } from "@/tauri/commands";

// Every handler registered through onDragDropEvent: a dispatched event reaches all of
// them, as the webview-global event does.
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

const ingestDrop = vi.fn<(path: string) => Promise<IngestedImage>>();
const ingestPaste = vi.fn<(bytes: Uint8Array) => Promise<IngestedImage>>();
vi.mock("@/tauri/commands", () => ({
  workspaceChatIngestDrop: (path: string) => ingestDrop(path),
  workspaceChatIngestPaste: (bytes: Uint8Array) => ingestPaste(bytes),
}));

import {
  useComposerFileDrop,
  IMAGE_MAX_BYTES,
  NOT_AN_IMAGE,
  UNSUPPORTED_IMAGE,
  IMAGE_TOO_BIG,
  skippedNonImages,
} from "./use-composer-file-drop";
import { useTerminalDragDrop } from "./use-terminal-drag-drop";
import { dropPositionInRect } from "@/shared/lib/drag-drop-hit-test";

const image = (alt: string): IngestedImage => ({
  token: `t-${alt}`,
  alt,
  mime: "image/png",
  width: 2,
  height: 3,
  bytes: 20,
  preview: "data:image/png;base64,AA==",
});

/** jsdom lays nothing out: boxes in paint order stand in for layout (a later one is on top). */
const painted: HTMLElement[] = [];
function placeBox(rect: Partial<DOMRect>): HTMLElement {
  const el = document.createElement("div");
  el.getBoundingClientRect = () => rect as DOMRect;
  painted.push(el);
  return el;
}

async function dispatch(payload: unknown) {
  await act(async () => {
    for (const h of handlers) h({ payload });
  });
}

function renderComposer(el: HTMLElement, enabled = true) {
  const onStaged = vi.fn();
  const onError = vi.fn();
  const hook = renderHook(() => {
    const targetRef = useRef<HTMLElement | null>(el);
    const enabledRef = useRef(enabled);
    return useComposerFileDrop({ targetRef, enabledRef, onStaged, onError });
  });
  return { hook, onStaged, onError };
}

beforeEach(() => {
  handlers.length = 0;
  painted.length = 0;
  ingestDrop.mockReset();
  ingestPaste.mockReset();
  ingestDrop.mockImplementation(async (path) => image(path.split("/").pop()!));
  ingestPaste.mockImplementation(async () => image("Pasted image"));
  document.elementFromPoint = (x: number, y: number) =>
    [...painted].reverse().find((el) => dropPositionInRect({ x, y }, el.getBoundingClientRect())) ??
    null;
});

const composerRect = { left: 0, top: 0, right: 100, bottom: 100 };
const at = { x: 50, y: 50 };

describe("useComposerFileDrop: drop", () => {
  it("highlights while a drag is over it and stages a dropped image", async () => {
    const { hook, onStaged } = renderComposer(placeBox(composerRect));
    await dispatch({ type: "over", position: at });
    expect(hook.result.current.isDragOver).toBe(true);
    await dispatch({ type: "drop", paths: ["/Users/me/cat.png"], position: at });
    expect(hook.result.current.isDragOver).toBe(false);
    expect(ingestDrop).toHaveBeenCalledWith("/Users/me/cat.png");
    expect(onStaged).toHaveBeenCalledWith(image("cat.png"), null);
  });

  it("ignores a drop outside it", async () => {
    const { hook, onStaged } = renderComposer(placeBox(composerRect));
    await dispatch({ type: "over", position: { x: 500, y: 50 } });
    expect(hook.result.current.isDragOver).toBe(false);
    await dispatch({ type: "drop", paths: ["/a.png"], position: { x: 500, y: 50 } });
    expect(ingestDrop).not.toHaveBeenCalled();
    expect(onStaged).not.toHaveBeenCalled();
  });

  it("stages every image of a multi-file drop in order and says what it skipped", async () => {
    const { onStaged } = renderComposer(placeBox(composerRect));
    await dispatch({ type: "drop", paths: ["/notes.txt", "/b.jpg", "/c.png"], position: at });
    expect(ingestDrop.mock.calls.map(([path]) => path)).toEqual(["/b.jpg", "/c.png"]);
    expect(onStaged.mock.calls).toEqual([
      [image("b.jpg"), null],
      [image("c.png"), skippedNonImages(1)],
    ]);
  });

  it("stages what the host took of a multi-file drop, then shows its refusal of the rest", async () => {
    ingestDrop.mockRejectedValueOnce(new Error("That image is over 8 MB."));
    const { onError, onStaged } = renderComposer(placeBox(composerRect));
    await dispatch({ type: "drop", paths: ["/big.png", "/ok.png"], position: at });
    expect(onStaged).toHaveBeenCalledWith(image("ok.png"), null);
    expect(onError).toHaveBeenCalledWith("That image is over 8 MB.");
  });

  it("refuses a non-image drop inline without asking the host", async () => {
    const { onError } = renderComposer(placeBox(composerRect));
    await dispatch({ type: "drop", paths: ["/report.pdf"], position: at });
    expect(onError).toHaveBeenCalledWith(NOT_AN_IMAGE);
    expect(ingestDrop).not.toHaveBeenCalled();
  });

  it("shows the host's refusal inline", async () => {
    ingestDrop.mockRejectedValueOnce(new Error("That image is over 8 MB."));
    const { onError, onStaged } = renderComposer(placeBox(composerRect));
    await dispatch({ type: "drop", paths: ["/big.png"], position: at });
    expect(onError).toHaveBeenCalledWith("That image is over 8 MB.");
    expect(onStaged).not.toHaveBeenCalled();
  });

  it("does nothing while disabled", async () => {
    const { hook } = renderComposer(placeBox(composerRect), false);
    await dispatch({ type: "over", position: at });
    expect(hook.result.current.isDragOver).toBe(false);
    await dispatch({ type: "drop", paths: ["/a.png"], position: at });
    expect(ingestDrop).not.toHaveBeenCalled();
  });

  it("over a terminal, only the topmost takes the drop: the chat overlay's composer, never the terminal under it", async () => {
    const paste = vi.fn();
    const tile = placeBox({ left: 0, top: 0, right: 400, bottom: 400 });
    renderHook(() => {
      const visibleRef = useRef(true);
      const disposedRef = useRef(false);
      const tileRef = useRef<HTMLElement | null>(tile);
      return useTerminalDragDrop(paste, visibleRef, disposedRef, tileRef);
    });
    // The overlay's composer, drawn over the terminal.
    const { onStaged } = renderComposer(placeBox({ left: 200, top: 300, right: 400, bottom: 400 }));

    await dispatch({ type: "drop", paths: ["/cat.png"], position: { x: 300, y: 350 } });
    expect(onStaged).toHaveBeenCalledTimes(1);
    expect(paste).not.toHaveBeenCalled();

    // Beside the overlay the terminal is on top: it takes the path, the composer nothing.
    await dispatch({ type: "drop", paths: ["/cat.png"], position: { x: 100, y: 100 } });
    expect(paste).toHaveBeenCalledWith("/cat.png");
    expect(onStaged).toHaveBeenCalledTimes(1);
  });
});

describe("useComposerFileDrop: paste", () => {
  const paste = (opts: { text?: string; files?: File[] }) => {
    const preventDefault = vi.fn();
    const files = opts.files ?? [];
    const event = {
      preventDefault,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? (opts.text ?? "") : ""),
        files: Object.assign([...files], { item: (i: number) => files[i] }),
      },
    } as unknown as React.ClipboardEvent;
    return { event, preventDefault };
  };
  const png = (size = 20) => {
    const file = new File([new Uint8Array(4)], "image.png", { type: "image/png" });
    Object.defineProperty(file, "size", { value: size });
    return file;
  };

  it("stages an image-only clipboard as bytes", async () => {
    const { hook, onStaged } = renderComposer(placeBox(composerRect));
    const { event, preventDefault } = paste({ files: [png()] });
    await act(async () => hook.result.current.onPaste(event));
    expect(preventDefault).toHaveBeenCalled();
    expect(ingestPaste).toHaveBeenCalledWith(expect.any(Uint8Array));
    expect(onStaged).toHaveBeenCalledWith(image("Pasted image"), null);
  });

  it("lets text win over an image beside it, and leaves a text paste alone", async () => {
    const { hook, onStaged } = renderComposer(placeBox(composerRect));
    for (const clip of [{ text: "A1\tB1", files: [png()] }, { text: "hello" }]) {
      const { event, preventDefault } = paste(clip);
      await act(async () => hook.result.current.onPaste(event));
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(ingestPaste).not.toHaveBeenCalled();
    expect(onStaged).not.toHaveBeenCalled();
  });

  it("refuses a non-image, a TIFF and an oversize image inline", async () => {
    const { hook, onError } = renderComposer(placeBox(composerRect));
    const pdf = new File(["%PDF"], "a.pdf", { type: "application/pdf" });
    const tiff = new File(["II*"], "a.tiff", { type: "image/tiff" });
    for (const file of [pdf, tiff, png(IMAGE_MAX_BYTES + 1)]) {
      await act(async () => hook.result.current.onPaste(paste({ files: [file] }).event));
    }
    expect(onError.mock.calls).toEqual([[NOT_AN_IMAGE], [UNSUPPORTED_IMAGE], [IMAGE_TOO_BIG]]);
    expect(ingestPaste).not.toHaveBeenCalled();
  });
});
