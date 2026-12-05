// SPDX-License-Identifier: MIT
/**
 * Named workspaces: a workspace a person or an agent makes by name, which can be saved, closed
 * and opened again later with its agents. Saved ones persist through a small backend (the app's
 * `named-workspaces.json`, behind Tauri commands) and autosave every change from then on;
 * unsaved (never saved) ones live only here. Closing never stops an agent; discarding an unsaved
 * workspace stops only the agents launched into it, never ones it adopted.
 * Plain module state read through React's external-store hook, like the other small stores.
 *
 * The layout of a named workspace is the ordinary tab-grid group file keyed by its id; this
 * slice owns only the record: name, folder, story link, saved state, the agents to resume and,
 * with tiles on, the tile tabs joined to its tile (files, dashboards, rooms).
 */

import { useSyncExternalStore } from "react";

import { FOREMAN_WORKSPACE_ID, isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { logger } from "@/shared/lib/logger";

/** Who made a workspace: the person, or an agent session (which may discard it unprompted). */
export type NamedWorkspaceCreator = "person" | { agentSession: string };

/** An agent tab a saved workspace relaunches on reopen, resuming the CLI session when known.
 *  `launchedHere` marks one launched into this workspace (Discard stops it); an adopted agent,
 *  one opened here from no workspace, leaves it unset and keeps running. */
export interface NamedWorkspaceAgent {
  agentKey: string;
  cwd: string;
  /** The tab's name ("Pip", "Terminal 2"), which the Discard prompt names. */
  name?: string;
  /** The running session's terminal session id, when the window launched it. */
  sessionId?: string;
  /** The running session's CodeSense handle, when an open (the launch sheet or MCP) named it. */
  handle?: string;
  cliSessionId?: string;
  tileKey?: string;
  launchedHere?: boolean;
}

/** The tile tabs joined to a workspace's tile, in order, and the one it shows when that is one
 *  of them. Never the workspace's own id or a terminal's tab. */
export interface NamedWorkspaceTabs {
  keys: string[];
  active?: string;
}

/** The saved record, exactly as the persistence backend stores it. */
export interface SavedNamedWorkspace {
  id: string;
  name: string;
  cwd?: string;
  storyId?: string;
  createdAtMs: number;
  savedAtMs: number;
  lastOpenedAtMs: number;
  /** When it was last used: every landing stamps it. A record from before it existed reads
   *  `lastOpenedAtMs`. The backend keeps only `lastOpenedAtMs`, so a stamp writes both. */
  lastUsedAtMs?: number;
  createdBy: NamedWorkspaceCreator;
  agents: NamedWorkspaceAgent[];
  tabs?: NamedWorkspaceTabs;
}

/** One row of the list: saved and open workspaces alike. `saved: false` means never saved. */
export interface NamedWorkspaceRow {
  id: string;
  name: string;
  cwd?: string;
  storyId?: string;
  saved: boolean;
  open: boolean;
  createdBy: NamedWorkspaceCreator;
  lastOpenedAtMs: number;
  /** The last landing, or `lastOpenedAtMs` for a record that has none. */
  lastUsedAtMs: number;
  agents: NamedWorkspaceAgent[];
  tabs?: NamedWorkspaceTabs;
}

/** Where saved records live. The default keeps them in memory; the app installs the Tauri one. */
export interface NamedWorkspacesPersistence {
  list(): Promise<SavedNamedWorkspace[]>;
  put(record: SavedNamedWorkspace): Promise<void>;
  delete(id: string): Promise<void>;
}

/** What the person chose when closing an unsaved workspace. The prompt applies a name the
 *  person typed with {@link renameNamedWorkspace} before it resolves "save". */
export type CloseUnsavedChoice = "save" | "discard" | "cancel";

/** How a close ended. */
export type CloseOutcome = "closed" | "saved" | "discarded" | "cancelled";

interface Entry {
  record: SavedNamedWorkspace;
  saved: boolean;
  open: boolean;
}

function memoryPersistence(): NamedWorkspacesPersistence {
  const records = new Map<string, SavedNamedWorkspace>();
  return {
    list: async () => [...records.values()].map((r) => structuredClone(r)),
    put: async (record) => {
      records.set(record.id, structuredClone(record));
    },
    delete: async (id) => {
      records.delete(id);
    },
  };
}

let entries = new Map<string, Entry>();
let rows: NamedWorkspaceRow[] = [];
let persistence: NamedWorkspacesPersistence = memoryPersistence();
let promptCloseUnsaved: (row: NamedWorkspaceRow) => Promise<CloseUnsavedChoice> = async () =>
  "cancel";
let stopAgents: (agents: NamedWorkspaceAgent[]) => void = () => {};
let dropTabs: (id: string) => void = () => {};
let now: () => number = () => Date.now();
/** How long a saved workspace waits after its last tab change before it saves them. */
export const TABS_SAVE_DELAY_MS = 500;
const tabSaves = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function toRow(e: Entry): NamedWorkspaceRow {
  const { record } = e;
  return {
    id: record.id,
    name: record.name,
    ...(record.cwd !== undefined ? { cwd: record.cwd } : {}),
    ...(record.storyId !== undefined ? { storyId: record.storyId } : {}),
    saved: e.saved,
    open: e.open,
    createdBy: record.createdBy,
    lastOpenedAtMs: record.lastOpenedAtMs,
    lastUsedAtMs: record.lastUsedAtMs ?? record.lastOpenedAtMs,
    agents: record.agents,
    ...(record.tabs ? { tabs: record.tabs } : {}),
  };
}

/** Open rows first, then saved ones; each most recently used first. */
function emit(): void {
  rows = [...entries.values()]
    .map(toRow)
    .sort(
      (a, b) =>
        Number(b.open) - Number(a.open) ||
        b.lastUsedAtMs - a.lastUsedAtMs ||
        a.name.localeCompare(b.name),
    );
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The longest slug a room id takes (`[a-z0-9][a-z0-9-]{0,63}`), its clash suffix included. */
const SLUG_MAX = 64;

function slugOf(name: string, room = SLUG_MAX): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, room)
    .replace(/-+$/, "");
  return slug || "workspace";
}

