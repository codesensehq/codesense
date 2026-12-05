// SPDX-License-Identifier: MIT
/**
 * An area's workspace ▾ (the bottom's and the right's, in `describe.each`): the shown workspace's
 * name as its strip chip names it (with the chip's never-saved mark), and ▾. It opens a picker
 * below itself: a Find field over a listbox of the strip's workspaces, with no ⌘n keys. Picking
 * one shows it in the area; Esc closes back to the ▾. With nothing open the picker offers the
 * empty area's two actions. Focus anywhere in the area draws the ▾'s bar, and the ▾ is the area's
 * F6 entry. ⌘K opens the same picker while the ▾ is mounted.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

const placed = vi.hoisted(() => ({ placeInArea: vi.fn() }));
vi.mock("@/features/shell/lib/right-area", async (original) => ({
  ...(await original<typeof import("@/features/shell/lib/right-area")>()),
  placeInArea: placed.placeInArea,
}));
const agent = vi.hoisted(() => ({ startAgentInTeam: vi.fn() }));
vi.mock("@/features/weft/lib/open-fresh-agent", () => agent);

import {
  createNamedWorkspace,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useUiStore } from "@/shared/stores/ui-store";
import { type Workspace } from "@/shared/stores/viewer-store";
import { registerSlotArea, useSlotAreas } from "@/features/shell/slots/slot-areas";
import { SlotFrame } from "@/features/shell/slots/slot-frame";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { focusLandmarkStop, registerLandmark } from "@/shared/tiling/landmarks";

import { openAreaSwitcherPicker } from "../lib/area-switcher-opener";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { TEAM, resetStrip, seedStrip, shellWs, storyWs } from "./test-utils/open-work-strip";

beforeEach(() => {
  resetStrip();
  resetNamedWorkspacesForTests();
  placed.placeInArea.mockClear();
  useSlotAreas.setState({ bindings: {}, focused: null });
  agent.startAgentInTeam.mockClear();
  useUiStore.setState({ workspacePaletteOpen: false });
});

/** The options' names: a row's own label, else its text. */
const options = () =>
  screen.getAllByRole("option").map((o) => o.getAttribute("aria-label") ?? o.textContent);

const AREAS = [
  ["bottom", "Bottom", "right", "Right"],
  ["right", "Right", "bottom", "Bottom"],
] as const;

