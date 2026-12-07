// SPDX-License-Identifier: MIT
/**
 * The viewer's components for the file-app slots (`shared/tiling/file-app.ts` holds the shape and
 * the viewer owns what draws): Markdown's bar, code's status line. Imported for its effect by the
 * tile panels that draw them.
 */
import { setFileAppSlots } from "@/shared/tiling/file-app";

import { CodeStatusLine } from "./code-status-line";
import { MarkdownAppBar } from "./markdown-app-bar";

setFileAppSlots("markdown", { appBar: MarkdownAppBar });
setFileAppSlots("code", { statusLine: CodeStatusLine });
