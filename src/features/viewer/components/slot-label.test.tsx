// SPDX-License-Identifier: MIT
/**
 * A slot's label (the bottom's, and the right's in `describe.each` below): BOTTOM, the shown workspace's name as its strip chip names it (with the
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
const right = vi.hoisted(() => ({ placeInRightSlot: vi.fn() }));
vi.mock("@/features/shell/lib/right-area", async (original) => ({
  ...(await original<typeof import("@/features/shell/lib/right-area")>()),
  placeInRightSlot: right.placeInRightSlot,
}));
const agent = vi.hoisted(() => ({ startAgentInTeam: vi.fn() }));
vi.mock("@/features/weft/lib/open-fresh-agent", () => agent);

import {
  createNamedWorkspace,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useUiStore } from "@/shared/stores/ui-store";
import { type Workspace } from "@/shared/stores/viewer-store";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { focusLandmarkStop, registerLandmark } from "@/shared/tiling/landmarks";

import { openSlotLabelPicker, slotLabelMounted } from "../lib/slot-label-picker";
import { SlotLabel } from "./slot-label";
import { TEAM, resetStrip, seedStrip, shellWs, storyWs } from "./test-utils/open-work-strip";

beforeEach(() => {
  resetStrip();
  resetNamedWorkspacesForTests();
  placed.placeInBottomSlot.mockClear();
  right.placeInRightSlot.mockClear();
  useSlotAreas.setState({ bindings: {}, focused: null });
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
      await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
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

  it("filters as you type; ↑/↓ move over every row, the shown one too; Enter picks into the slot", async () => {
    seedThree();
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} />);
    await user.click(label());
    await user.keyboard("{ArrowDown}");
    const find = screen.getByRole("combobox");
    expect(find).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /^431/ }).id,
    );
    // Enter on the shown row picks nothing.
    await user.keyboard("{Enter}");
    expect(placed.placeInBottomSlot).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}{ArrowDown}");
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
    expect(slotLabelMounted("bottom")).toBe(false);
    const view = render(<SlotLabel teamKey={TEAM} />);
    expect(slotLabelMounted("bottom")).toBe(true);
    expect(slotLabelMounted("right")).toBe(false);
    act(() => void openSlotLabelPicker("bottom"));
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    view.unmount();
    expect(slotLabelMounted("bottom")).toBe(false);
    expect(openSlotLabelPicker("bottom")).toBe(false);
  });
});

describe.each(["bottom", "right"] as const)("the %s slot's label", (slot) => {
  const other = slot === "bottom" ? "right" : "bottom";
  const Name = slot === "bottom" ? "Bottom" : "Right";
  const OtherName = slot === "bottom" ? "Right" : "Bottom";
  const ws = [storyWs("431"), storyWs("418"), shellWs("notes")];
  /** Seeds the strip with `mine` shown in this slot and `theirs` in the other. */
  const seed = (mine: Workspace | null, theirs: Workspace | null) => {
    const bottom = slot === "bottom" ? mine : theirs;
    const rightWs = slot === "right" ? mine : theirs;
    // The bottom shows the foreground's active workspace; one that shows none has an empty one.
    seedStrip(ws, { active: bottom?.id ?? "none" });
    useSlotAreas.setState({
      bindings: rightWs ? { right: workspaceKey(TEAM, rightWs) } : {},
    });
  };
  const slotLabel = () => screen.getByRole("button", { name: new RegExp(`^${Name} slot:`) });
  const placer = () => (slot === "bottom" ? placed.placeInBottomSlot : right.placeInRightSlot);

  it("reads its text and names the slot and its workspace", () => {
    seed(ws[1]!, null);
    render(<SlotLabel teamKey={TEAM} slot={slot} />);
    expect(slotLabel()).toHaveAccessibleName(`${Name} slot: 418. Change workspace`);
    expect(slotLabel()).toHaveTextContent(new RegExp(`^${Name.toUpperCase()}.*418`));
  });

  it("opens its picker on its own side, the shown row here and the other slot's said, neither picked", async () => {
    seed(ws[0]!, ws[1]!);
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} slot={slot} />);
    await user.click(slotLabel());
    expect(screen.getByRole("listbox").closest("[data-side]")).toHaveAttribute(
      "data-side",
      slot === "bottom" ? "top" : "left",
    );
    // The right's rows show no ⌘n keys.
    expect(options()).toEqual(
      slot === "bottom"
        ? ["431, here", `418, In ${OtherName}`, "notes, ⌘3"]
        : ["431, here", `418, In ${OtherName}`, "notes"],
    );
    for (const name of [/^431/, /^418/]) {
      const row = screen.getByRole("option", { name });
      expect(row).toHaveAttribute("aria-disabled", "true");
      await user.click(row);
    }
    expect(placer()).not.toHaveBeenCalled();
    // Both take arrow focus; Enter on them picks nothing, on the pickable one it picks.
    const find = screen.getByRole("combobox");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(find).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /^418/ }).id,
    );
    await user.keyboard("{Enter}");
    expect(placer()).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(placer()).toHaveBeenCalledWith(
        ...(slot === "bottom" ? ["generic:/scratch/notes"] : [TEAM, "generic:/scratch/notes"]),
      ),
    );
  });

  it("offers Open workspace… and Start agent… when no row can be picked", async () => {
    seedStrip([ws[0]!, ws[1]!], { active: slot === "bottom" ? ws[0]!.id : ws[1]!.id });
    useSlotAreas.setState({
      bindings: { right: workspaceKey(TEAM, slot === "right" ? ws[0]! : ws[1]!) },
    });
    const user = userEvent.setup();
    render(<SlotLabel teamKey={TEAM} slot={slot} />);
    await user.click(slotLabel());
    expect(screen.getByText("No other workspace is open.")).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Open workspace…" }));
    expect(useUiStore.getState().workspacePaletteOpen).toBe(true);
  });

  it("registers its own ⌘K opener, not the other slot's", async () => {
    seed(null, null);
    const view = render(<SlotLabel teamKey={TEAM} slot={slot} />);
    expect(slotLabelMounted(slot)).toBe(true);
    expect(slotLabelMounted(other)).toBe(false);
    act(() => void openSlotLabelPicker(slot));
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    view.unmount();
    expect(slotLabelMounted(slot)).toBe(false);
  });
});

