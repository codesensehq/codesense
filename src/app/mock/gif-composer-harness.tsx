// SPDX-License-Identifier: MIT
/**
 * `dev:mock` only: `?harness=gif-composer` mounts a story chat (the real `GroupChatPane`) with the
 * GIF picker on a recording fake adapter, in one of two hosts at a size the page picks:
 *
 * - `host=inbox` (default): the chat overlay's box (`.ibx-ov`);
 * - `host=tile`: the real tile host, the chat a tile with its tab bar beside a neighbour tile;
 * - `host=dm`: an agent's 1:1 chat in the overlay's box (its messages, one a lone emoji, and the
 *   quick composer), the composer one row as the overlay draws it on a small or short pane.
 *
 * `w` × `h` is the chat's own size (its `.wc`, which the composer measures): the host grows by
 * its chrome (the room's head, the tab bar) around it. In `host=dm` it is the overlay's size.
 *
 * Other params: `theme=light|dark`, `consent=1` (the provider already allowed), `fail=1` (sends
 * are refused, see `handlers/gif-composer.ts`). The size bar above the host changes the size;
 * `window.__gifComposer` exposes the adapter's calls (`calls`) and `size(w, h)`.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useTheme } from "next-themes";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ConversationMessage } from "@/features/inbox/api";
import { Composer } from "@/features/inbox/components/composer";
import { GroupChatPane } from "@/features/inbox/components/group-chat";
import { InboxViewProvider, type InboxView } from "@/features/inbox/components/inbox-view-context";
import { Bubble } from "@/features/inbox/components/threads-lens";
import { overlayLayout } from "@/features/inbox/lib/overlay-layout";
import { HUMAN, buildDirectory, participant, roleSummaries } from "@/features/inbox/model";
import type { GifAdapter } from "@/features/workspace-chat/lib/gif-act";
import type { TileTab } from "@/features/viewer/components/tile-tab-bar";
import {
  TileTabFrame,
  TileTabsContext,
  type TileTabsView,
} from "@/features/viewer/components/tile-tab-frame";
import { parseMosaicNode } from "@/shared/tiling";
import { TileHost } from "@/shared/tiling/tile-host";
import { TileSizeProvider } from "@/shared/tiling/use-tile-size-class";
import type { InboxTeam } from "@/tauri/commands";
import "@/features/inbox/inbox.css";
import { GIF_COMPOSER_WS } from "./handlers/gif-composer";

const params = new URLSearchParams(window.location.search);
const TEAM: InboxTeam = { org: "acme", team: "crew" };

/** The sizes the spec and the screenshots use; the first is the Inbox overlay's. */
const GIF_HARNESS_SIZES: ReadonlyArray<[string, number, number]> = [
  ["Inbox", 440, 640],
  ["250 × 250", 250, 250],
  ["330 × 230", 330, 230],
  ["480 × 300", 480, 300],
  ["540 × 400", 540, 400],
  ["540 × 460", 540, 460],
];

let size = {
  w: Number(params.get("w")) || GIF_HARNESS_SIZES[0][1],
  h: Number(params.get("h")) || GIF_HARNESS_SIZES[0][2],
};
const sizeListeners = new Set<() => void>();
const setSize = (w: number, h: number) => {
  size = { w, h };
  sizeListeners.forEach((l) => l());
};
const subscribeSize = (l: () => void) => {
  sizeListeners.add(l);
  return () => void sizeListeners.delete(l);
};

/** A still for each result: a tinted card with its number, as an SVG data URI. */
const still = (i: number) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="hsl(${(i * 47) % 360} 55% 52%)"/><text x="80" y="68" font-family="system-ui" font-size="22" font-weight="700" text-anchor="middle" fill="hsl(0 0% 100%)">GIF ${i + 1}</text></svg>`,
  )}`;
const TITLES = [
  "Ship it",
  "Thumbs up",
  "Thank you",
  "On it",
  "Party parrot",
  "Typing cat",
  "Mind blown",
  "High five",
  "Nailed it",
  "Coffee time",
];

