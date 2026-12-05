// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MessageReactions } from "./message-reactions";

const rows = [
  { emoji: "👍", reactors: ["human", "builder"] },
  { emoji: "🦀", reactors: ["builder"] },
];

function setup(
  onReact: (emoji: string, remove: boolean) => Promise<unknown> = vi.fn(async () => undefined),
  reactions = rows,
) {
  const view = render(
    <MessageReactions
      messageKey={7}
      reactions={reactions}
      whose="Builder's message"
      onReact={onReact}
    />,
  );
  return { onReact, ...view };
}

describe("MessageReactions", () => {
  it("draws a chip per emoji with its count, mine marked", () => {
    setup();
    const chips = [...document.querySelectorAll<HTMLElement>(".rx-chip")];
    expect(chips.map((c) => c.dataset.e)).toEqual(["👍", "🦀"]);
    expect(chips[0].classList.contains("mine")).toBe(true);
    expect(chips[0].querySelector(".n")?.textContent).toBe("2");
  });

  it("removes my reaction when I click my own chip", async () => {
    const { onReact } = setup();
    fireEvent.click(document.querySelector<HTMLElement>('.rx-chip[data-e="👍"]')!);
    await waitFor(() => expect(onReact).toHaveBeenCalledWith("👍", true));
  });

  it("adds a quick reaction from the strip", async () => {
    const { onReact } = setup();
    fireEvent.click(screen.getByRole("button", { name: "React to Builder's message" }));
    const crab = await waitFor(() => {
      const b = document.querySelector<HTMLElement>('.ibx-rx-strip button[data-e="✅"]');
      expect(b).not.toBeNull();
      return b!;
    });
    fireEvent.click(crab);
    await waitFor(() => expect(onReact).toHaveBeenCalledWith("✅", false));
    // Shown at once, before the thread is read again.
    await waitFor(() => expect(document.querySelector('.rx-chip[data-e="✅"]')).not.toBeNull());
  });

  it("offers All emoji in the strip", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "React to Builder's message" }));
    expect(document.querySelector(".ibx-rx-strip .more")).not.toBeNull();
  });

  it("says a refused reaction failed and retries it", async () => {
    const onReact = vi
      .fn<(e: string, r: boolean) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("no"))
      .mockResolvedValue(undefined);
    setup(onReact);
    fireEvent.click(document.querySelector<HTMLElement>('.rx-chip[data-e="🦀"]')!);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn’t save 🦀");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onReact).toHaveBeenCalledTimes(2));
  });
});
