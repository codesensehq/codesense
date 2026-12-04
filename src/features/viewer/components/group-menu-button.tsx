// SPDX-License-Identifier: MIT
/**
 * The group menu: one menu for the workspace or group that shows, opened from its button at the
 * strip's right end ("Group: Morning triage", or "Workspace: ‹name›"). It lists the team's groups
 * with their ⌃⌘ keys, the one showing checked, then "Save as group…" and, with tiles on, "Even
 * out sizes" (⌥⌘=, as the tile ⋯ menu's row); with a group showing,
 * "This group" holds Rename…, Open in New Window and Delete; with a story workspace showing,
 * "This workspace" holds Open in New Window and "Close and keep the workspace". After the groups
 * come "New workspace", the saved named workspaces not open, and, with a named workspace showing,
 * its Save…, Rename…, Open in New Window, Duplicate, Close and Delete. A group opens itself in the
 * new window; a workspace opens its team's Home (`open-in-new-window.ts`). With tiles off there
 * is no Open in New Window. Save as group and Rename turn their row into a name field:
 * Enter saves, Esc cancels. A refused Delete stays in the menu and the status line says why.
 *
 * Holding ⌃⌘ for 600 ms shows the group keys on the status line, until either key lets go.
 * Choosing a workspace outside the group that shows goes back to the view the switch left.
 */
import { Layers } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InlineRename } from "@/shared/components/inline-rename";
import {
  ctrlCmdChordsFire,
  formatKeystrokeDisplay,
  hasCtrlAndCmd,
} from "@/shared/lib/shortcuts/keystroke";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { resolveBindings } from "@/shared/lib/shortcuts/registry";
import {
  clearStatusLine,
  getStatusLineState,
  holdStatusLine,
  postStatusLine,
  releaseStatusLine,
  STATUS_LINE_HINT_KEY,
} from "@/shared/stores/status-line-store";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { useNamedWorkspaces } from "@/shared/stores/named-workspaces";
import { shownGroupsOf, useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import {
  groupTarget,
  homeTarget,
  OPEN_IN_NEW_WINDOW,
  openInNewWindow,
  type OpenTarget,
} from "@/shared/windows/open-in-new-window";

import { useShortcutText } from "../hooks/use-shortcut-text";
import { GroupFileFailedRow, useFailedGroupFile } from "./group-file-failed";
import { EvenOutItem } from "./tile-move-menu";
import {
  closeAndKeepRow,
  deleteGroup,
  GROUP_KEY_COUNT,
  groupNameProblem,
  leaveGroupFor,
  ONLY_GROUP,
  renameGroup,
  saveAsGroup,
  shownGroupIdIn,
  switchToGroup,
} from "../lib/group-menu";
import {
  closeNamedWorkspaceTile,
  deleteNamedWorkspaceTile,
  duplicateNamedWorkspaceTile,
  nameNamedWorkspace,
  newNamedWorkspace,
  openSavedNamedWorkspace,
  workspaceNameProblem,
} from "../lib/named-workspaces-app";
import { newWorkspaceLabel } from "../lib/terminal-column";
import { useOpensInBottom } from "../lib/cli-workspace/store/terminal-selectors";
import type { WorkspaceGroup } from "../lib/workspace-groups";
import { usePillLabel } from "./workspace-pill";
import { useScopeActive } from "@/shared/lib/warm-scopes/use-scope-tier";

/** How long ⌃⌘ is held before the key hint shows. */
export const GROUP_HINT_MS = 600;

const FIELD_CLASS =
  "w-64 rounded border border-input bg-background px-2 py-1 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** ⌃⌘`n`'s key text, following a rebind; "" off macOS, where the group keys don't fire. */
export function useGroupKeyText(n: number | null): string {
  const text = useShortcutText(`viewer.switch-group-${n ?? 0}`);
  return n !== null && ctrlCmdChordsFire() ? text : "";
}

/** The group `teamKey` shows, read from the store so a rename shows at once. */
function useShownGroup(teamKey: string): WorkspaceGroup | null {
  return useViewerStore((s) => {
    const id = shownGroupIdIn(s, teamKey);
    return (id && shownGroupsOf(s, teamKey).find((g) => g.id === id)) || null;
  });
}

function useActiveWorkspace(teamKey: string): Workspace | null {
  return useViewerStore(
    (s) => s.workspaces[teamKey]?.find((w) => w.id === s.activeWorkspace[teamKey]) ?? null,
  );
}

function WorkspaceName({ workspace }: { workspace: Workspace }) {
  return <>{usePillLabel(workspace)}</>;
}

/** Shows the group keys on the status line while ⌃⌘ is held past `GROUP_HINT_MS`. Only the team on
 *  screen listens: a hidden, still-mounted team installs nothing. */
function useGroupKeyHint(teamKey: string, groups: readonly WorkspaceGroup[]) {
  const ownsKeys = useScopeActive(teamKey);
  const shortcuts = useShortcutsStore((s) => s.shortcuts);
  const bindings = resolveBindings(shortcuts);
  const keyText = (n: number) => {
    try {
      return formatKeystrokeDisplay(bindings.get(`viewer.switch-group-${n}`)?.keystroke ?? "");
    } catch {
      return "";
    }
  };
  const text = !ctrlCmdChordsFire()
    ? ""
    : groups
        .slice(0, GROUP_KEY_COUNT)
        .flatMap((g, i) => (keyText(i + 1) ? [`${keyText(i + 1)} ${g.name}`] : []))
        .join(" · ");
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);
  useEffect(() => {
    if (!ownsKeys) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let shown = false;
    let held = false;
    const end = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!shown) return;
      shown = false;
      clearStatusLine(STATUS_LINE_HINT_KEY);
      if (held) releaseStatusLine();
      held = false;
    };
    const down = (e: KeyboardEvent) => {
      const onlyCtrlCmd = hasCtrlAndCmd(e) && !e.altKey && !e.shiftKey;
      if (!onlyCtrlCmd || (e.key !== "Control" && e.key !== "Meta")) {
        if (!onlyCtrlCmd) end();
        return;
      }
      if (timer || shown || !textRef.current) return;
      timer = setTimeout(() => {
        timer = null;
        shown = true;
        postStatusLine({ key: STATUS_LINE_HINT_KEY, kind: "info", text: textRef.current });
        held = !getStatusLineState().held;
        if (held) holdStatusLine();
      }, GROUP_HINT_MS);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") end();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", end);
      end();
    };
  }, [ownsKeys]);
}

