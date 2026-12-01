// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetNotFoundForTests, setNotFound, useNotFound } from "@/shared/stores/not-found-store";

import { NotFoundBody, NotFoundTile, type NotFoundSeams } from "./not-found-tile";

const GONE = "doc:acme:core/dashboards/pipeline-old.html";

function seams() {
  return {
    openMatch: vi.fn<NotFoundSeams["openMatch"]>(),
    find: vi.fn<NotFoundSeams["find"]>(),
    remove: vi.fn<NotFoundSeams["remove"]>(),
  };
}

afterEach(() => resetNotFoundForTests());

describe("NotFoundTile", () => {
  it("names the gone file and offers its match, Find and Remove", () => {
    const s = seams();
    const row = {
      ref: GONE,
      path: "core/dashboards/pipeline-old.html",
      match: "dashboards/pipeline.html",
    };
    render(<NotFoundTile row={row} seams={s} />);
    expect(screen.getByText("Not found · core/dashboards/pipeline-old.html")).toBeInTheDocument();
    expect(
      screen.getByText("Moved by a sync? A match: dashboards/pipeline.html"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open match" }));
    expect(s.openMatch).toHaveBeenCalledWith(GONE, "dashboards/pipeline.html");
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(s.find).toHaveBeenCalledWith(row);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(s.remove).toHaveBeenCalledWith(GONE);
  });

  it("shows no match line and no Open match without a match", () => {
    render(<NotFoundTile row={{ ref: GONE, path: "core/gone.md" }} seams={seams()} />);
    expect(screen.getByText("Not found · core/gone.md")).toBeInTheDocument();
    expect(screen.queryByText(/Moved by a sync/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Open match" })).toBeNull();
    expect(screen.getByRole("button", { name: "Find" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });

  it("is a tile kind, so the tile host lets pointer input through to it", () => {
    render(<NotFoundTile row={{ ref: GONE, path: "core/gone.md" }} seams={seams()} />);
    // The host mount turns pointer input off for a tile body that holds no `[data-tile-kind]`.
    expect(screen.getByRole("group").matches("[data-tile-kind]")).toBe(true);
  });
});

describe("NotFoundBody", () => {
  it("replaces only its own tile's body, and only while the head names its ref", () => {
    const rendered = vi.fn<(name: string) => void>();
    const renders = (name: string) => rendered.mock.calls.filter(([n]) => n === name).length;
    function Body({ name }: { name: string }) {
      rendered(name);
      return <p>{name} body</p>;
    }
    // The tile host's dispatch: the "Not found" body in place of the tile's own.
    function Leaf({ tileKey, name }: { tileKey: string; name: string }) {
      if (useNotFound(tileKey)) return <NotFoundBody tileKey={tileKey} />;
      return <Body name={name} />;
    }
    render(
      <>
        <Leaf tileKey={GONE} name="gone" />
        <Leaf tileKey="doc:acme:core/kept.md" name="kept" />
      </>,
    );
    expect(screen.getByText("gone body")).toBeInTheDocument();
    const kept = renders("kept");

    act(() => setNotFound("acme:main", [{ ref: GONE, path: "core/old.html" }]));
    expect(screen.queryByText("gone body")).toBeNull();
    expect(screen.getByText("Not found · core/old.html")).toBeInTheDocument();
    expect(screen.getByText("kept body")).toBeInTheDocument();
    expect(renders("kept")).toBe(kept);

    act(() => setNotFound("acme:main", []));
    expect(screen.getByText("gone body")).toBeInTheDocument();
    expect(screen.queryByText(/Not found/)).toBeNull();
    expect(renders("kept")).toBe(kept);
  });
});
