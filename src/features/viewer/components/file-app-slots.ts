// SPDX-License-Identifier: MIT
/**
 * The viewer's components for the file-app slots (`shared/tiling/file-app.ts` holds the shape and
 * the viewer owns what draws): Markdown's bar, code's status line, Page ▸ for the document types, the Excel bar and status line. Imported for its effect by the
 * tile panels that draw them.
 */
import { setFileAppSlots } from "@/shared/tiling/file-app";

import { CodeStatusLine } from "./code-status-line";
import { MarkdownAppBar } from "./markdown-app-bar";
import { PageLookMenu } from "./page-look-menu";
import { SheetAppBar } from "./sheet-app-bar";
import { SheetStatusLine } from "./sheet-status-line";

setFileAppSlots("markdown", { appBar: MarkdownAppBar });
setFileAppSlots("code", { statusLine: CodeStatusLine });
for (const id of ["pdf", "doc"] as const) setFileAppSlots(id, { typeMenu: PageLookMenu });
setFileAppSlots("sheet", {
  appBar: SheetAppBar,
  statusLine: SheetStatusLine,
  typeMenu: PageLookMenu,
});
