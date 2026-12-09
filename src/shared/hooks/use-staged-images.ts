// SPDX-License-Identifier: MIT
import { useCallback, useRef, useState } from "react";
import type { IngestedImage } from "@/tauri/commands";

/** The most images one chat message carries (the host refuses more). */
export const MAX_IMAGES = 8;

/** What a composer says when an image past the cap is added. */
export const IMAGE_LIMIT = `The limit is ${MAX_IMAGES} images per message; kept the first ${MAX_IMAGES}.`;

/**
 * The images staged in a chat composer, in the order added, up to {@link MAX_IMAGES}. `add`
 * says whether there was room: an image past the cap is dropped, so the first 8 stay. Kept
 * in a ref too, so several images landing in one tick are counted one after another.
 */
export function useStagedImages() {
  const [images, setImages] = useState<IngestedImage[]>([]);
  const latest = useRef(images);
  const set = useCallback((next: IngestedImage[]) => {
    latest.current = next;
    setImages(next);
  }, []);
  const add = useCallback(
    (image: IngestedImage) => {
      if (latest.current.length >= MAX_IMAGES) return false;
      set([...latest.current, image]);
      return true;
    },
    [set],
  );
  const remove = useCallback(
    (token: string) => set(latest.current.filter((i) => i.token !== token)),
    [set],
  );
  /** Take out the images a send carried, leaving any added while it was on its way. */
  const removeSent = useCallback(
    (sent: readonly IngestedImage[]) => set(latest.current.filter((i) => !sent.includes(i))),
    [set],
  );
  const clear = useCallback(() => {
    if (latest.current.length > 0) set([]);
  }, [set]);
  return { images, add, remove, removeSent, clear };
}