/** `ws:<slug>` of the name; a clash takes `-2`, `-3` and so on, still within the slug's
 *  length. */
function freshId(name: string): string {
  const base = `ws:${slugOf(name)}`;
  if (!entries.has(base)) return base;
  for (let n = 2; ; n++) {
    const id = `ws:${slugOf(name, SLUG_MAX - `-${n}`.length)}-${n}`;
    if (!entries.has(id)) return id;
  }
}

/** "Untitled ‹n›", with the smallest n no workspace has as its name. */
function defaultName(): string {
  const names = new Set([...entries.values()].map((e) => e.record.name));
  for (let n = 1; ; n++) if (!names.has(`Untitled ${n}`)) return `Untitled ${n}`;
}

function uniqueName(base: string): string {
  const names = new Set([...entries.values()].map((e) => e.record.name.toLowerCase()));
  const free = (name: string) => !names.has(name.toLowerCase());
  if (free(base)) return base;
  for (let n = 2; ; n++) if (free(`${base} ${n}`)) return `${base} ${n}`;
}

function entryOf(id: string): Entry {
  const entry = entries.get(id);
  if (!entry) throw new Error(`No workspace ${id}`);
  return entry;
}

/** Every saved and open workspace, kept current. */
export function useNamedWorkspaces(): NamedWorkspaceRow[] {
  return useSyncExternalStore(subscribe, () => rows);
}

/** The current rows, outside React. */
export function namedWorkspaceRows(): NamedWorkspaceRow[] {
  return rows;
}

/** The row with this id, or undefined. */
export function namedWorkspaceById(id: string): NamedWorkspaceRow | undefined {
  return rows.find((r) => r.id === id);
}

/** The row with this name (case-insensitive), or undefined. */
export function namedWorkspaceByName(name: string): NamedWorkspaceRow | undefined {
  const key = name.trim().toLowerCase();
  return rows.find((r) => r.name.toLowerCase() === key);
}

/** Whether another workspace already has this name (case-insensitive), so Save and Rename
 *  can refuse it. */
export function namedWorkspaceNameTaken(name: string, exceptId?: string): boolean {
  const row = namedWorkspaceByName(name);
  return row !== undefined && row.id !== exceptId;
}

/** Reads the saved records from the backend; open unsaved workspaces are kept. */
export async function loadNamedWorkspaces(): Promise<void> {
  const saved = await persistence.list();
  const next = new Map<string, Entry>();
  for (const [id, e] of entries) if (e.open || !e.saved) next.set(id, e);
  for (const record of saved) {
    if (next.has(record.id)) continue;
    next.set(record.id, { record, saved: true, open: false });
  }
  entries = next;
  emit();
}

/** The name the Foreman workspace is made with. */
export const FOREMAN_WORKSPACE_NAME = "Foreman";

/** Why closing, ending or deleting the Foreman workspace is refused. */
export const FOREMAN_WORKSPACE_STAYS = "The Foreman workspace can't be closed or deleted";

/**
 * Makes sure the Foreman workspace's saved record exists, running `agent`. One that exists keeps
 * its name, folder and agents, and gets `agent` back if it has lost it (an agent whose session
 * ended leaves the record), so the workspace always runs the Foreman. A new one is saved at
 * once; when that write fails it is kept here for this run and logged.
 */