const calls: Array<[string, unknown]> = [];
let consent: Record<string, boolean> = params.get("consent") === "1" ? { giphy: true } : {};
/** The recording fake: GIPHY, ten results for any query, consent kept in memory. */
const adapter: GifAdapter = {
  act: async (verb, args) => {
    calls.push([verb, args]);
    if (verb === "gifProvider") return { status: "ok", provider: "giphy" };
    if (verb === "gifSearch")
      return {
        status: "ok",
        provider: "giphy",
        candidates: TITLES.map((title, i) => ({
          provider: "giphy",
          id: `g${i}`,
          title,
          url: `https://media.giphy.com/media/g${i}/giphy.gif`,
          previewUrl: "",
          width: 480,
          height: 360,
          autoLoads: false,
          previewData: still(i),
        })),
      };
    if (verb === "gifPicked") return { status: "ok" };
    if (verb === "setUiState") {
      const patch = (args as { patch?: { consent?: Record<string, boolean> } }).patch;
      consent = { ...consent, ...patch?.consent };
      return null;
    }
    throw new Error(`unknown verb ${verb}`);
  },
  uiState: () => ({ consent }),
  openSettings: () => calls.push(["openSettings", null]),
};
const adapterFactory = () => adapter;
Object.assign(window, { __gifComposer: { calls, size: setSize } });

const dir = buildDirectory([], [], {});
// The two senders of the story chat each hold the role they are named for.
for (const handle of ["builder", "reviewer"]) {
  dir.set(handle, { ...participant(dir, handle), roles: [handle] });
}
const view: InboxView = {
  me: HUMAN,
  targets: [],
  dir,
  messages: [],
  roles: roleSummaries(dir, []),
  held: [],
  fallbackTeam: null,
  source: "live",
  drafts: "gif-composer-harness",
  replyTo: () => {},
  goTo: () => {},
};

// `&role=1`: the room has a session named like a role (`Dev`), beside the builder.
const ROOM_SESSIONS =
  new URLSearchParams(window.location.search).get("role") === "1"
    ? [
        { handle: "builder", name: "builder", unread: 0, readId: 0 },
        { handle: "s-dev", name: "Dev", unread: 0, readId: 0 },
      ]
    : [];

function StoryChat() {
  return (
    <GroupChatPane
      room={{ workspaceId: GIF_COMPOSER_WS, sessions: ROOM_SESSIONS }}
      team={TEAM}
      gifAdapter={adapterFactory}
      human
    />
  );
}

/** The host's chrome around the chat (its size less the `.wc`'s), so the `.wc` is `w` × `h`. */
function useChrome(w: number, h: number) {
  const ref = useRef<HTMLElement>(null);
  const [chrome, setChrome] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const measure = () => {
      const wc = host.querySelector<HTMLElement>(".wc");
      // In the tile host, only once both tiles are laid out side by side.
      const neighbour = host.querySelector<HTMLElement>('[data-tile-body="notes"]');
      const tiles = Number(host.dataset.tiles ?? 1);
      if (!wc || (tiles > 1 && !neighbour?.offsetWidth)) return;
      const x = Math.round(host.clientWidth - wc.offsetWidth * tiles);
      const y = Math.round(host.clientHeight - wc.offsetHeight);
      setChrome((c) => (c.x === x && c.y === y ? c : { x, y }));
    };
    // The tile host lays its tiles out after it measures itself, and the chat mounts later:
    // re-measure until the page closes (a harness, so a cheap poll beats tracking each layer).
    measure();
    const timer = window.setInterval(measure, 100);
    return () => window.clearInterval(timer);
  }, []);
  return { ref, width: w + chrome.x, height: h + chrome.y };
}

function InboxHost({ w, h }: { w: number; h: number }) {
  const { ref, width, height } = useChrome(w, h);
  return (
    <div
      ref={ref as React.RefObject<HTMLDivElement>}
      className="ibx ibx-ov"
      data-testid="gif-host"
      style={{ width, height }}
    >
      <div className="ibx-body ibx-ov-chat">
        <StoryChat />
      </div>
    </div>
  );
}

const AGENT = "builder";
const AT = Date.UTC(2026, 10, 29, 9, 0);
const dm = (id: number, from: string, text: string): ConversationMessage => ({
  id,
  team: TEAM,
  from,
  fromName: from === HUMAN ? "You" : "Builder",
  to: from === HUMAN ? AGENT : HUMAN,
  toName: null,
  toRole: null,
  text,
  contentType: "markdown",
  createdAtMs: AT + id * 6 * 60_000,
  archivedAtMs: null,
  inReplyTo: null,
  via: null,
  replyTo: null,
  summary: null,
  unread: false,
  delivery: null,
  kind: "update",
});
const DM_MESSAGES = [
  dm(1, AGENT, "The picker is in the composer now. Want to try it?"),
  dm(2, HUMAN, "🎉"),
];
const dmView: InboxView = { ...view, messages: DM_MESSAGES, fallbackTeam: TEAM };

