// SPDX-License-Identifier: MIT
import { openUrl } from "@tauri-apps/plugin-opener";

import { Button } from "@/components/ui/button";

import { isGoogleSignIn } from "../lib/browser-sign-in";

/**
 * Says, above a tab's page on Google's sign-in, that Google sign-in doesn't work in the Browser,
 * and offers the person's own browser. Nothing while the page is anywhere else. Only the person's
 * click opens it, and only for a Google sign-in address, checked again at the click.
 */
export function GoogleSignInBar({ url }: { url: string | undefined }) {
  if (!isGoogleSignIn(url)) return null;
  return (
    <div
      role="note"
      className="flex shrink-0 items-center gap-2 border-b bg-muted px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1">Google sign-in doesn't work in the Browser yet.</span>
      <Button
        size="xs"
        variant="outline"
        title="You'll be signed in there, not in this tab."
        onClick={() => {
          if (url && isGoogleSignIn(url)) void openUrl(url).catch(() => {});
        }}
      >
        Open in your browser
      </Button>
    </div>
  );
}
