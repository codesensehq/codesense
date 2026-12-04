// SPDX-License-Identifier: MIT
/**
 * The bottom slot's label: BOTTOM, the shown workspace's name as its strip chip names it (with the
 * chip's never-saved mark), and ▾. It opens a picker above itself: a Find field over a listbox of
 * the strip's workspaces. Picking one shows it in the slot; Esc closes back to the label. With
 * nothing open the picker offers the empty slot's two actions. Focus anywhere in the slot draws
 * the label's bar. The ⌘K command opens the same picker while the label is mounted.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

const placed = vi.hoisted(() => ({ placeInBottomSlot: vi.fn() }));
vi.mock("../lib/group-menu", async (original) => ({
  ...(await original<typeof import("../lib/group-menu")>()),
  placeInBottomSlot: placed.placeInBottomSlot,
}));
const agent = vi.hoisted(() => ({ startAgentInTeam: vi.fn() }));
vi.mock("@/features/weft/lib/open-fresh-agent", () => agent);

import {
  createNamedWorkspace,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useUiStore } from "@/shared/stores/ui-store";
import { type Workspace } from "@/shared/stores/viewer-store";
import { registerLandmark } from "@/shared/tiling/landmarks";

import { openSlotLabelPicker, slotLabelMounted } from "../lib/slot-label-picker";
import { SlotLabel } from "./slot-label";
import { TEAM, resetStrip, seedStrip, shellWs, storyWs } from "./test-utils/open-work-strip";

beforeEach(() => {
  resetStrip();
  resetNamedWorkspacesForTests();
  placed.placeInBottomSlot.mockClear();
  agent.startAgentInTeam.mockClear();
  useUiStore.setState({ workspacePaletteOpen: false });
});

const label = () => screen.getByRole("button", { name: /^Bottom slot:/ });
/** The options' names: a row's own label, else its text. */
const options = () =>
  screen.getAllByRole("option").map((o) => o.getAttribute("aria-label") ?? o.textContent);

describe("the slot label", () => {
  it("names the shown workspace as its chip does, and pops up a listbox", () => {
    seedStrip([storyWs("431"), storyWs("418")], { active: "story:418" });
    render(<SlotLabel teamKey={TEAM} />);
    expect(label()).toHaveAccessibleName("Bottom slot: 418. Change workspace");
    expect(label()).toHaveAttribute("aria-haspopup", "listbox");
    expect(label()).toHaveTextContent(/^BOTTOM.*418/);
    expect(label().querySelector("[data-slot-label-chevron]")).not.toBeNull();
  });

  it("carries the chip's never-saved mark and word for an unsaved named workspace", () => {
    const id = createNamedWorkspace({ name: "Bug hunt", createdBy: "person" });
    const named: Workspace = { id, kind: "named", cwd: "/repo", status: "ready" };
    seedStrip([named], { active: id });
    render(<SlotLabel teamKey={TEAM} />);
    expect(label()).toHaveAccessibleName("Bottom slot: Bug hunt, unsaved. Change workspace");
    expect(label().querySelector("[data-strip-unsaved]")).not.toBeNull();
    expect(screen.getByText("Bug hunt")).toHaveClass("italic");
  });

  it("reads Pick a workspace with no workspace shown", () => {
    seedStrip([]);
    render(<SlotLabel teamKey={TEAM} />);
    expect(label()).toHaveAccessibleName("Bottom slot: no workspace. Pick a workspace");
    expect(label()).toHaveTextContent(/^BOTTOM.*Pick a workspace/);
  });
});