/** The overlay's 1:1 chat at `w` × `h`: its messages, then the quick composer (`Conversation`'s
 *  markup, with the fake adapter). */
function DirectHost({ w, h }: { w: number; h: number }) {
  const layout = overlayLayout(w, h);
  return (
    <InboxViewProvider value={dmView}>
      <div className="ibx ibx-ov" data-testid="gif-host" style={{ width: w, height: h }}>
        <div className="ibx-body ibx-ov-chat">
          <div className="ibx-scrollwrap">
            <div className="ibx-msgs" data-testid="ibx-msgs">
              {DM_MESSAGES.map((m) => (
                <Bubble key={m.id} m={m} plain roving />
              ))}
            </div>
          </div>
          <Composer
            defaultTo={AGENT}
            quick
            compact={layout.width === "XS" || layout.height === "short"}
            gifAdapter={adapterFactory}
          />
        </div>
      </div>
    </InboxViewProvider>
  );
}

const TREE = parseMosaicNode({
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [
    { kind: "leaf", id: "story-chat" },
    { kind: "leaf", id: "notes" },
  ],
});
const tabOf = (key: string): TileTab =>
  key === "story-chat"
    ? { key, kind: "file", name: "Story chat" }
    : { key, kind: "file", name: "docs/notes.md" };
const renderBody = (key: string) =>
  key === "story-chat" ? (
    <div className="ibx flex h-full flex-col" data-testid="gif-tile-body">
      <StoryChat />
    </div>
  ) : (
    <div className="h-full bg-[var(--background)] p-3 text-sm text-[var(--muted-foreground)]">
      The neighbour tile.
    </div>
  );
function TileFrame({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  return (
    <TileSizeProvider tileKey={tileKey}>
      <TileTabFrame tileKey={tileKey}>{children}</TileTabFrame>
    </TileSizeProvider>
  );
}
const NO_TABS = new Map();

function TileHostBox({ w, h }: { w: number; h: number }) {
  const tabsView = useMemo<TileTabsView>(
    () => ({ cells: NO_TABS, describe: tabOf, onSelect: () => {}, onClose: () => {} }),
    [],
  );
  const { ref, width, height } = useChrome(w * 2, h);
  return (
    <section
      ref={ref as React.RefObject<HTMLElement>}
      data-testid="gif-host"
      data-tiles="2"
      style={{ width, height }}
    >
      <TileTabsContext.Provider value={tabsView}>
        <TileHost
          node={TREE}
          renderBody={renderBody}
          wrapBody={TileFrame}
          onSizesCommit={() => {}}
          cellTabs={NO_TABS}
        />
      </TileTabsContext.Provider>
    </section>
  );
}
export function GifComposerHarness() {
  const { setTheme } = useTheme();
  const themeParam = params.get("theme");
  useEffect(() => {
    if (themeParam === "light" || themeParam === "dark") setTheme(themeParam);
  }, [themeParam, setTheme]);
  const { w, h } = useSyncExternalStore(subscribeSize, () => size);
  const [host] = useState(params.get("host") ?? "inbox");
  return (
    <TooltipProvider delayDuration={200}>
      <InboxViewProvider value={view}>
        <main className="min-h-screen bg-[var(--muted)] p-4">
          <div className="mb-3 flex flex-wrap gap-2 text-xs" data-testid="gif-harness-sizes">
            {GIF_HARNESS_SIZES.map(([label, sw, sh]) => (
              <button
                key={label}
                type="button"
                className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1"
                aria-pressed={sw === w && sh === h}
                onClick={() => setSize(sw, sh)}
              >
                {label}
              </button>
            ))}
          </div>
          {host === "tile" ? (
            <TileHostBox w={w} h={h} />
          ) : host === "dm" ? (
            <DirectHost w={w} h={h} />
          ) : (
            <InboxHost w={w} h={h} />
          )}
        </main>
      </InboxViewProvider>
    </TooltipProvider>
  );
}