describe.each(AREAS)("the %s area's ▾", (area, Name, other, OtherName) => {
  const ws = [storyWs("431"), storyWs("418"), shellWs("notes")];
  /** The strip, with `mine` bound to this area and `theirs` to the other. */
  const seed = (mine: Workspace | null, theirs: Workspace | null, all = ws) => {
    seedStrip(all, { active: "none" });
    useSlotAreas.setState({
      bindings: {
        ...(mine ? { [area]: workspaceKey(TEAM, mine) } : {}),
        ...(theirs ? { [other]: workspaceKey(TEAM, theirs) } : {}),
      },
    });
  };
  /** The ▾, beside the other area's frame, whose name its picker reads. */
  const renderSwitcher = () =>
    render(
      <>
        <SlotFrame area={other} label={OtherName} teamKey={null} asSlot={false}>
          {null}
        </SlotFrame>
        <WorkspaceSwitcher area={area} label={Name} teamKey={TEAM} />
      </>,
    );
  const trigger = () => screen.getByRole("button", { name: new RegExp(`^${Name} pane:`) });

  it("names the area and its workspace as its chip does, and pops up a listbox", () => {
    seed(ws[1]!, null);
    renderSwitcher();
    expect(trigger()).toHaveAccessibleName(`${Name} pane: 418 workspace. Change workspace`);
    expect(trigger()).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger()).toHaveTextContent(/^418$/);
    expect(trigger().querySelector("[data-area-switcher-chevron]")).not.toBeNull();
  });

  it("carries the chip's never-saved mark and word for an unsaved named workspace", () => {
    const id = createNamedWorkspace({ name: "Bug hunt", createdBy: "person" });
    const named: Workspace = { id, kind: "named", cwd: "/repo", status: "ready" };
    seed(named, null, [named]);
    renderSwitcher();
    expect(trigger()).toHaveAccessibleName(
      `${Name} pane: Bug hunt, unsaved workspace. Change workspace`,
    );
    expect(trigger().querySelector("[data-strip-unsaved]")).not.toBeNull();
  });

  it("reads Pick a workspace with nothing bound", () => {
    seed(null, null);
    renderSwitcher();
    expect(trigger()).toHaveAccessibleName(`${Name} pane: no workspace. Pick a workspace`);
    expect(trigger()).toHaveTextContent("Pick a workspace");
  });

  it.each(["{Enter}", " ", "{ArrowDown}"])(
    "opens below itself on %s, focused on Find, the strip in order with no keys",
    async (key) => {
      seed(ws[0]!, null);
      const user = userEvent.setup();
      renderSwitcher();
      trigger().focus();
      await user.keyboard(key);
      const find = await screen.findByRole("combobox", { name: "Find a workspace" });
      expect(find).toHaveFocus();
      expect(screen.getByRole("listbox").closest("[data-side]")).toHaveAttribute(
        "data-side",
        "bottom",
      );
      expect(options()).toEqual(["431, here", "418", "notes"]);
    },
  );

  it("marks the shown row here and the other area's in it, neither picked; picks with placeInArea", async () => {
    seed(ws[0]!, ws[1]!);
    const user = userEvent.setup();
    renderSwitcher();
    await user.click(trigger());
    expect(options()).toEqual(["431, here", `418, In ${OtherName}`, "notes"]);
    for (const name of [/^431/, /^418/]) {
      const row = screen.getByRole("option", { name });
      expect(row).toHaveAttribute("aria-disabled", "true");
      await user.click(row);
    }
    expect(placed.placeInArea).not.toHaveBeenCalled();
    // Both take arrow focus; Enter on them picks nothing, on the pickable one it picks.
    const find = screen.getByRole("combobox");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(find).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /^418/ }).id,
    );
    await user.keyboard("{Enter}");
    expect(placed.placeInArea).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(placed.placeInArea).toHaveBeenCalledWith(area, TEAM, "generic:/scratch/notes"),
    );
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("filters as you type, and picks a row by click", async () => {
    seed(ws[0]!, null);
    const user = userEvent.setup();
    renderSwitcher();
    await user.click(trigger());
    await user.type(screen.getByRole("combobox"), "no");
    expect(options()).toEqual(["notes"]);
    await user.click(screen.getByRole("option", { name: /^notes/ }));
    await waitFor(() =>
      expect(placed.placeInArea).toHaveBeenCalledWith(area, TEAM, "generic:/scratch/notes"),
    );
  });

  it("closes on Esc, back to the ▾", async () => {
    seed(ws[0]!, null);
    const user = userEvent.setup();
    renderSwitcher();
    trigger().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(trigger()).toHaveFocus();
    expect(placed.placeInArea).not.toHaveBeenCalled();
  });

  it("offers Open workspace… and Start agent… when no row can be picked", async () => {
    seed(ws[0]!, ws[1]!, [ws[0]!, ws[1]!]);
    const user = userEvent.setup();
    renderSwitcher();
    await user.click(trigger());
    expect(screen.getByText("No other workspace is open.")).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Open workspace…" }));
    expect(useUiStore.getState().workspacePaletteOpen).toBe(true);
  });

  it("registers its own ⌘K opener, not the other area's", async () => {
    seed(null, null);
    const view = renderSwitcher();
    expect(openAreaSwitcherPicker(other)).toBe(false);
    act(() => void openAreaSwitcherPicker(area));
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    view.unmount();
    expect(openAreaSwitcherPicker(area)).toBe(false);
  });

  it("draws its bar while its area's stop holds focus, and is that stop's F6 entry", () => {
    seed(ws[0]!, null);
    render(
      <>
        <WorkspaceSwitcher area={area} label={Name} teamKey={TEAM} />
        <div data-testid="area">
          <button type="button">in the area</button>
        </div>
        <div data-testid="tiles">
          <button type="button">in a tile</button>
        </div>
      </>,
    );
    const off = [
      registerLandmark(`area:${area}`, screen.getByTestId("area")),
      registerLandmark("tiles", screen.getByTestId("tiles")),
    ];
    act(() => screen.getByRole("button", { name: "in the area" }).focus());
    expect(trigger()).toHaveAttribute("data-area-focused", "true");
    act(() => screen.getByRole("button", { name: "in a tile" }).focus());
    expect(trigger()).not.toHaveAttribute("data-area-focused");
    act(() => void focusLandmarkStop(`area:${area}`));
    expect(trigger()).toHaveFocus();
    off.forEach((unregister) => unregister());
  });
});

