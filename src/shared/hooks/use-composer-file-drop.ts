// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from "react";
import { currentWebview } from "@/shared/lib/current-window";
import { dropPositionHitsElement } from "@/shared/lib/drag-drop-hit-test";
import {
  workspaceChatIngestDrop,
  workspaceChatIngestPaste,
  type IngestedImage,
} from "@/tauri/commands";

/** The host's cap on one image (`media::MAX_BYTES`), checked here first for a paste. */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

export const NOT_AN_IMAGE = "Only images can be sent for now.";
export const UNSUPPORTED_IMAGE = "Only PNG, JPEG, GIF and WebP images can be sent.";
export const IMAGE_TOO_BIG = "That image is over 8 MB.";
export const skippedNonImages = (count: number) =>
  `Skipped ${count} ${count === 1 ? "file" : "files"} that ${count === 1 ? "isn't an image" : "aren't images"}.`;

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp)$/i;
const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface ComposerFileDrop {
  /** True while a Finder drag is over the composer and nothing is drawn over it there. */
  isDragOver: boolean;
  /** The composer's `onPaste`: an image-only clipboard stages its image; text always wins. */
  onPaste: (event: React.ClipboardEvent) => void;
  /** A file chosen with the composer's "+": staged like a paste of it. */
  attach: (file: File) => void;
}

/**
 * Images from Finder or the clipboard into a chat composer. Each image is staged through
 * `onStaged`, one call per image, in the order dropped or pasted; the composer keeps them
 * (see `useStagedImages`). The host checks the bytes; the extension here only picks which
 * dropped files to offer it.
 *
 * Like `useTerminalDragDrop`, the webview's drag-drop event is global: `targetRef` is
 * the composer's element, and only a drop whose position hits it, with nothing drawn over
 * it there, is taken. The terminal, nav and pane listeners hit-test their own elements,
 * so a drop goes to exactly one of them.
 */
export function useComposerFileDrop(options: {
  targetRef: React.RefObject<HTMLElement | null>;
  /** Read on every event: false while the composer is hidden or sending. */
  enabledRef: React.RefObject<boolean>;
  /** An image was staged, with an inline `note` (a drop that skipped files) or null. */
  onStaged: (image: IngestedImage, note: string | null) => void;
  /** Nothing was staged: an inline error to show. */
  onError: (message: string) => void;
  /** A file that isn't an image was dropped, pasted or chosen: its name, for the composer's
   *  red chip. Without it that case is an inline error ({@link NOT_AN_IMAGE}). */
  onRefused?: (name: string) => void;
}): ComposerFileDrop {
  const { targetRef, enabledRef } = options;
  const [isDragOver, setIsDragOver] = useState(false);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  /** Stage what `ingests` hold, in order: every image the host took, then the first refusal
   *  (if any), which the composer shows last. `note` goes with the final image. */
  const stage = useCallback(async (ingests: Promise<IngestedImage>[], note: string | null) => {
    const settled = await Promise.allSettled(ingests);
    const { onStaged, onError } = latest.current;
    const taken = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    taken.forEach((image, i) => onStaged(image, i === taken.length - 1 ? note : null));
    const refused = settled.find((s) => s.status === "rejected");
    if (refused) onError(message(refused.reason));
  }, []);

  const refuse = useCallback((name: string) => {
    const { onRefused, onError } = latest.current;
    if (onRefused) onRefused(name);
    else onError(NOT_AN_IMAGE);
  }, []);

  useEffect(() => {
    let live = true;
    const hits = (position: { x: number; y: number }) => {
      const el = targetRef.current;
      return Boolean(enabledRef.current && el && dropPositionHitsElement(position, el));
    };
    const unlisten = currentWebview().onDragDropEvent((event) => {
      if (!live) return;
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") {
        setIsDragOver(hits(payload.position));
      } else if (payload.type === "leave") {
        setIsDragOver(false);
      } else if (payload.type === "drop") {
        setIsDragOver(false);
        if (!hits(payload.position) || payload.paths.length === 0) return;
        const images = payload.paths.filter((p) => IMAGE_EXTENSION.test(fileName(p)));
        if (images.length === 0) {
          refuse(fileName(payload.paths[0]!));
          return;
        }
        const skipped = payload.paths.length - images.length;
        void stage(
          images.map((path) => workspaceChatIngestDrop(path)),
          skipped > 0 ? skippedNonImages(skipped) : null,
        );
      }
    });
    return () => {
      live = false;
      void unlisten.then((fn) => fn());
    };
  }, [targetRef, enabledRef, stage, refuse]);

  /** Stage `file`'s bytes, after the checks the host repeats on them. */
  const stageFile = useCallback(
    (file: File) => {
      if (!file.type.startsWith("image/")) {
        refuse(file.name || "Pasted file");
      } else if (!IMAGE_MIME.test(file.type)) {
        latest.current.onError(UNSUPPORTED_IMAGE);
      } else if (file.size > IMAGE_MAX_BYTES) {
        latest.current.onError(IMAGE_TOO_BIG);
      } else {
        void stage(
          [file.arrayBuffer().then((buffer) => workspaceChatIngestPaste(new Uint8Array(buffer)))],
          null,
        );
      }
    },
    [refuse, stage],
  );

  const onPaste = useCallback(
    (event: React.ClipboardEvent) => {
      const data = event.clipboardData;
      // Text wins: a spreadsheet or a web page puts a picture of the copy beside its text.
      if (data.getData("text/plain") !== "" || data.files.length === 0) return;
      event.preventDefault();
      if (!enabledRef.current) return;
      for (const file of Array.from(data.files)) stageFile(file);
    },
    [enabledRef, stageFile],
  );

  const attach = useCallback(
    (file: File) => {
      if (enabledRef.current) stageFile(file);
    },
    [enabledRef, stageFile],
  );

  return { isDragOver, onPaste, attach };
}
