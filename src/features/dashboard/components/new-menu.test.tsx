// SPDX-License-Identifier: MIT
import { act, render, screen, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerNewDocHost,
  requestNewMenu,
  type NewDocHost,
  type NewDocTarget,
} from "@/features/dashboard/lib/new-doc-host";

import { NewMenuButton } from "./new-menu";

const TEAM = "acme:default";
const create = vi.fn();
let unregister = () => {};

function withHost(over: { target?: Partial<NewDocTarget>; host?: Partial<NewDocHost> } = {}) {
  unregister = registerNewDocHost(TEAM, {
    target: () => ({ dir: "/c/docs", label: "docs", readOnly: null, ...over.target }),
    create,
    onlyMeDefault: false,
    onlyMeOffFor: null,
    ...over.host,
  });
}

const plus = () => screen.getByTestId("nav-new-button");
const menu = () => screen.getByTestId("nav-new-menu");

beforeEach(() => create.mockClear());
afterEach(() => unregister());

describe("the Context header's +", () => {
  it("is a button named New, and has nothing to open until the tree is there", () => {
    render(<NewMenuButton teamKey={TEAM} />);
    expect(plus()).toBeDisabled();
  });

  it("opens a menu naming the folder, with the types, Folder and Other file…", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    expect(menu()).toHaveTextContent("New in docs");
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Markdown doc.md", "Excalidraw drawing.excalidraw", "Folder", "Other file…"]);
  });

  it("a pick creates in the folder named, for the team, and closes", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    await userEvent.click(screen.getByTestId("nav-new-markdown"));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: "markdown" }), {
      dir: "/c/docs",
      onlyMe: false,
    });
    expect(screen.queryByTestId("nav-new-menu")).toBeNull();
  });

  it("filters as you type; ↑↓ and Enter pick", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    await userEvent.keyboard("draw");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Excalidraw drawing.excalidraw",
    ]);
    await userEvent.keyboard("{Enter}");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ id: "excalidraw" }),
      expect.anything(),
    );
  });

  it("↓ moves to the next row, and Enter picks that one", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ id: "excalidraw" }),
      expect.anything(),
    );
  });

  it("a filter with no match says so, and offers Other file…", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    await userEvent.keyboard("xls");
    expect(screen.getByTestId("nav-new-no-match")).toHaveTextContent("No type matches “xls” ·");
    await userEvent.click(within(screen.getByTestId("nav-new-no-match")).getByText("Other file…"));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ id: "other" }),
      expect.anything(),
    );
  });

  it("a read-only folder says why on the first line and disables the rows", async () => {
    withHost({ target: { readOnly: "Installed files are read-only" } });
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    expect(menu().querySelector("p")).toHaveTextContent("Installed files are read-only");
    expect(screen.getByTestId("nav-new-markdown")).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByTestId("nav-new-markdown"));
    expect(create).not.toHaveBeenCalled();
  });

  it("Only me creates it in the private space, and says Only you", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    expect(screen.queryByTestId("nav-new-only-you")).toBeNull();
    await userEvent.click(screen.getByTestId("nav-new-only-me"));
    expect(screen.getByTestId("nav-new-only-you")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("nav-new-markdown"));
    expect(create).toHaveBeenCalledWith(expect.anything(), { dir: "/c/docs", onlyMe: true });
  });

  it("starts on Only me in a Private source, and warns when private items are off", async () => {
    withHost({ host: { onlyMeDefault: true, onlyMeOffFor: "default" } });
    render(<NewMenuButton teamKey={TEAM} />);
    await userEvent.click(plus());
    expect(screen.getByTestId("nav-new-only-me")).toBeChecked();
    expect(menu()).toHaveTextContent("Private items are off for default");
  });

  it("⌥⌘N's request opens it once", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    expect(screen.queryByTestId("nav-new-menu")).toBeNull();
    act(() => requestNewMenu(TEAM));
    expect(await screen.findByTestId("nav-new-menu")).toBeInTheDocument();
  });

  it("another team's request does not open it", async () => {
    withHost();
    render(<NewMenuButton teamKey={TEAM} />);
    act(() => requestNewMenu("other:team"));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId("nav-new-menu")).toBeNull();
  });
});