export async function ensureForemanWorkspace(agent: NamedWorkspaceAgent): Promise<void> {
  const existing = entries.get(FOREMAN_WORKSPACE_ID);
  if (existing) {
    const agents = existing.record.agents;
    if (!agents.some((a) => a.agentKey === agent.agentKey)) {
      setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, [...agents, agent]);
    }
    return;
  }
  const t = now();
  const record: SavedNamedWorkspace = {
    id: FOREMAN_WORKSPACE_ID,
    name: FOREMAN_WORKSPACE_NAME,
    cwd: agent.cwd,
    createdAtMs: t,
    savedAtMs: t,
    lastOpenedAtMs: t,
    createdBy: "person",
    agents: [agent],
  };
  entries.set(FOREMAN_WORKSPACE_ID, { record, saved: true, open: false });
  emit();
  try {
    await persistence.put(record);
  } catch (error) {
    logger.warn("viewer", `saving the Foreman workspace: ${String(error)}`);
  }
}

/** Makes a new unsaved workspace, open, and returns its id. A taken name gets " 2", " 3"… */
export function createNamedWorkspace(opts: {
  name?: string;
  cwd?: string;
  storyId?: string;
  createdBy: NamedWorkspaceCreator;
}): string {
  const name = opts.name?.trim() ? uniqueName(opts.name.trim()) : defaultName();
  const id = freshId(name);
  const t = now();
  entries.set(id, {
    record: {
      id,
      name,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.storyId ? { storyId: opts.storyId } : {}),
      createdAtMs: t,
      savedAtMs: 0,
      lastOpenedAtMs: t,
      createdBy: opts.createdBy,
      agents: [],
    },
    saved: false,
    open: true,
  });
  emit();
  return id;
}

/** Marks a workspace open and stamps when; returns the agents to relaunch. */
export function openNamedWorkspace(id: string): NamedWorkspaceAgent[] {
  const entry = entryOf(id);
  entry.open = true;
  const t = now();
  entry.record = { ...entry.record, lastOpenedAtMs: t, lastUsedAtMs: t };
  if (entry.saved) void persistence.put(entry.record);
  emit();
  return entry.record.agents;
}

/** Stamps a landing on workspace `id` (a strip or row click, a key, a tile focus, a close).
 *  False when there is no such record, so the caller keeps the stamp itself. */
export function touchNamedWorkspace(id: string): boolean {
  const entry = entries.get(id);
  if (!entry) return false;
  const t = now();
  if (entry.record.lastUsedAtMs === t) return true;
  entry.record = { ...entry.record, lastOpenedAtMs: t, lastUsedAtMs: t };
  if (entry.saved) void persistence.put(entry.record);
  emit();
  return true;
}

/** Saves a workspace's record as it stands; from then on it autosaves. */
export async function saveNamedWorkspace(id: string): Promise<void> {
  const entry = entryOf(id);
  const record = { ...entry.record, savedAtMs: now() };
  await persistence.put(record);
  entry.record = record;
  entry.saved = true;
  emit();
}

/** Renames a workspace; a saved one keeps its id and saves the new name at once. */
export async function renameNamedWorkspace(id: string, name: string): Promise<void> {
  const entry = entryOf(id);
  const trimmed = name.trim();
  if (!trimmed || trimmed === entry.record.name) return;
  if (namedWorkspaceNameTaken(trimmed, id)) {
    throw new Error(`A workspace called ${trimmed} already exists`);
  }
  entry.record = { ...entry.record, name: trimmed };
  if (entry.saved) await persistence.put(entry.record);
  emit();
}

/** Copies a workspace, its agents and joined tabs, as a new unsaved, open one ("‹name› copy");
 *  returns the new id. */
export function duplicateNamedWorkspace(id: string): string {
  const { record } = entryOf(id);
  const newId = createNamedWorkspace({
    name: uniqueName(`${record.name} copy`),
    ...(record.cwd ? { cwd: record.cwd } : {}),
    ...(record.storyId ? { storyId: record.storyId } : {}),
    createdBy: "person",
  });
  const copy = entryOf(newId);
  copy.record = {
    ...copy.record,
    agents: record.agents.map((a) => ({ ...a })),
    ...(record.tabs ? { tabs: structuredClone(record.tabs) } : {}),
  };
  emit();
  return newId;
}

/** Forgets a workspace and its saved record; an open one closes and its agents keep running. */
export async function deleteNamedWorkspace(id: string): Promise<void> {
  if (isForemanWorkspaceId(id)) throw new Error(FOREMAN_WORKSPACE_STAYS);
  const entry = entryOf(id);
  cancelTabsSave(id);
  if (entry.saved) await persistence.delete(id);
  entries.delete(id);
  emit();
}