describe("the right slot's label", () => {
  it("at rest is the slot's 30px column: its mark and ▾, named in its tooltip, no text sideways", () => {
    seedStrip([storyWs("431")]);
    render(<SlotLabel teamKey={TEAM} slot="right" upright />);
    const rest = screen.getByRole("button", { name: "Right slot: no workspace. Pick a workspace" });
    expect(rest).toHaveAttribute("data-slot-label-at-rest");
    expect(rest).toHaveAttribute("title", "Right slot: no workspace. Pick a workspace");
    expect(rest.querySelector("[data-slot-label-mark]")).not.toBeNull();
    expect(rest.querySelector("[data-slot-label-chevron]")).not.toBeNull();
    expect(rest).toHaveTextContent("");
  });

  it("draws its bar while right's stop holds focus, and is that stop's F6 entry", () => {
    seedStrip([storyWs("431")]);
    render(
      <>
        <SlotLabel teamKey={TEAM} slot="right" />
        <div data-testid="right">
          <button type="button">in right</button>
        </div>
        <div data-testid="tiles">
          <button type="button">in a tile</button>
        </div>
      </>,
    );
    const off = [
      registerLandmark("area:right", screen.getByTestId("right")),
      registerLandmark("tiles", screen.getByTestId("tiles")),
    ];
    const rightLabel = screen.getByRole("button", { name: /^Right slot:/ });
    act(() => screen.getByRole("button", { name: "in right" }).focus());
    expect(rightLabel).toHaveAttribute("data-slot-focused", "true");
    act(() => screen.getByRole("button", { name: "in a tile" }).focus());
    expect(rightLabel).not.toHaveAttribute("data-slot-focused");
    act(() => void focusLandmarkStop("area:right"));
    expect(rightLabel).toHaveFocus();
    off.forEach((unregister) => unregister());
  });
});
