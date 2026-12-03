// SPDX-License-Identifier: MIT
/**
 * An image tab and an Excalidraw tab: a `doc:` ref to either, as a nav, ⌘P or tile_open sends,
 * draws the file of its team's content in the viewer the workspace viewer opens it in. The two
 * viewers are stand-ins that show what they were handed.
 */
import { render, screen } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";

vi.mock("@/features/dashboard/components/image-viewer", () => ({
  ImageViewer: (p: { filePath: string; teamContentPath?: string }) => (
    <div data-testid="image-viewer" data-file={p.filePath} data-content={p.teamContentPath} />
  ),
}));
vi.mock("@/features/dashboard/components/excalidraw-viewer", () => ({
  ExcalidrawViewer: (p: { filePath: string; readOnly?: boolean }) => (
    <div
      data-testid="excalidraw-viewer"
      data-file={p.filePath}
      data-read-only={String(!!p.readOnly)}
    />
  ),
}));

import { ExcalidrawDocBody, ImageDocBody } from "./tile-host-mount";

beforeEach(() => {
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "default" }] }] as never,
  });
});

describe("an image or Excalidraw tile body", () => {
  it("draws a doc ref to an image in the image viewer, at its path in its team's content", () => {
    render(<ImageDocBody tileKey="doc:acme:default/art/logo.png" />);
    const viewer = screen.getByTestId("image-viewer");
    const file = viewer.getAttribute("data-file")!;
    const content = viewer.getAttribute("data-content")!;
    expect(file).toBe(`${content}/art/logo.png`);
    expect(content.startsWith("/orgs/acme/")).toBe(true);
    expect(viewer.closest("[data-viewer-path]")?.getAttribute("data-viewer-path")).toBe(file);
  });

  it("draws a doc ref to a drawing on the editable Excalidraw canvas", () => {
    render(<ExcalidrawDocBody tileKey="doc:acme:default/flows/login.excalidraw" />);
    const viewer = screen.getByTestId("excalidraw-viewer");
    expect(viewer.getAttribute("data-file")).toMatch(
      /^\/orgs\/acme\/.*\/flows\/login\.excalidraw$/,
    );
    expect(viewer.getAttribute("data-read-only")).toBe("false");
    expect(viewer.closest("[data-viewer-path]")).not.toBeNull();
  });

  it("draws nothing for an org it doesn't know", () => {
    const { container } = render(<ImageDocBody tileKey="doc:globex:core/art/logo.png" />);
    expect(container.querySelector("[data-viewer-path]")).toBeNull();
  });
});
