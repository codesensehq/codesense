// SPDX-License-Identifier: MIT
/**
 * A group menu row for a group whose file the store can't read: listed as "can't be read", with
 * one action, Open file, which selects the file in the file manager. The row is display-only:
 * choosing the group keeps the tiles that show (`switchToGroup` refuses it), and nothing here
 * writes the file, which the store never overwrites.
 */
import { memo, useEffect, useState } from "react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { logger } from "@/shared/lib/logger";
import { CANT_BE_READ, useUnreadableGroupFile } from "@/shared/stores/unreadable-group-files";
import { groupReveal } from "@/tauri/commands";

import { groupFileOf } from "../lib/group-menu";

type GroupFile = { org: string; id: string };

/** Group `groupId`'s file when the store can't read it, else null. */
export function useFailedGroupFile(teamKey: string, groupId: string): GroupFile | null {
  const [file, setFile] = useState<GroupFile | null>(null);
  useEffect(() => {
    let live = true;
    void groupFileOf(teamKey, groupId).then((f) => live && setFile(f));
    return () => {
      live = false;
    };
  }, [teamKey, groupId]);
  return useUnreadableGroupFile(file) ? file : null;
}

export const GroupFileFailedRow = memo(function GroupFileFailedRow({
  name,
  file,
}: {
  name: string;
  file: GroupFile;
}) {
  return (
    <div role="group" aria-label={`${name}, ${CANT_BE_READ}`} data-group-row-failed={file.id}>
      <div className="flex min-w-0 items-center gap-1 px-2 py-1.5 text-sm">
        <span className="truncate">{name}</span>
        <span className="shrink-0 text-muted-foreground">· {CANT_BE_READ}</span>
      </div>
      <DropdownMenuItem
        className="pl-4"
        onSelect={() =>
          void groupReveal(file.org, file.id).catch((e) =>
            logger.warn("groups", `could not show the group file: ${String(e)}`),
          )
        }
      >
        Open file
      </DropdownMenuItem>
    </div>
  );
});
