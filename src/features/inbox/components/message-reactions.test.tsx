// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { canToggleReaction, isOwnMessage, MessageReactions } from "./message-reactions";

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
  it("draws a tapback per emoji, labelled by who reacted, with a count only above one", () => {
    setup();
    const chips = [...document.querySelectorAll<HTMLElement>(".ibx-tapback")];
    expect(chips.map((c) => c.dataset.e)).toEqual(["👍", "🦀"]);
    expect(chips[0].classList.contains("mine")).toBe(true);
    expect(chips.map((c) => c.getAttribute("aria-label"))).toEqual([
      "👍 by you and builder",
      "🦀 by builder",
    ]);
    expect(chips[0].querySelector("[data-testid=tapback-count]")?.textContent).toBe("2");
    expect(chips[1].querySelector("[data-testid=tapback-count]")).toBeNull();
    expect(screen.getByTestId("message-reactions").dataset.corner).toBe("top-right");
  });

  it("lists who reacted on a click, and closes on Escape with focus back on the tapback", () => {
    setup();
    const chip = document.querySelector<HTMLElement>('.ibx-tapback[data-e="👍"]')!;
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    const names = screen.getByRole("group", { name: "Reacted 👍" });
    expect([...names.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "you",
      "builder",
    ]);
    fireEvent.keyDown(names, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Reacted 👍" })).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("removes my reaction from the list a click on my own tapback opens", async () => {
    const { onReact } = setup();
    fireEvent.click(document.querySelector<HTMLElement>('.ibx-tapback[data-e="👍"]')!);
    fireEvent.click(screen.getByRole("button", { name: "Remove your reaction" }));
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
    await waitFor(() => expect(document.querySelector('.ibx-tapback[data-e="✅"]')).not.toBeNull());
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
    fireEvent.click(document.querySelector<HTMLElement>('.ibx-tapback[data-e="🦀"]')!);
    fireEvent.click(screen.getByRole("button", { name: "React 🦀 too" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn’t save 🦀");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onReact).toHaveBeenCalledTimes(2));
  });

  describe("on a message the viewer sent", () => {
    const own = () =>
      render(
        <MessageReactions
          messageKey={8}
          reactions={rows}
          whose="your message"
          own
          onReact={onReactOwn}
        />,
      );
    const onReactOwn = vi.fn(async () => undefined);

    it("has no + and no picker", () => {
      own();
      expect(screen.queryByRole("button", { name: /^React to/ })).toBeNull();
      expect(document.querySelector(".ibx-rx-strip")).toBeNull();
    });

    it("draws nothing when nobody reacted", () => {
      render(
        <MessageReactions
          messageKey={9}
          reactions={[]}
          whose="your message"
          own
          onReact={onReactOwn}
        />,
      );
      expect(screen.queryByTestId("message-reactions")).toBeNull();
    });

    it("lets me take my reaction back, and adds none", async () => {
      onReactOwn.mockClear();
      own();
      // Someone else's reaction lists its names and offers no toggle.
      fireEvent.click(document.querySelector<HTMLElement>('.ibx-tapback[data-e="🦀"]')!);
      expect(screen.queryByRole("button", { name: /too$|^Remove/ })).toBeNull();
      fireEvent.click(document.querySelector<HTMLElement>('.ibx-tapback[data-e="👍"]')!);
      expect(screen.getByTestId("message-reactions").dataset.corner).toBe("top-left");
      fireEvent.click(screen.getByRole("button", { name: "Remove your reaction" }));
      await waitFor(() => expect(onReactOwn).toHaveBeenCalledWith("👍", true));
      expect(onReactOwn).toHaveBeenCalledTimes(1);
    });
  });
});

describe("canToggleReaction / isOwnMessage", () => {
  it("allows anything on another's message", () => {
    expect(canToggleReaction(false, false)).toBe(true);
    expect(canToggleReaction(undefined, false)).toBe(true);
  });
  it("allows only removing on my own", () => {
    expect(canToggleReaction(true, true)).toBe(true);
    expect(canToggleReaction(true, false)).toBe(false);
  });
  it("knows the person's own messages", () => {
    expect(isOwnMessage("human")).toBe(true);
    expect(isOwnMessage("builder")).toBe(false);
    expect(isOwnMessage(null)).toBe(false);
  });
});
