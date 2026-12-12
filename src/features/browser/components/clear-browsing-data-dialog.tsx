// SPDX-License-Identifier: MIT
/**
 * The Clear browsing data sheet (All time), opened from Settings → General → Browser data and
 * from a Browser tab's ⋯ menu: three choices, all on, and a confirm that names what goes.
 */
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { localMachinePhrase } from "@/shared/lib/local-machine";
import { withErrorToast } from "@/shared/lib/with-error-toast";

import { clearBrowsingData, type ClearChoice } from "../lib/clear-browsing-data";

const CHOICES: { key: keyof ClearChoice; label: string; detail: string }[] = [
  {
    key: "cookies",
    label: "Cookies and site data",
    detail: "Signs you out of every site in the Browser.",
  },
  {
    key: "cache",
    label: "Cached images and files",
    detail: "Pages may load more slowly at first.",
  },
  { key: "history", label: "History", detail: "The pages you and your agents visited." },
];

export function ClearBrowsingDataDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [choice, setChoice] = useState<ClearChoice>({ cookies: true, cache: true, history: true });
  const none = !choice.cookies && !choice.cache && !choice.history;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="clear-browsing-data">
        <AlertDialogHeader>
          <AlertDialogTitle>Clear browsing data</AlertDialogTitle>
          <AlertDialogDescription>
            All time, from the Browser's profile on {localMachinePhrase()}. Bookmarks are kept.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-2 py-1">
          {CHOICES.map(({ key, label, detail }) => (
            <label key={key} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={choice[key]}
                onChange={(e) => setChoice((c) => ({ ...c, [key]: e.target.checked }))}
              />
              <span>
                {label}
                <span className="block text-xs text-muted-foreground">{detail}</span>
              </span>
            </label>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={none}
            onClick={() =>
              withErrorToast(clearBrowsingData(choice), "Couldn't clear browsing data: ")
            }
          >
            Clear data
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
