// SPDX-License-Identifier: MIT
/**
 * Files outside every context in `dev:mock`: a pretend Downloads folder the person opens from (a
 * drop, Finder, Recent), so the "Not in your context" banner and Add to context can be seen and
 * tested. `file_in_context` is false only under that folder; `read_file` serves it and passes every
 * other path on; `ingest_file_into_context` copies into the mock's content store.
 */
import type { HandlerRegistry } from "../mock-router";
import type { MockState } from "../mock-state";

export const MOCK_OUTSIDE_DIR = "/Volumes/Shared/Downloads";

const OUTSIDE_FILES = new Map<string, string>([
  [
    `${MOCK_OUTSIDE_DIR}/meeting-notes.md`,
    "# Meeting notes\n\n- Ship the browser bookmarks\n- Review the Projects plan\n",
  ],
  [`${MOCK_OUTSIDE_DIR}/budget.xlsx`, ""],
  [
    `${MOCK_OUTSIDE_DIR}/landing.html`,
    '<h1 id="title">Landing page</h1>\n<script>document.title = "ran";</script>\n',
  ],
]);

const isOutside = (path: string) => path.startsWith(`${MOCK_OUTSIDE_DIR}/`);

export function outsideFileHandlers(state: MockState, base: HandlerRegistry): HandlerRegistry {
  return {
    file_in_context: (args) => !isOutside(args.path as string),
    grant_person_open: (args) => {
      const path = args.path as string;
      if (isOutside(path) && !OUTSIDE_FILES.has(path)) throw `can't open ${path}: not found`;
      return path;
    },
    read_file: (args) => {
      const path = args.path as string;
      const outside = OUTSIDE_FILES.get(path);
      if (outside != null) return outside;
      if (isOutside(path)) throw "Access denied: path is outside the context repo";
      // A copy Add to context made reads from the content store, as any content file.
      const copied = state.contentFiles.get(path)?.content;
      if (copied != null && base.read_file === undefined) return copied;
      try {
        return base.read_file?.(args);
      } catch (e) {
        if (copied != null) return copied;
        throw e;
      }
    },
    ingest_file_into_context: (args) => {
      const src = args.srcPath as string;
      const dest = args.destPath as string;
      if (state.contentFiles.get(dest) != null) throw `Destination already exists: ${dest}`;
      const content = OUTSIDE_FILES.get(src) ?? state.contentFiles.get(src)?.content;
      if (content == null) throw `No such file: ${src}`;
      state.contentFiles.put({ id: dest, path: dest, content });
      return undefined;
    },
  };
}