/** Goes back to the view a switch left when a workspace outside the shown group gets focus. */
function useLeaveGroupOnFocus(teamKey: string) {
  useEffect(
    () =>
      useViewerStore.subscribe((s, prev) => {
        const id = s.activeWorkspace[teamKey];
        if (id && id !== prev.activeWorkspace[teamKey]) leaveGroupFor(teamKey, id);
      }),
    [teamKey],
  );
}

function GroupRow({
  teamKey,
  group,
  n,
}: {
  teamKey: string;
  group: WorkspaceGroup;
  n: number | null;
}) {
  const key = useGroupKeyText(n);
  const failed = useFailedGroupFile(teamKey, group.id);
  if (failed) return <GroupFileFailedRow name={group.name} file={failed} />;
  return (
    <DropdownMenuRadioItem value={group.id} data-group-row={group.id}>
      <span className="truncate">{group.name}</span>
      {key && <DropdownMenuShortcut>{key}</DropdownMenuShortcut>}
    </DropdownMenuRadioItem>
  );
}

/** A row turned name field: Enter saves, Esc cancels. Typed keys stay in the field. */
function NameField({
  label,
  value,
  hint,
  field = "Group name",
  validate = groupNameProblem,
  onSubmit,
  onCancel,
}: {
  label: string;
  value: string;
  hint?: string;
  field?: string;
  validate?: (name: string) => string | null;
  onSubmit: (name: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  return (
    <div className="p-1" role="group" aria-label={label} onKeyDown={(e) => e.stopPropagation()}>
      <InlineRename
        value={value}
        ariaLabel={field}
        commitOnBlur={false}
        className={FIELD_CLASS}
        validate={validate}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />
      {hint && <p className="max-w-64 px-1 pt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Open in New Window for `target`; nothing with tiles off. */
function EvenOutRow({ teamKey }: { teamKey: string }) {
  const tilesOn = useViewerStore((s) => s.terminalLayout.tiles === true);
  return tilesOn ? <EvenOutItem teamKey={teamKey} /> : null;
}

function OpenInNewWindowItem({ target }: { target: OpenTarget }) {
  const tilesOn = useViewerStore((s) => s.terminalLayout.tiles === true);
  if (!tilesOn) return null;
  return (
    <DropdownMenuItem data-open-in-new-window="" onSelect={() => void openInNewWindow(target)}>
      {OPEN_IN_NEW_WINDOW}
    </DropdownMenuItem>
  );
}

export const GroupMenuButton = memo(function GroupMenuButton({ teamKey }: { teamKey: string }) {
  const groups = useViewerStore((s) => shownGroupsOf(s, teamKey));
  const shown = useShownGroup(teamKey);
  const workspace = useActiveWorkspace(teamKey);
  const inBottom = useOpensInBottom();
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState<
    "save" | "rename" | "workspace-save" | "workspace-rename" | null
  >(null);
  const namedRows = useNamedWorkspaces();
  const named =
    workspace?.kind === "named" ? namedRows.find((r) => r.id === workspace.id) : undefined;
  const savedClosed = namedRows.filter((r) => r.saved && !r.open);
  useGroupKeyHint(teamKey, groups);
  useLeaveGroupOnFocus(teamKey);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setNaming(null);
  };
  const close = () => onOpenChange(false);
  const submit = (run: () => Promise<string | null>) => async () => {
    const problem = await run();
    if (!problem) close();
    return problem;
  };
  const only = groups.length === 1;

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-group-menu=""
          className="flex h-6 shrink-0 items-center gap-1 rounded px-1.5 hover:bg-accent/40 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
        >
          <Layers size={12} aria-hidden />
          {/* The name is the visible text after this, so it holds what shows. */}
          <span className="sr-only">{"Group menu, "}</span>
          <span className="whitespace-nowrap">
            {shown ? (
              `Group: ${shown.name}`
            ) : workspace ? (
              <>
                Workspace: <WorkspaceName workspace={workspace} />
              </>
            ) : (
              "Workspace"
            )}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Group menu" className="min-w-64">
        {groups.length > 0 && (
          <>
            <DropdownMenuLabel>Groups</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={shown?.id ?? ""}
              onValueChange={(id) => void switchToGroup(teamKey, id)}
            >
              {groups.map((group, i) => (
                <GroupRow
                  key={group.id}
                  teamKey={teamKey}
                  group={group}
                  n={i < GROUP_KEY_COUNT ? i + 1 : null}
                />
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {naming === "save" ? (
          <NameField
            label="Save as group"
            value=""
            hint="Copies these tiles and their last places into a new group and shows it."
            onSubmit={(name) => submit(() => saveAsGroup(teamKey, name))()}
            onCancel={close}
          />
        ) : (
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault();
              setNaming("save");
            }}
          >
            Save as group…
          </DropdownMenuItem>
        )}
        <EvenOutRow teamKey={teamKey} />
        {shown && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{`This group (${shown.name})`}</DropdownMenuLabel>
            {naming === "rename" ? (
              <NameField
                label="Rename group"
                value={shown.name}
                onSubmit={(name) => submit(() => renameGroup(teamKey, shown.id, name))()}
                onCancel={close}
              />
            ) : (
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  setNaming("rename");
                }}
              >
                Rename…
              </DropdownMenuItem>
            )}
            <OpenInNewWindowItem target={groupTarget(teamKey, shown)} />
            <DropdownMenuItem
              aria-disabled={only || undefined}
              data-refused={only || undefined}
              className={only ? "text-muted-foreground" : undefined}
              onSelect={(e) => {
                // A refused Delete keeps the menu open; the status line says why.
                if (only) e.preventDefault();
                void deleteGroup(teamKey, shown.id);
              }}
            >
              {only ? ONLY_GROUP : "Delete"}
            </DropdownMenuItem>
          </>
        )}
        {!shown && workspace?.kind === "story" && workspace.storyId && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              This workspace (<WorkspaceName workspace={workspace} />)
            </DropdownMenuLabel>
            <OpenInNewWindowItem target={homeTarget(teamKey)} />
            <DropdownMenuItem onSelect={() => void closeAndKeepRow(teamKey, workspace)}>
              Close and keep the workspace
            </DropdownMenuItem>
          </>
        )}
        {/* Named workspaces follow the groups, so a group stays the menu's first item. */}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void newNamedWorkspace(teamKey)}>
          {newWorkspaceLabel(inBottom)}
        </DropdownMenuItem>
        {savedClosed.length > 0 && (
          <>
            <DropdownMenuLabel>Saved workspaces</DropdownMenuLabel>
            {savedClosed.map((row) => (
              <DropdownMenuItem
                key={row.id}
                data-named-workspace-row={row.id}
                onSelect={() => void openSavedNamedWorkspace(teamKey, row.id)}
              >
                <span className="truncate">{row.name}</span>
              </DropdownMenuItem>
            ))}
          </>
        )}
        {named && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{`This workspace (${named.name})`}</DropdownMenuLabel>
            {!named.saved &&
              (naming === "workspace-save" ? (
                <NameField
                  label="Save workspace"
                  field="Workspace name"
                  value={named.name}
                  hint="Saved, it reopens with its agents and saves each change."
                  validate={(name) => workspaceNameProblem(name, named.id)}
                  onSubmit={(name) =>
                    submit(() => nameNamedWorkspace(named.id, name, { save: true }))()
                  }
                  onCancel={close}
                />
              ) : (
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault();
                    setNaming("workspace-save");
                  }}
                >
                  Save…
                </DropdownMenuItem>
              ))}
            {naming === "workspace-rename" ? (
              <NameField
                label="Rename workspace"
                field="Workspace name"
                value={named.name}
                validate={(name) => workspaceNameProblem(name, named.id)}
                onSubmit={(name) => submit(() => nameNamedWorkspace(named.id, name))()}
                onCancel={close}
              />
            ) : (
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  setNaming("workspace-rename");
                }}
              >
                Rename…
              </DropdownMenuItem>
            )}
            <OpenInNewWindowItem target={homeTarget(teamKey)} />
            {/* The Foreman workspace is never duplicated (a copy would run a second Foreman),
                closed or deleted. */}
            {!isForemanWorkspaceId(named.id) && (
              <>
                <DropdownMenuItem
                  onSelect={() => void duplicateNamedWorkspaceTile(teamKey, named.id)}
                >
                  Duplicate
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void closeNamedWorkspaceTile(teamKey, named.id)}>
                  {named.saved ? "Close" : "Close…"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void deleteNamedWorkspaceTile(teamKey, named.id)}>
                  Delete
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
