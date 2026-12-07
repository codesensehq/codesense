// SPDX-License-Identifier: MIT
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";

import { setPageLook, usePageLook, type PageLook, type PageType } from "../lib/page-look";
import { useTileDocFile } from "../lib/tile-doc-file";

const LOOKS: readonly { id: PageLook; label: string }[] = [
  { id: "match", label: "Match theme" },
  { id: "classic", label: "Classic" },
];

const isPageType = (type: string | null): type is PageType =>
  type === "pdf" || type === "doc" || type === "sheet";

/** Page ▸ in the ⋯ of a PDF, Word or Excel tile: how its page is drawn, for every file of the type. */
export function PageLookMenu({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  const type = file ? getViewerFileType(file.filePath) : null;
  if (!isPageType(type)) return null;
  return <PageLookItems type={type} />;
}

function PageLookItems({ type }: { type: PageType }) {
  const look = usePageLook(type);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Page</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={look}
          onValueChange={(next) => {
            const chosen = LOOKS.find((l) => l.id === next);
            if (chosen) setPageLook(type, chosen.id);
          }}
        >
          {LOOKS.map((l) => (
            <DropdownMenuRadioItem key={l.id} value={l.id}>
              {l.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