describe("the picker", () => {
  const seedThree = () => {
    seedStrip([storyWs("431"), storyWs("418"), shellWs("notes")], { active: "none" });
    useSlotAreas.setState({ bindings: { right: workspaceKey(TEAM, storyWs("431")) } });
  };
  const trigger = () => screen.getByRole("button", { name: /^Right pane:/ });
  const renderSwitcher = () =>
    render(<WorkspaceSwitcher area="right" label="Right" teamKey={TEAM} />);

  it("marks the primary area's foreground workspace in it, not to be picked", async () => {
    const all = [storyWs("431"), storyWs("418"), shellWs("notes")];
    seedStrip(all, { active: all[1]!.id });
    const unregister = registerSlotArea({ id: "main", primary: true });
    const user = userEvent.setup();
    render(
      <>
        <SlotFrame area="main" label="Main" teamKey={null} asSlot={false}>
          {null}
        </SlotFrame>
        <WorkspaceSwitcher area="right" label="Right" teamKey={TEAM} />
      </>,
    );
    await user.click(trigger());
    expect(options()).toEqual(["431", "418, In Main", "notes"]);
    expect(screen.getByRole("option", { name: /^418/ })).toHaveAttribute("aria-disabled", "true");
    unregister();
  });

  it("says nothing matches, out loud, only once a query matches nothing", async () => {
    seedThree();
    const user = userEvent.setup();
    renderSwitcher();
    await user.click(trigger());
    const find = screen.getByRole("combobox");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("status")).toHaveClass("sr-only");
    await user.type(find, "zzz");
    expect(screen.getByRole("status")).toHaveTextContent("No open workspace matches.");
    expect(find).toHaveAttribute("aria-expanded", "false");
  });

  it("doesn't pick on the Enter that confirms an input method's text", async () => {
    seedThree();
    const user = userEvent.setup();
    renderSwitcher();
    await user.click(trigger());
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", isComposing: true });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", keyCode: 229 });
    expect(placed.placeInArea).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("with nothing open, ↑/↓ move over the two actions and Enter runs one, focus back on the ▾", async () => {
    seedStrip([]);
    const user = userEvent.setup();
    renderSwitcher();
    trigger().focus();
    await user.keyboard("{ArrowDown}");
    const listbox = await screen.findByRole("listbox");
    expect(listbox).toHaveFocus();
    expect(screen.getByText("No workspaces are open.")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(agent.startAgentInTeam).toHaveBeenCalledWith(TEAM);
    await waitFor(() => expect(trigger()).toHaveFocus());
  });

  it("draws the bar while its picker is open, which draws outside every stop", async () => {
    seedThree();
    const user = userEvent.setup();
    renderSwitcher();
    await user.click(trigger());
    expect(screen.getByRole("combobox")).toHaveFocus();
    expect(trigger()).toHaveAttribute("data-area-focused", "true");
  });
});
