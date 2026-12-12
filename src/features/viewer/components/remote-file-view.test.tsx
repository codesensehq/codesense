// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { localMachinePhrase } from "@/shared/lib/local-machine";

import { closeRemoteFile, useRemoteFileView } from "../lib/remote-file-view";
import { RemoteFileView } from "./remote-file-view";

const file = (path: string, text: string) => ({
  path,
  org: "acme",
  team: "core",
  contentRoot: "/orgs/acme/core/content",
  branch: "origin/main",
  text,
});

afterEach(() => closeRemoteFile());

describe("RemoteFileView", () => {
  it("draws nothing until a file is opened from the remote", () => {
    const { container } = render(<RemoteFileView />);
    expect(container.textContent).toBe("");
  });

  it("renders a page in a sandboxed frame with no access to the app, saying where it is from", () => {
    useRemoteFileView.setState({ file: file("/c/design/mockup.html", "<h1>Mockup</h1>") });
    render(<RemoteFileView />);
    expect(screen.getByTestId("remote-file-banner").textContent).toBe(
      `From the team's remote, not on ${localMachinePhrase()} yet.`,
    );
    const frame = screen.getByTestId("remote-file-page");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toBe("<h1>Mockup</h1>");
    expect(screen.getByRole("heading", { name: "mockup.html" })).toBeTruthy();
  });

  it("shows other text as it is", () => {
    useRemoteFileView.setState({ file: file("/c/notes.txt", "plain words") });
    render(<RemoteFileView />);
    expect(screen.getByTestId("remote-file-text").textContent).toBe("plain words");
  });
});