/** Saves workspace `id`'s record once its tabs settle: a burst of tab changes is one write. */
function saveTabsSoon(id: string): void {
  cancelTabsSave(id);
  tabSaves.set(
    id,
    setTimeout(() => {
      tabSaves.delete(id);
      const entry = entries.get(id);
      if (entry?.saved) void persistence.put(entry.record);
    }, TABS_SAVE_DELAY_MS),
  );
}

function cancelTabsSave(id: string): void {
  clearTimeout(tabSaves.get(id));
  tabSaves.delete(id);
}

/** Replaces a workspace's agents (a tab opened, closed or got its CLI session id); a saved
 *  workspace autosaves the change. */
export function setNamedWorkspaceAgents(id: string, agents: NamedWorkspaceAgent[]): void {
  const entry = entries.get(id);
  if (!entry) return;
  if (JSON.stringify(entry.record.agents) === JSON.stringify(agents)) return;
  entry.record = { ...entry.record, agents };
  if (entry.saved) void persistence.put(entry.record);
  emit();
}

/** Replaces the tile tabs joined to a workspace's tile (none for undefined or no keys); a saved
 *  workspace autosaves the change once its tabs settle (`TABS_SAVE_DELAY_MS`). */
export function setNamedWorkspaceTabs(id: string, tabs: NamedWorkspaceTabs | undefined): void {
  const entry = entries.get(id);
  if (!entry) return;
  const next = tabs && tabs.keys.length > 0 ? tabs : undefined;
  if (JSON.stringify(entry.record.tabs) === JSON.stringify(next)) return;
  const { tabs: _prior, ...rest } = entry.record;
  entry.record = next ? { ...rest, tabs: next } : rest;
  if (entry.saved) saveTabsSoon(id);
  emit();
}

/** The agents discarding this workspace would stop: only those launched into it. */
export function agentsDiscardStops(row: Pick<NamedWorkspaceRow, "agents">): NamedWorkspaceAgent[] {
  return row.agents.filter((a) => a.launchedHere);
}

/**
 * Closes a workspace; its agents keep running. A saved one just closes (it has autosaved). An
 * unsaved one is discarded with `discard`, stopping the agents launched into it; with
 * `interactive` the person picks Save, Discard or Cancel; otherwise it stays open, so nothing is
 * lost silently.
 */
export async function closeNamedWorkspace(
  id: string,
  opts: { discard?: boolean; interactive: boolean },
): Promise<CloseOutcome> {
  if (isForemanWorkspaceId(id)) throw new Error(FOREMAN_WORKSPACE_STAYS);
  const entry = entryOf(id);
  if (entry.saved) {
    // A tab change still settling saves now, so the closed record holds it.
    if (tabSaves.has(id)) {
      cancelTabsSave(id);
      void persistence.put(entry.record);
    }
    entry.open = false;
    const t = now();
    entry.record = { ...entry.record, lastOpenedAtMs: t, lastUsedAtMs: t };
    void persistence.put(entry.record);
    emit();
    return "closed";
  }
  let choice: CloseUnsavedChoice = opts.discard ? "discard" : "cancel";
  if (!opts.discard && opts.interactive) choice = await promptCloseUnsaved(toRow(entry));
  if (choice === "cancel") return "cancelled";
  if (choice === "save") {
    await saveNamedWorkspace(id);
    entryOf(id).open = false;
    emit();
    return "saved";
  }
  cancelTabsSave(id);
  entries.delete(id);
  emit();
  stopAgents(agentsDiscardStops(entry.record));
  dropTabs(id);
  return "discarded";
}

/** Installs the persistence backend (the app installs the Tauri one at start). */
export function setNamedWorkspacesPersistence(next: NamedWorkspacesPersistence): void {
  persistence = next;
}

/** Installs the Save / Discard / Cancel prompt an interactive close of an unsaved one shows. */
export function setCloseUnsavedPrompt(
  prompt: (row: NamedWorkspaceRow) => Promise<CloseUnsavedChoice>,
): void {
  promptCloseUnsaved = prompt;
}

/** Installs what stops the agents a discarded workspace launched. */
export function setDiscardedAgentsStopper(stop: (agents: NamedWorkspaceAgent[]) => void): void {
  stopAgents = stop;
}

/** Installs what drops the tile tabs joined to a discarded workspace's tile. */
export function setDiscardedTabsDropper(drop: (id: string) => void): void {
  dropTabs = drop;
}

/** Forgets everything and restores the in-memory backend, so a test starts clean. */
export function resetNamedWorkspacesForTests(clock?: () => number): void {
  entries = new Map();
  persistence = memoryPersistence();
  promptCloseUnsaved = async () => "cancel";
  stopAgents = () => {};
  dropTabs = () => {};
  now = clock ?? (() => Date.now());
  for (const id of [...tabSaves.keys()]) cancelTabsSave(id);
  emit();
}