describe("the picker", () => {
  const seedThree = () =>
    seedStrip([storyWs("431"), storyWs("418"), shellWs("notes")], { active: "story:431" });

  it.each(["{Enter}", " ", "{ArrowDown}"])(
    "opens above the label on %s, focused on Find, listing the strip in order",
    async (key) => {
      seedThree();
      const user = userEvent.setup();
      render(<SlotLabel teamKey={TEAM} />);
      label().focus();
      await user.keyboard(key);
      const find = await screen.findByRole("combobox", { name: "Find a workspace" });
      expect(find).toHaveFocus();
      expect(find).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
      expect(screen.getByRole("listbox").closest("[data-side]")).toHaveAttribute(
        "data-side",
        "top",
      );
      expect(screen.getByText("Open now")).toBeInTheDocument();
      expect(options()).toEqual(["431, here", "418, ⌘2", "notes, ⌘3"]);
    },
  );

  it("names an unsaved named workspace's row as its chip does, with the chip's mark", async () => {
    const id = createNamedWorkspace({ name: "Bug hunt", createdBy: "person" });
    const named: Workspace = { id, kind: "named", cwd: "/repo", status: "ready" };
    seedStrip([storyWs("431"), named], { active: "story:431" });
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    const row = screen.getByRole("option", { name: "Bug hunt, unsaved, ⌘2" });
    expect(row.querySelector("[data-strip-unsaved]")).not.toBeNull();
    expect(row.querySelector(".italic")).toHaveTextContent("Bug hunt");
  });

  it("says nothing matches, out loud, only once a query matches nothing", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    const find = screen.getByRole("combobox");
    // Empty but in the accessibility tree, so the text is announced when it arrives.
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("status")).toHaveClass("sr-only");
    expect(find).toHaveAttribute("aria-expanded", "true");
    await user.type(find, "zzz");
    expect(screen.getByRole("status")).toHaveTextContent("No open workspace matches.");
    expect(find).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the active row in view as ↑/↓ move it", async () => {
    seedThree();
    const scrolled: Element[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const user = userEvent.setup();
      render(<SlotLabel teamKey={TEAM} />);
      await user.click(label());
      await user.keyboard("{ArrowDown}{ArrowDown}");
      expect(scrolled.at(-1)).toBe(screen.getByRole("option", { name: /^notes/ }));
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it("doesn't pick on the Enter that confirms an input method's text", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", isComposing: true });
    // WebKit's confirming Enter: not composing any more, but key code 229.
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", keyCode: 229 });
    expect(placed.placeInBottomSlot).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("marks the shown row here and never picks it", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    const here = screen.getByRole("option", { name: /^431/ });
    expect(here).toHaveAttribute("aria-disabled", "true");
    await user.click(here);
    expect(placed.placeInBottomSlot).not.toHaveBeenCalled();
  });

  it("filters as you type; ↑/↓ move over the pickable rows; Enter picks into the slot", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    await user.keyboard("{ArrowDown}");
    const find = screen.getByRole("combobox");
    expect(find).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /^418/ }).id,
    );
    await user.keyboard("{ArrowDown}{ArrowUp}{ArrowDown}");
    expect(find).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /^notes/ }).id,
    );
    await user.type(find, "4");
    expect(options()).toEqual(["431, here", "418, ⌘2"]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(placed.placeInBottomSlot).toHaveBeenCalledWith("story:418"));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("picks a row by click", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    await user.click(screen.getByRole("option", { name: /^notes/ }));
    await waitFor(() =>
      expect(placed.placeInBottomSlot).toHaveBeenCalledWith("generic:/scratch/notes"),
    );
  });

  it("closes on Esc, back to the label", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    label().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(label()).toHaveFocus();
    expect(placed.placeInBottomSlot).not.toHaveBeenCalled();
  });

  it("with nothing open says so and offers Open workspace… and Start agent…", async () => {
    seedStrip([]);
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    expect(screen.getByText("No workspaces are open.")).toBeInTheDocument();
    expect(options()).toEqual(["Open workspace…", "Start agent…"]);
    await user.click(screen.getByRole("option", { name: "Open workspace…" }));
    expect(useUiStore.getState().workspacePaletteOpen).toBe(true);
    await user.click(label());
    await user.click(screen.getByRole("option", { name: "Start agent…" }));
    expect(agent.startAgentInTeam).toHaveBeenCalledWith(TEAM);
  });

  it("with nothing open, ↑/↓ move over the two actions and Enter runs one, focus back on the label", async () => {
    seedStrip([]);
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    label().focus();
    await user.keyboard("{ArrowDown}");
    const listbox = await screen.findByRole("listbox");
    expect(listbox).toHaveFocus();
    const activeName = () =>
      document.getElementById(listbox.getAttribute("aria-activedescendant") ?? "")?.textContent;
    expect(activeName()).toBe("Open workspace…");
    await user.keyboard("{ArrowUp}");
    expect(activeName()).toBe("Start agent…");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(activeName()).toBe("Start agent…");
    await user.keyboard("{Enter}");
    expect(agent.startAgentInTeam).toHaveBeenCalledWith(TEAM);
    // Starting an agent may move no focus: it goes back to the label, never to the body.
    await waitFor(() => expect(label()).toHaveFocus());
  });
});

describe("slot focus", () => {
  it("draws the label's bar while a slot stop holds focus, and not while main does", () => {
    seedStrip([storyWs("431")]);
    render(
      <>
        <SlotLabel teamKey={TEAM} />
        <div data-testid="tiles">
          <button type="button">in a tile</button>
        </div>
        <div data-testid="nav">
          <button type="button">in the nav</button>
        </div>
        <button type="button">in no stop</button>
      </>,
    );
    const off = [
      registerLandmark("tiles", screen.getByTestId("tiles")),
      registerLandmark("nav", screen.getByTestId("nav")),
    ];
    act(() => screen.getByRole("button", { name: "in a tile" }).focus());
    expect(label()).toHaveAttribute("data-slot-focused", "true");
    act(() => screen.getByRole("button", { name: "in the nav" }).focus());
    expect(label()).not.toHaveAttribute("data-slot-focused");
    // Out of the slot to an element in no stop (a dialog, a portal): the bar goes too.
    act(() => screen.getByRole("button", { name: "in a tile" }).focus());
    act(() => screen.getByRole("button", { name: "in no stop" }).focus());
    expect(label()).not.toHaveAttribute("data-slot-focused");
    off.forEach((unregister) => unregister());
  });

  it("draws the bar while its picker is open, which draws outside every stop", async () => {
    seedStrip([storyWs("431"), storyWs("418")]);
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    expect(screen.getByRole("combobox")).toHaveFocus();
    expect(label()).toHaveAttribute("data-slot-focused", "true");
  });
});

describe("the ⌘K command's seam", () => {
  it("is there only while a label is mounted, and opens its picker", async () => {
    seedStrip([storyWs("431"), storyWs("418")]);
    expect(slotLabelMounted()).toBe(false);
    const view = render(<SlotLabel teamKey={TEAM} />);
    expect(slotLabelMounted()).toBe(true);
    act(() => void openSlotLabelPicker());
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    view.unmount();
    expect(slotLabelMounted()).toBe(false);
    expect(openSlotLabelPicker()).toBe(false);
  });
});
