// SPDX-License-Identifier: MIT
/**
 * The viewer's components for the file-app slots (`shared/tiling/file-app.ts` holds the shape and
 * the viewer owns what draws): Markdown's bar, code's status line, Page ▸ for the document types. Imported for its effect by the
 * tile panels that draw them.
 */
import { setFileAppSlots } from "@/shared/tiling/file-app";

import { CodeStatusLine } from "./code-status-line";
import { MarkdownAppBar } from "./markdown-app-bar";
import { PageLookMenu } from "./page-look-menu";

setFileAppSlots("markdown", { appBar: MarkdownAppBar });
setFileAppSlots("code", { statusLine: CodeStatusLine });
for (const id of ["pdf", "doc", "sheet"] as const) setFileAppSlots(id, { typeMenu: PageLookMenu });
