// SPDX-License-Identifier: MIT
import { basename } from "@/shared/lib/path";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

/** True when the path's extension is a picture an agent can read (PNG, JPEG, GIF, WebP). */
export function isImagePath(path: string): boolean {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** True when every dropped path is an image (an empty drop is not). */
export function isImageDrop(paths: string[]): boolean {
  return paths.length > 0 && paths.every(isImagePath);
}

/** The one-line marker the CLI view shows for N images: "(1 image)", "(3 images)". */
export function imageLine(count: number): string {
  return `(${count} ${count === 1 ? "image" : "images"})`;
}

/** The toast shown when images are dropped on an agent terminal. */
export function imageDropToast(count: number): string {
  return `Added ${count} ${count === 1 ? "image" : "images"}`;
}
