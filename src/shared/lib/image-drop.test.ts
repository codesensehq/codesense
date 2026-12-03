// SPDX-License-Identifier: MIT
import { describe, it, expect } from "vitest";
import { imageDropToast, imageLine, isImageDrop, isImagePath } from "./image-drop";

describe("image-drop", () => {
  it("recognises supported image extensions, case-insensitively", () => {
    for (const p of ["/a/b.png", "/a/b.JPG", "/a/b.jpeg", "/a/b.gif", "/a/b.WebP"]) {
      expect(isImagePath(p)).toBe(true);
    }
  });

  it("refuses other files, dotfiles and extension-less names", () => {
    for (const p of ["/a/b.svg", "/a/b.tiff", "/a/b.txt", "/a.png/b", "/a/.png", "/a/png"]) {
      expect(isImagePath(p)).toBe(false);
    }
  });

  it("isImageDrop needs at least one path and all of them images", () => {
    expect(isImageDrop([])).toBe(false);
    expect(isImageDrop(["/a.png", "/b.gif"])).toBe(true);
    expect(isImageDrop(["/a.png", "/b.txt"])).toBe(false);
  });

  it("formats the line and toast with singular and plural", () => {
    expect(imageLine(1)).toBe("(1 image)");
    expect(imageLine(3)).toBe("(3 images)");
    expect(imageDropToast(1)).toBe("Added 1 image");
    expect(imageDropToast(2)).toBe("Added 2 images");
  });
});
