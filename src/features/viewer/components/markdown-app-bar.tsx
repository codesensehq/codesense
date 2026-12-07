// SPDX-License-Identifier: MIT
/**
 * The Markdown app's 28 px bar under the tab bar: heading, bold, italic, link, list, code and
 * table, each an edit of the text editor beside it. It shows only in Source (Rendered has no text
 * to edit). A tile narrower than 420 px keeps the first two tools; the rest are the editor's own
 * keys and typing.
 */
import { Bold, Code, Heading, Italic, Link, List, Table, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import type { CodeEditorHandle } from "@/shared/components/code-editor";
import type { FileAppSlotProps } from "@/shared/tiling/file-app";

import { useTileEditorHandle } from "../lib/tile-editor-handle";
import { useFileCopy } from "../lib/tile-file-copy";
import { useTileFileEditing } from "../lib/tile-file-edit";

const TABLE = "| Column | Column |\n| --- | --- |\n| Cell | Cell |\n";

interface Tool {
  id: string;
  label: string;
  Icon: LucideIcon;
  run: (editor: CodeEditorHandle) => void;
}

/** The tools in the order the bar shows them; the first two survive a narrow tile. */
export const MARKDOWN_TOOLS: readonly Tool[] = [
  { id: "heading", label: "Heading", Icon: Heading, run: (e) => e.prefixLines("## ") },
  { id: "bold", label: "Bold", Icon: Bold, run: (e) => e.wrapSelection("**") },
  { id: "italic", label: "Italic", Icon: Italic, run: (e) => e.wrapSelection("*") },
  { id: "link", label: "Link", Icon: Link, run: (e) => e.wrapSelection("[", "](url)") },
  { id: "list", label: "List", Icon: List, run: (e) => e.prefixLines("- ") },
  { id: "code", label: "Code", Icon: Code, run: (e) => e.wrapSelection("`") },
  { id: "table", label: "Table", Icon: Table, run: (e) => e.insertText(TABLE) },
];

export function MarkdownAppBar({ tileKey }: FileAppSlotProps) {
  const copy = useFileCopy();
  const editing = useTileFileEditing(tileKey, copy);
  const editor = useTileEditorHandle(tileKey, copy);
  if (!editing) return null;
  return (
    <div
      role="toolbar"
      aria-label="Markdown formatting"
      data-testid="markdown-app-bar"
      className="@container flex h-7 flex-shrink-0 items-center gap-0.5 border-b border-[var(--border)] px-1.5"
    >
      {MARKDOWN_TOOLS.map(({ id, label, Icon, run }, i) => (
        <button
          key={id}
          type="button"
          aria-label={label}
          title={label}
          data-tool={id}
          disabled={!editor}
          // The editor keeps its selection and focus through the click.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor && run(editor)}
          className={cn(
            "size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40",
            "focus-visible:outline-2 focus-visible:[outline-color:var(--ring)]",
            i < 2 ? "inline-flex" : "hidden @[420px]:inline-flex",
          )}
        >
          <Icon aria-hidden className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
