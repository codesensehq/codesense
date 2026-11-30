// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetNotFoundForTests, setNotFound } from "@/shared/stores/not-found-store";

import { NotFoundOr, NotFoundTile, type NotFoundSeams } from "./not-found-tile";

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
});

describe("NotFoundOr", () => {
  it("replaces only its own tile's body, and only while the head names its ref", () => {
    const rendered = vi.fn<(name: string) => void>();
    const renders = (name: string) => rendered.mock.calls.filter(([n]) => n === name).length;
    function Body({ name }: { name: string }) {
      rendered(name);
      return <p>{name} body</p>;
    }
    render(
      <>
        <NotFoundOr tileKey={GONE}>
          <Body name="gone" />
        </NotFoundOr>
        <NotFoundOr tileKey="doc:acme:core/kept.md">
          <Body name="kept" />
        </NotFoundOr>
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
