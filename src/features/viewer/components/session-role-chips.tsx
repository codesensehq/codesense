// SPDX-License-Identifier: MIT
import { openRoleEditor } from "@/features/agents/stores/role-editor-store";
import { QueueRole } from "@/shared/components/queue-role";
import type { RoleHolding } from "../hooks/use-role-holdings";

/** Every role a session holds, as chips on their own line under its name: one session keeps one
 *  name, and its roles show beside it, all of them, wrapping rather than cut to "+N". */
export function SessionRoleChips({ holds }: { holds: readonly RoleHolding[] }) {
  if (!holds.length) return null;
  return (
    <span className="ag-holds" data-testid="agent-holds">
      {holds.map((h) => (
        <button
          key={`${h.teamKey}/${h.role}`}
          type="button"
          className="queue-role-chip"
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void openRoleEditor(h.teamKey, h.role);
          }}
        >
          <QueueRole role={h.role} teamKey={h.teamKey} />
        </button>
      ))}
    </span>
  );
}
