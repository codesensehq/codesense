// SPDX-License-Identifier: MIT
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const openUrl = vi.fn(async (_url: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (url: string) => openUrl(url) }));

const { GoogleSignInBar } = await import("./google-sign-in-bar");

afterEach(() => {
  cleanup();
  openUrl.mockClear();
});

describe("GoogleSignInBar", () => {
  const signIn = "https://accounts.google.com/v3/signin/identifier?continue=x";

  it("says Google sign-in doesn't work here, and opens it in the person's browser on a click", () => {
    render(<GoogleSignInBar url={signIn} />);
    expect(screen.getByRole("note")).toHaveTextContent("Google sign-in doesn't work");
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open in your browser" }));
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(signIn);
  });

  it("shows nothing on any other page", () => {
    for (const url of [undefined, "about:blank", "https://example.com/signin"]) {
      const { container } = render(<GoogleSignInBar url={url} />);
      expect(container).toBeEmptyDOMElement();
      cleanup();
    }
    expect(openUrl).not.toHaveBeenCalled();
  });
});
