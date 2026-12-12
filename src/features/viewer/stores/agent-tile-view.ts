// SPDX-License-Identifier: MIT
/**
 * An agent tile's view: its Chat or its CLI. A tile keeps the view the person last chose in it
 * (its stored view, remembered on this Mac by tile key), so an agent whose tile mounts again
 * (moved, reattached after a restart) opens where it was left, not on the CLI. A strip tab keeps
 * today's rule: with no chat state, a reattached tab opens on its CLI.
 *
 * A caller can set a view override on a tile (the CLI group shows its agents' CLIs). While it is
 * set the tile shows that view and takes no choice: its switch is disabled and ⌘I does nothing,
 * so neither the stored view nor the session's chat state moves under it, and clearing the
 * override shows the stored view again.
 */
import { create } from "zustand";

import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  closeAgentInboxRail,
  showAgentChat,
  showAgentCli,
  useAgentInboxRailStore,
} from "./agent-inbox-rail-store";

export type AgentTileView = "chat" | "cli";

const STORAGE_KEY = "codesense.tiles.agent-view";
/** The stored views kept on this Mac; the oldest go first. */
export const STORED_VIEWS_KEPT = 200;

type Views = Readonly<Record<string, AgentTileView | undefined>>;

function readStored(): Views {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    const views: Record<string, AgentTileView> = {};
    for (const [key, view] of Object.entries(saved))
      if (view === "chat" || view === "cli") views[key] = view;
    return views;
  } catch {
    return {};
  }
}

function writeStored(views: Views): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(views));
  } catch {
    // A full or refused store keeps the view for this run only.
  }
}

interface AgentTileViewState {
  /** The view the person last chose in each tile, by tile key. */
  stored: Views;
  /** A caller's override, by tile key: wins while set. Kept for the app's lifetime only. */
  override: Views;
}

const useAgentTileViewStore = create<AgentTileViewState>(() => ({
  stored: readStored(),
  override: {},
}));

/** The view `tileKey` keeps, or null when the person never chose one in it. */
export function storedAgentTileView(tileKey: string): AgentTileView | null {
  return useAgentTileViewStore.getState().stored[tileKey] ?? null;
}

/** Records the person's choice in `tileKey`. */
export function storeAgentTileView(tileKey: string, view: AgentTileView): void {
  const { stored } = useAgentTileViewStore.getState();
  if (stored[tileKey] === view) return;
  const rest = Object.entries(stored).filter(([key]) => key !== tileKey);
  const kept = Object.fromEntries([...rest.slice(-(STORED_VIEWS_KEPT - 1)), [tileKey, view]]);
  useAgentTileViewStore.setState({ stored: kept });
  writeStored(kept);
}

/** Sets or, with null, clears the view override on `tileKey`. Never writes its stored view. */
export function setAgentTileViewOverride(tileKey: string, view: AgentTileView | null): void {
  const { override } = useAgentTileViewStore.getState();
  if ((override[tileKey] ?? null) === view) return;
  useAgentTileViewStore.setState({ override: { ...override, [tileKey]: view ?? undefined } });
}

/** The override on `tileKey` now, or null. */
export function agentTileViewOverride(tileKey: string): AgentTileView | null {
  return useAgentTileViewStore.getState().override[tileKey] ?? null;
}

/** Why the tile's switch takes no choice while an override is set. */
export const OVERRIDDEN_VIEW_REASON =
  "This tile's view is set for now: you can switch once that ends.";

/** The override on `tileKey`, or null. */
export function useAgentTileViewOverride(tileKey: string): AgentTileView | null {
  return useAgentTileViewStore((s) => s.override[tileKey] ?? null);
}

/** What the tile shows: its override while set, else its session's chat state. */
export function useAgentTileView(tileKey: string, sessionId: string): AgentTileView {
  const override = useAgentTileViewOverride(tileKey);
  const shown = useAgentInboxRailStore((s) => s.bySession[sessionId]?.shown === true);
  return override ?? (shown ? "chat" : "cli");
}

/** The tile shows `view` by the person's choice: its session's chat follows, and the tile keeps
 *  it. `how` is the switch's: the keyboard follows the view on `focus`. A tile under an override
 *  takes no choice. */
export function chooseAgentTileView(
  tileKey: string,
  sessionId: string,
  view: AgentTileView,
  how: "focus" | "keep",
): void {
  if (useAgentTileViewStore.getState().override[tileKey]) return;
  storeAgentTileView(tileKey, view);
  if (view === "chat") showAgentChat(sessionId, how);
  else {
    showAgentCli(sessionId, how);
    // The person has done what the first-run tip teaches, so it has served its turn.
    useViewerStore.getState().markAgentFlipHintSeen();
  }
}

/** ⌘I on the tile: the other view than the one it shows, with the keyboard following. Nothing
 *  under an override. */
export function flipAgentTile(tileKey: string, sessionId: string): void {
  const shown = useAgentInboxRailStore.getState().bySession[sessionId]?.shown === true;
  chooseAgentTileView(tileKey, sessionId, shown ? "cli" : "chat", "focus");
}

/**
 * The tile's stored view, applied to its session as the tile mounts: in a tile it takes the place
 * of today's "a reattached tab opens on its CLI". A session whose chat state already says the
 * stored view, or a tile with none stored, is left as it is.
 */
export function applyStoredAgentTileView(tileKey: string, sessionId: string): void {
  const stored = storedAgentTileView(tileKey);
  if (!stored) return;
  const shown = useAgentInboxRailStore.getState().bySession[sessionId]?.shown === true;
  if (stored === "chat" && !shown) showAgentChat(sessionId, "keep");
  else if (stored === "cli" && shown) closeAgentInboxRail(sessionId);
}

/** A tile that follows its role to a successor session keeps its view: the chat state of `from`
 *  is carried to `to`, which the tile's stored view then overrides if the person chose one. */
export function carryAgentTileView(from: string, to: string): void {
  const fromShown = useAgentInboxRailStore.getState().bySession[from]?.shown === true;
  const toShown = useAgentInboxRailStore.getState().bySession[to]?.shown === true;
  if (fromShown && !toShown) showAgentChat(to, "keep");
  else if (!fromShown && toShown) closeAgentInboxRail(to);
}

/** Forgets every stored view and override (tests). */
export function resetAgentTileViewsForTests(): void {
  useAgentTileViewStore.setState({ stored: {}, override: {} });
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing kept.
  }
}
