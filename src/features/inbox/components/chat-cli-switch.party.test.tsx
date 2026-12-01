// SPDX-License-Identifier: MIT
/**
 * The Party badge on the switch's Chat icon: with `party` set, Chat's round count is the direct
 * messages and a rounded-square count beside it is the Party chat's unread, both in the
 * segment's accessible name and tip. Without `party` (a strip tab's caption) the switch is as
 * before: one count of every unread.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@/test-utils";

import { ChatCliSwitch } from "./chat-cli-switch";

type Props = Partial<React.ComponentProps<typeof ChatCliSwitch>>;

const renderSwitch = (over: Props) =>
  render(
    <ChatCliSwitch
      tabId="t1"
      mode="cli"
      onChange={vi.fn()}
      width={0}
      unread={0}
      heldLines={0}
      needs={null}
      shortcut="⌘I"
      iconOnly
      {...over}
    />,
  );
const chat = () => screen.getByRole("radio", { name: /^Chat/ });
const partyBadge = () => chat().querySelector<HTMLElement>("[data-party-count]");

describe("the Party badge on the Chat icon", () => {
  it("counts the Party chat apart from the direct messages, both in Chat's name", () => {
    renderSwitch({ unread: 2, party: 3 });
    expect(chat().querySelector(".ibx-sw-count")!.textContent).toBe("2");
    expect(partyBadge()!.textContent).toBe("3");
    expect(partyBadge()!.className).toContain("ibx-sw-party");
    expect(partyBadge()!.getAttribute("aria-hidden")).toBe("true");
    expect(chat().getAttribute("aria-label")).toBe("Chat, 2 unread, 3 in Party chat");
    expect(chat().title).toContain("3 in Party chat");
  });

  it("shows alone while no direct message waits", () => {
    renderSwitch({ unread: 0, party: 12 });
    expect(chat().querySelector(".ibx-sw-count")).toBeNull();
    expect(partyBadge()!.textContent).toBe("12");
    expect(chat().getAttribute("aria-label")).toBe("Chat, 12 in Party chat");
  });

  it("caps at 99+ like the direct count", () => {
    renderSwitch({ party: 140 });
    expect(partyBadge()!.textContent).toBe("99+");
  });

  it("draws nothing at zero", () => {
    renderSwitch({ unread: 1, party: 0 });
    expect(partyBadge()).toBeNull();
    expect(chat().getAttribute("aria-label")).toBe("Chat, 1 unread");
  });

  it("without `party` the switch keeps its one count", () => {
    renderSwitch({ unread: 5 });
    expect(partyBadge()).toBeNull();
    expect(chat().querySelector(".ibx-sw-count")!.textContent).toBe("5");
    expect(chat().getAttribute("aria-label")).toBe("Chat, 5 unread");
  });
});
