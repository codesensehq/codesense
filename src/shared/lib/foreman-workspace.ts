// SPDX-License-Identifier: MIT
/**
 * The Foreman workspace: the one named workspace CodeSense keeps for the Foreman, which opens on
 * start and can't be closed or deleted. Its id alone marks it. The id lives in
 * `foreman-workspace.json`, which the app's delete guard reads too.
 */
import { CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM } from "./codesense-docs";
import foremanWorkspace from "./foreman-workspace.json";

/** The Foreman workspace's id. No name a person types makes it: a name's slug never holds `--`. */
export const FOREMAN_WORKSPACE_ID: string = foremanWorkspace.id;

/** The saved agent the Foreman runs as: what a session is known as the Foreman's by (a live
 *  Foreman has no role, and a display name is never matched). */
export const FOREMAN_AGENT = "foreman-claude";

/** The bundled Foreman's agent key, in the docs repo's "Getting started" team: the agent the
 *  Foreman workspace runs. */
export const FOREMAN_AGENT_KEY = `${CODESENSE_DOCS_SLUG}/${CODESENSE_DOCS_TEAM}/${FOREMAN_AGENT}`;

/** Whether `id` is the Foreman workspace's. */
export function isForemanWorkspaceId(id: string | null | undefined): boolean {
  return id === FOREMAN_WORKSPACE_ID;
}
