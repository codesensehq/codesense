// SPDX-License-Identifier: MIT
/**
 * A diff tile's changed files, grouped by folder: each file with its M/A/D/R badge, its +/− line
 * counts and a small bar of how much of the change was added.
 */
import type { PublishFile } from "@/features/git-sync/lib/types";
import { basename, dirname } from "@/shared/lib/path";

type Letter = "M" | "A" | "D" | "R";

const LETTER_TONE: Record<Letter, string> = {
  M: "text-warning",
  A: "text-[color:var(--cs-status-added)]",
  D: "text-destructive",
  R: "text-[color:var(--cs-status-renamed)]",
};
const LETTER_NAME: Record<Letter, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
};

export function letterOf(file: PublishFile): Letter {
  if (file.renamedFrom || file.badges?.includes("rename")) return "R";
  return file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M";
}

export interface FileGroup {
  folder: string;
  files: PublishFile[];
}

/** The files by folder, folders and the files in them in path order. */
export function groupByFolder(files: readonly PublishFile[]): FileGroup[] {
  const groups = new Map<string, PublishFile[]>();
  for (const file of files) {
    const folder = dirname(file.path);
    groups.set(folder, [...(groups.get(folder) ?? []), file]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, list]) => ({
      folder,
      files: list.sort((a, b) => a.path.localeCompare(b.path)),
    }));
}

/** Five blocks: the share of the changed lines that were added, green, the rest red. */
function ChangeBar({ added, removed }: { added: number; removed: number }) {
  const total = added + removed;
  if (total === 0) return <span className="w-[30px]" aria-hidden />;
  const green = Math.min(5, Math.max(added > 0 ? 1 : 0, Math.round((added / total) * 5)));
  return (
    <span className="flex w-[30px] gap-px" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className={`h-2 w-1.5 rounded-[1px] ${i < green ? "bg-[var(--cs-status-added)]" : "bg-[var(--cs-status-deleted)]"}`}
        />
      ))}
    </span>
  );
}

export function DiffFileList({
  files,
  current,
  onPick,
  className,
}: {
  files: readonly PublishFile[];
  current: string | null;
  onPick: (path: string) => void;
  className?: string;
}) {
  return (
    <ul aria-label="Changed files" className={`overflow-auto py-1 ${className ?? ""}`}>
      {groupByFolder(files).map((group) => (
        <li key={group.folder} role="presentation">
          <div className="truncate px-2 pb-0.5 pt-1.5 text-xs font-semibold text-muted-foreground">
            {group.folder || "Top level"}
          </div>
          <ul>
            {group.files.map((f) => {
              const letter = letterOf(f);
              const selected = f.path === current;
              return (
                <li key={f.path}>
                  <button
                    type="button"
                    title={f.renamedFrom ? `${f.renamedFrom} → ${f.path}` : f.path}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => onPick(f.path)}
                    className={`flex w-full items-center gap-1.5 px-2 py-0.5 text-left text-xs ${
                      selected ? "bg-accent text-foreground" : "hover:bg-foreground/5"
                    }`}
                  >
                    <span
                      role="img"
                      aria-label={LETTER_NAME[letter]}
                      className={`w-3 flex-none text-center font-semibold ${LETTER_TONE[letter]}`}
                    >
                      {letter}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{basename(f.path)}</span>
                    {(f.added !== undefined || f.removed !== undefined) && (
                      <span className="flex-none tabular-nums text-muted-foreground">
                        <span className="text-[color:var(--cs-status-added)]">+{f.added ?? 0}</span>{" "}
                        <span className="text-destructive">−{f.removed ?? 0}</span>
                      </span>
                    )}
                    <ChangeBar added={f.added ?? 0} removed={f.removed ?? 0} />
                  </button>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** The files column: what it shows named in its header, then the files by folder. `empty` stands
 *  in for the list when there are none. */
export function DiffFileColumn({
  title,
  note,
  files,
  current,
  onPick,
  empty,
  className,
}: {
  title: string;
  note?: string;
  files: readonly PublishFile[];
  current: string | null;
  onPick: (path: string) => void;
  empty?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex min-h-0 min-w-0 flex-col ${className ?? ""}`}>
      <div
        className="flex-none truncate border-b px-2 py-1 text-xs"
        title={`${title} ${note ?? ""}`}
      >
        <span className="font-semibold">{title}</span>
        {note && <span className="text-muted-foreground"> · {note}</span>}
      </div>
      {files.length === 0 ? (
        empty
      ) : (
        <DiffFileList files={files} current={current} onPick={onPick} className="min-h-0 flex-1" />
      )}
    </div>
  );
}
