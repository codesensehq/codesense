// SPDX-License-Identifier: MIT
import { Check } from "lucide-react";

import type { SettingRowSpec } from "@/features/settings/lib/row-matches";
import { useLocalProfileStore } from "@/shared/stores/local-profile-store";

export const ACCOUNT_SECTION_SPEC: SettingRowSpec = {
  key: "account",
  label: "Local profile",
  keywords: ["local", "profile", "account", "identity"],
};

/**
 * Whether the section has anything to do: a choice of profiles, machine access to set up, or a
 * problem to show. With one profile and none of these, Settings lists no Local profile.
 */
export function useLocalProfileSectionShown(): boolean {
  return useLocalProfileStore(
    (s) =>
      (s.status?.profiles.length ?? 0) > 1 ||
      !!s.error ||
      !!s.status?.metadataRecovery?.error ||
      s.status?.active?.machineOwner === null,
  );
}

/** Local namespace selection is independent of agent login and machine enrollment. */
export function AccountSection({ query = "" }: { query?: string }) {
  const status = useLocalProfileStore((s) => s.status);
  const busy = useLocalProfileStore((s) => s.busy);
  const error = useLocalProfileStore((s) => s.error);
  const select = useLocalProfileStore((s) => s.select);
  const initialize = useLocalProfileStore((s) => s.initialize);
  const activeProfile = status?.active ?? null;
  if (query && !"local profile account identity".includes(query.toLowerCase())) return null;
  return (
    <section className="space-y-3 p-4">
      <h1 className="text-lg font-semibold">Local profile</h1>
      <p className="text-sm text-muted-foreground">
        Choose whose local workspace to open. Profiles keep their files and routines separate. Your
        agent manages service login.
      </p>
      {status?.metadataRecovery?.error && (
        <p role="status" className="text-sm text-muted-foreground">
          Local files remain available. Historical machine access metadata could not be recovered:{" "}
          {status.metadataRecovery.error}
          {status.metadataRecovery.pending ? " CodeSense will retry on a later startup." : ""}
        </p>
      )}
      {activeProfile && activeProfile.machineOwner === null && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Set up this local profile to manage machine access. Existing machine ownership checks
            still apply.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void select(activeProfile.principal)}
          >
            Set up machine access
          </button>
        </div>
      )}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button onClick={() => void initialize()}>Retry</button>
        </div>
      )}
      {/* A choice only when there is one to make: one profile is simply the one in use. */}
      {status && status.profiles.length > 1 && (
        <div role="radiogroup" aria-label="Local profiles" className="space-y-1">
          {status.profiles.map((profile) => {
            const selected = status.active?.principal === profile.principal;
            return (
              <button
                key={profile.principal}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                onClick={() => {
                  if (!selected) void select(profile.principal);
                }}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
              >
                <Check
                  aria-hidden
                  className={selected ? "size-4 shrink-0" : "size-4 shrink-0 opacity-0"}
                />
                {profile.displayName}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
