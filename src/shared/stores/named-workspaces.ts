// SPDX-License-Identifier: MIT
/**
 * Named workspaces: a workspace a person or an agent makes by name, which can be saved, closed
 * and opened again later with its agents. Saved ones persist through a small backend (the app's
 * `named-workspaces.json`, behind Tauri commands); unsaved ones live only here until saved.
 * Plain module state read through React's external-store hook, like the other small stores.
 *
 * The layout of a named workspace is the ordinary tab-grid group file keyed by its id; this
 * slice owns only the record: name, folder, story link, saved state and the agents to resume.
 */

import { useSyncExternalStore } from "react";

/** Who made a workspace: the person, or an agent session (which may discard it unprompted). */
export type NamedWorkspaceCreator = "person" | { agentSession: string };

/** An agent tab a saved workspace relaunches on reopen, resuming the CLI session when known. */
export interface NamedWorkspaceAgent {
  agentKey: string;
  cwd: string;
  cliSessionId?: string;
  tileKey?: string;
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
  createdBy: NamedWorkspaceCreator;
  agents: NamedWorkspaceAgent[];
}

/** One row of the list: saved and open workspaces alike. `dirty` means open with changes not
 *  yet saved; an unsaved workspace is always dirty. */
export interface NamedWorkspaceRow {
  id: string;
  name: string;
  cwd?: string;
  storyId?: string;
  saved: boolean;
  open: boolean;
  dirty: boolean;
  createdBy: NamedWorkspaceCreator;
  lastOpenedAtMs: number;
  agents: NamedWorkspaceAgent[];
}

/** Where saved records live. The default keeps them in memory; the app installs the Tauri one. */
export interface NamedWorkspacesPersistence {
  list(): Promise<SavedNamedWorkspace[]>;
  put(record: SavedNamedWorkspace): Promise<void>;
  delete(id: string): Promise<void>;
}

/** What the person chose when closing an unsaved workspace. */
export type CloseUnsavedChoice = "save" | "discard" | "cancel";

/** How a close ended. */
export type CloseOutcome = "closed" | "saved" | "discarded" | "cancelled";

interface Entry {
  record: SavedNamedWorkspace;
  saved: boolean;
  open: boolean;
  dirty: boolean;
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
let now: () => number = () => Date.now();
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
    dirty: e.dirty,
    createdBy: record.createdBy,
    lastOpenedAtMs: record.lastOpenedAtMs,
    agents: record.agents,
  };
}

/** Open rows first, then saved ones; each most recently opened first. */
function emit(): void {
  rows = [...entries.values()]
    .map(toRow)
    .sort(
      (a, b) =>
        Number(b.open) - Number(a.open) ||
        b.lastOpenedAtMs - a.lastOpenedAtMs ||
        a.name.localeCompare(b.name),
    );
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "workspace";
}

/** `ws:<slug>` of the name; a clash takes `-2`, `-3` and so on. */
function freshId(name: string): string {
  const base = `ws:${slugOf(name)}`;
  if (!entries.has(base)) return base;
  for (let n = 2; ; n++) if (!entries.has(`${base}-${n}`)) return `${base}-${n}`;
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
    const open = next.get(record.id);
    if (open?.dirty) continue;
    next.set(record.id, { record, saved: true, open: open?.open ?? false, dirty: false });
  }
  entries = next;
  emit();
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
    dirty: true,
  });
  emit();
  return id;
}

/** Marks a workspace open and stamps when; returns the agents to relaunch. */
export function openNamedWorkspace(id: string): NamedWorkspaceAgent[] {
  const entry = entryOf(id);
  entry.open = true;
  entry.record = { ...entry.record, lastOpenedAtMs: now() };
  if (entry.saved && !entry.dirty) void persistence.put(entry.record);
  emit();
  return entry.record.agents;
}

/** Saves a workspace's record as it stands. */
export async function saveNamedWorkspace(id: string): Promise<void> {
  const entry = entryOf(id);
  const record = { ...entry.record, savedAtMs: now() };
  await persistence.put(record);
  entry.record = record;
  entry.saved = true;
  entry.dirty = false;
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

/** Copies a workspace as a new unsaved, open one ("‹name› copy"); returns the new id. */
export function duplicateNamedWorkspace(id: string): string {
  const { record } = entryOf(id);
  const newId = createNamedWorkspace({
    name: uniqueName(`${record.name} copy`),
    ...(record.cwd ? { cwd: record.cwd } : {}),
    ...(record.storyId ? { storyId: record.storyId } : {}),
    createdBy: "person",
  });
  const copy = entryOf(newId);
  copy.record = { ...copy.record, agents: record.agents.map((a) => ({ ...a })) };
  emit();
  return newId;
}

/** Forgets a workspace and its saved record. */
export async function deleteNamedWorkspace(id: string): Promise<void> {
  const entry = entryOf(id);
  if (entry.saved) await persistence.delete(id);
  entries.delete(id);
  emit();
}

/** Replaces a workspace's agents (a tab opened, closed or got its CLI session id). */
export function setNamedWorkspaceAgents(id: string, agents: NamedWorkspaceAgent[]): void {
  const entry = entries.get(id);
  if (!entry) return;
  if (JSON.stringify(entry.record.agents) === JSON.stringify(agents)) return;
  entry.record = { ...entry.record, agents };
  entry.dirty = true;
  emit();
}

/**
 * Closes a workspace. A saved one closes; changes since its save are kept unless `discard`. An
 * unsaved one is discarded with `discard`; with `interactive` the person picks Save, Discard or
 * Cancel; otherwise it is kept, unsaved and closed, so nothing is lost silently.
 */
export async function closeNamedWorkspace(
  id: string,
  opts: { discard?: boolean; interactive: boolean },
): Promise<CloseOutcome> {
  const entry = entryOf(id);
  if (entry.saved) {
    if (entry.dirty && !opts.discard) await saveNamedWorkspace(id);
    else if (entry.dirty) {
      const [record] = (await persistence.list()).filter((r) => r.id === id);
      if (record) entry.record = record;
      entry.dirty = false;
    }
    entry.open = false;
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
  entries.delete(id);
  emit();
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

/** Forgets everything and restores the in-memory backend, so a test starts clean. */
export function resetNamedWorkspacesForTests(clock?: () => number): void {
  entries = new Map();
  persistence = memoryPersistence();
  promptCloseUnsaved = async () => "cancel";
  now = clock ?? (() => Date.now());
  emit();
}
